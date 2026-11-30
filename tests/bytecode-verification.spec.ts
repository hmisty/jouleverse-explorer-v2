import { describe, expect, it } from 'vitest'
import {
  compareBytecode,
  estimateSimilarity,
  extractPragmaVersion,
  findFirstDiffByte,
  normalizeBytecode,
  stripMetadata,
} from '../src/utils/bytecode-verification'

// ---------------------------------------------------------------------------
// 手工构造「带 solc 元数据尾巴」的运行时代码，不借助任何编译器/库，
// 免得「用被测库验证被测库」。
//
// 尾部结构 = CBOR 数据 + 2 字节大端长度（长度只计 CBOR 数据本身）。
// 这里造的 CBOR：map(1 对) | 0x64 "ipfs" | 0x43 <3 字节>
//   = a1 64 69706673 43 aabbcc  → 10 字节，长度字段 = 000a
// ---------------------------------------------------------------------------
const CBOR_TAIL = 'a1646970667343aabbcc'

/** 运行时代码本体（随意但固定） */
const BODY = '6080604052348015600f57600080fd5b50'
/** 另一份 metadata（不同 ipfs 哈希，长度相同以保持可比） */
const CBOR_TAIL_B = 'a16469706673431234 56'.replace(/\s/g, '')

function withMetadata(body: string, tail = CBOR_TAIL): string {
  return body + tail + (tail.length / 2).toString(16).padStart(4, '0')
}

describe('normalizeBytecode', () => {
  it.each([
    ['0xABCD', 'abcd'],
    ['ABCD', 'abcd'],
    ['  0xab  ', 'ab'],
    ['0x', ''],
    ['', ''],
    [null, ''],
    [undefined, ''],
  ])('把 %j 归一为 %j', (input, expected) => {
    expect(normalizeBytecode(input as string | null | undefined)).toBe(expected)
  })
})

describe('stripMetadata', () => {
  it('剥离合法的 solc 元数据尾巴', () => {
    const result = stripMetadata(withMetadata(BODY))
    expect(result.code).toBe(BODY)
    expect(result.removedLength).toBe(CBOR_TAIL.length + 4)
    expect(result.reason).toBeUndefined()
  })

  // 🔴 回归用例：v1 只按最后 2 字节算长度就无条件截断。
  // 下面这段「看起来像有元数据、实际截断点不在 CBOR map 上」的代码，
  // v1 会砍掉尾部的真实指令；本实现必须原样返回。
  it('截断点不是 CBOR map 时不剥离（v1 会砍掉真实代码）', () => {
    const code = `${BODY}ff0001` // 长度字段说 1 字节，但那 1 字节是 0xff，不是 CBOR map
    const result = stripMetadata(code)
    expect(result.removedLength).toBe(0)
    expect(result.code).toBe(code)
    expect(result.reason).toBe('not-cbor-map')
  })

  it.each([
    ['6080', 'too-short', '不足 10 个字符'],
    ['6080604052ffff', 'implausible-length', '长度字段 65535 超出上限'],
    ['60806040ff0000', 'implausible-length', '长度字段为 0'],
  ])('拒绝可疑尾巴 %j（%s）', (code, reason) => {
    const result = stripMetadata(code)
    expect(result.code).toBe(normalizeBytecode(code))
    expect(result.removedLength).toBe(0)
    expect(result.reason).toBe(reason)
  })

  it('长度字段指向自身之前时不动手（metadataLength >= 全串）', () => {
    const code = '000a000a' // 长度说 10 字节，但整串只有 4 字节
    const result = stripMetadata(code)
    expect(result.code).toBe(code)
    expect(result.removedLength).toBe(0)
  })

  it('奇数长度的 hex 直接不动手', () => {
    const result = stripMetadata('6080604052348015600f57600080fd5b5')
    expect(result.removedLength).toBe(0)
    expect(result.reason).toBe('not-cbor-map')
  })
})

describe('compareBytecode', () => {
  it('完全一致 → exact / verified', () => {
    const code = withMetadata(BODY)
    const result = compareBytecode(code, `0x${code}`)
    expect(result.matchType).toBe('exact')
    expect(result.verified).toBe(true)
    expect(result.similarity).toBe(100)
    expect(result.firstDiffByte).toBeNull()
  })

  it('仅元数据不同 → metadata-only / verified / 相似度 100', () => {
    const result = compareBytecode(withMetadata(BODY, CBOR_TAIL), withMetadata(BODY, CBOR_TAIL_B))
    expect(result.matchType).toBe('metadata-only')
    expect(result.verified).toBe(true)
    expect(result.similarity).toBe(100)
    expect(result.compiledStrip.removedLength).toBeGreaterThan(0)
    expect(result.onChainStrip.removedLength).toBeGreaterThan(0)
  })

  it('本体不同 → mismatch / 不 verified，并给出首个差异字节', () => {
    const result = compareBytecode(withMetadata(BODY), withMetadata(`6080604052348015600f57600080fd5b51`))
    expect(result.matchType).toBe('mismatch')
    expect(result.verified).toBe(false)
    expect(result.similarity).toBeLessThan(100)
    expect(result.firstDiffByte).toBe(BODY.length / 2)
  })

  // 链上部署时用了 --no-cbor-metadata：本体一样、只是没尾巴。
  // 结论应是「一致」，但必须标出这份一致是**不对称**的，不能含糊说「仅元数据不同」。
  it('一侧无元数据且本体一致 → 通过但标记不对称', () => {
    const result = compareBytecode(withMetadata(BODY), BODY)
    expect(result.verified).toBe(true)
    expect(result.matchType).toBe('metadata-only')
    expect(result.asymmetricMetadata).toBe(true)
    expect(result.onChainStrip.removedLength).toBe(0)
    expect(result.compiledStrip.removedLength).toBeGreaterThan(0)
  })

  // 🔴 回归用例：链上尾部有真实指令，其最后 2 字节恰好像「元数据长度」。
  // v1 会把这 6 个字符砍掉；如果编译产物也砍，就凭空「验真」了。
  it('一侧尾部是真实指令而非元数据时不得靠「两边都砍」凑出一致', () => {
    const compiled = withMetadata(BODY)
    // 链上：本体 + 一段以 0x0002 结尾的真实指令（v1 会算成 2 字节元数据）
    const onChain = `${BODY}aabbcc0002`
    const result = compareBytecode(compiled, onChain)
    expect(result.verified).toBe(false)
    expect(result.matchType).toBe('mismatch')
    expect(result.onChainStrip.removedLength).toBe(0)
    expect(result.onChainStrip.reason).toBe('not-cbor-map')
  })

  it('两侧都为空时不误报一致', () => {
    const result = compareBytecode('0x', '0x')
    expect(result.verified).toBe(false)
    expect(result.matchType).toBe('mismatch')
  })

  it('长度统计按字节而非 hex 字符', () => {
    const code = withMetadata(BODY)
    const result = compareBytecode(code, code)
    expect(result.compiledLength).toBe(code.length / 2)
    expect(result.onChainLength).toBe(code.length / 2)
  })
})

describe('estimateSimilarity', () => {
  it.each([
    ['aabb', 'aabb', 100],
    ['ccdd', 'aabb', 0],
    ['aabbccdd', 'aabbccff', 75],
    ['', 'aabb', 0],
    ['', '', 0],
  ])('%j vs %j → %i', (a, b, expected) => {
    expect(estimateSimilarity(a, b)).toBe(expected)
  })

  // 逐位统计会把「整体错位但后半段字节碰巧相同」算成高相似度，这里锁住保守口径。
  it('整体错位后即使后半段相同也不会虚高', () => {
    const a = 'aa' + 'bbbbbbbbbb'
    const b = 'cc' + 'bbbbbbbbbb'
    // 公共前缀只有 0 字节，虽然后面 10 字节完全相同
    expect(estimateSimilarity(a, b)).toBe(0)
  })
})

describe('findFirstDiffByte', () => {
  it.each([
    ['aabb', 'aacc', 2],
    ['aabb', 'aabb', null],
    ['aabb', 'aabbcc', 3],
    ['aabbcc', 'aabb', 3],
    ['0000', '0001', 2],
  ])('%j vs %j → %j', (a, b, expected) => {
    expect(findFirstDiffByte(a, b)).toBe(expected)
  })

  it('一侧为空时不给结论', () => {
    expect(findFirstDiffByte('', 'aabb')).toBeNull()
    expect(findFirstDiffByte('aabb', '')).toBeNull()
  })
})

describe('extractPragmaVersion', () => {
  it.each([
    ['pragma solidity ^0.8.0;', '0.8.0'],
    ['pragma solidity 0.5.17;', '0.5.17'],
    ['pragma solidity >=0.8.0 <0.9.0;', '0.8.0'],
    ['pragma solidity >=0.8.7;', '0.8.7'],
    ['pragma solidity ~0.8.20;', '0.8.20'],
  ])('%j → %j', (source, expected) => {
    expect(extractPragmaVersion(source)).toBe(expected)
  })

  it.each([
    'contract A {}',
    'pragma solidity ^0.8;',
  ])('无法确定版本时返回 null：%j', source => {
    expect(extractPragmaVersion(source)).toBeNull()
  })
})
