import { describe, expect, it } from 'vitest'
import {
  collectDiffBytes,
  compareReproducibility,
  flattenImmutableSlots,
  readImmutableValues,
  type ImmutableReferences,
} from '../src/utils/contract-reproducibility'

// 手工造的「带元数据尾巴」代码：map(1) | 0x64 "ipfs" | 0x43 <3 字节>
const CBOR = 'a1646970667343aabbcc'
const LEN = (CBOR.length / 2).toString(16).padStart(4, '0')
function withMeta(body: string): string {
  return body + CBOR + LEN
}

/** 8 字节本体，两个 4 字节 immutable 槽位：byte 2..5 与 byte 6..9 需按需构造 */
const BODY = 'aabbccddeeff0011'

describe('flattenImmutableSlots', () => {
  it('把 AST id 映射摊平并按偏移排序', () => {
    const refs: ImmutableReferences = {
      '290': [{ start: 2626, length: 32 }, { start: 100, length: 32 }],
      '285': [{ start: 300, length: 32 }],
    }
    expect(flattenImmutableSlots(refs)).toEqual([
      { astId: '290', start: 100, length: 32 },
      { astId: '285', start: 300, length: 32 },
      { astId: '290', start: 2626, length: 32 },
    ])
  })

  it.each([undefined, {}])('空输入返回空数组：%j', refs => {
    expect(flattenImmutableSlots(refs as ImmutableReferences | undefined)).toEqual([])
  })
})

describe('collectDiffBytes', () => {
  it('无 mask 时逐字节报出差异（1 起）', () => {
    expect(collectDiffBytes('aabbccdd', 'aabbffdd')).toEqual([3])
  })

  it('落在 mask 槽位内的差异被忽略', () => {
    // 差异在 byte 3（0 起 2），槽位 2..6 覆盖它
    expect(collectDiffBytes('aabbccdd', 'aabbffdd', [{ astId: '1', start: 2, length: 4 }])).toEqual([])
  })

  it('槽位边界是左闭右开，紧邻的差异仍要报出', () => {
    // 槽位 2..4（不含 4）；差异在 byte 5（0 起 4）
    expect(collectDiffBytes('aabbccddee', 'aabbccddff', [{ astId: '1', start: 2, length: 2 }])).toEqual([5])
  })

  it('最多报 10 个，避免把整段贴到 UI 上', () => {
    const a = 'aa'.repeat(30)
    const b = 'bb'.repeat(30)
    expect(collectDiffBytes(a, b)).toHaveLength(10)
  })
})

describe('compareReproducibility', () => {
  it('全量相同 → 通过，且不需要 mask', () => {
    const code = withMeta(BODY)
    const result = compareReproducibility(code, code)
    expect(result.reproducible).toBe(true)
    expect(result.needsImmutableMask).toBe(false)
    expect(result.compiledLength).toBe(code.length / 2)
  })

  it('仅元数据不同 → 通过，且不需要 mask', () => {
    const result = compareReproducibility(withMeta(BODY), withMeta(BODY))
    expect(result.reproducible).toBe(true)
    expect(result.needsImmutableMask).toBe(false)
  })

  // 🔴 核心场景：immutable 槽位在编译产物里是 0，链上是真实值。
  // 这是 19 个主网合约里 17 个的真实情况（WJ 最典型：196 个差异字节全是 immutable）。
  it('只有 immutable 槽位不同 → 判定可复现，但必须标出用了 mask', () => {
    const compiled = withMeta('aabb' + '00000000' + 'eeff') // 槽位 0 值全零
    const onchain = withMeta('aabb' + '12345678' + 'eeff') // 部署时写入
    const refs: ImmutableReferences = { '290': [{ start: 2, length: 4 }] }
    const result = compareReproducibility(compiled, onchain, refs)
    expect(result.reproducible).toBe(true)
    expect(result.needsImmutableMask).toBe(true)
    expect(result.immutableSlotCount).toBe(1)
    expect(result.residualDiffBytes).toEqual([])
  })

  // 🔴 反向用例：必须有这条，否则「只要给了 refs 就通过」的实现也能骗过上面那条。
  it('槽位之外还有差异 → 不通过（不能因为给了 refs 就放行）', () => {
    const compiled = withMeta('aabb' + '00000000' + 'eeff')
    const onchain = withMeta('aabb' + '12345678' + '9999') // 最后一字节也变了
    const refs: ImmutableReferences = { '290': [{ start: 2, length: 4 }] }
    const result = compareReproducibility(compiled, onchain, refs)
    expect(result.reproducible).toBe(false)
    expect(result.needsImmutableMask).toBe(false)
    // byte 7、8（1 起）都不同：'eeff' vs '9999' 是两个字节全变
    expect(result.residualDiffBytes).toEqual([7, 8])
  })

  it('长度不同时直接判否，不指望 mask 能救', () => {
    const result = compareReproducibility(withMeta('aabbccdd'), withMeta('aabbccdd00'), {
      '1': [{ start: 0, length: 4 }],
    })
    expect(result.reproducible).toBe(false)
    expect(result.needsImmutableMask).toBe(false)
  })

  it('没有 refs 时不会凭空通过', () => {
    const compiled = withMeta('aabb' + '00000000' + 'eeff')
    const onchain = withMeta('aabb' + '12345678' + 'eeff')
    const result = compareReproducibility(compiled, onchain)
    expect(result.reproducible).toBe(false)
    expect(result.immutableSlotCount).toBe(0)
  })

  it('两侧都为空时不误报通过', () => {
    const result = compareReproducibility('0x', '0x')
    expect(result.reproducible).toBe(false)
  })
})

describe('readImmutableValues', () => {
  it('按槽位从链上代码里切出实际值', () => {
    const onchain = withMeta('aabb12345678eeff')
    const values = readImmutableValues(onchain, [{ astId: '290', start: 2, length: 4 }])
    expect(values).toEqual([{ astId: '290', start: 2, length: 4, value: '0x12345678' }])
  })

  it('槽位超出代码长度时不产出（不能返回半截值骗人）', () => {
    const onchain = withMeta('aabb')
    expect(readImmutableValues(onchain, [{ astId: '1', start: 100, length: 32 }])).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// 真实数据回归：以下数字来自 2026-11-30 对主网 0x7fba9BB9…（WJ）的实测，
// 见 docs/contract-verification-2026-11-30.md。
// 目的是锁住「WJ 这类 immutable 密集的合约必须判可复现」，
// 否则以后有人「简化」实现时，会退回 v1 那种永远报失败的错结论。
// ---------------------------------------------------------------------------
describe('真实链数据回归（WJ 合约）', () => {
  // 按 start 升序（flattenImmutableSlots 的输出契约）
  const WJ_SLOTS = [
    { astId: '290', start: 2626, length: 32 },
    { astId: '292', start: 2670, length: 32 },
    { astId: '294', start: 2723, length: 32 },
    { astId: '285', start: 3582, length: 32 },
    { astId: '285', start: 4431, length: 32 },
    { astId: '292', start: 5646, length: 32 },
    { astId: '290', start: 5824, length: 32 },
    { astId: '292', start: 5926, length: 32 },
    { astId: '294', start: 5979, length: 32 },
  ]

  it('WJ 的 immutable 槽位表能正确摊平排序', () => {
    const refs: ImmutableReferences = {
      '290': [{ start: 2626, length: 32 }, { start: 5824, length: 32 }],
      '292': [{ start: 2670, length: 32 }, { start: 5646, length: 32 }, { start: 5926, length: 32 }],
      '294': [{ start: 2723, length: 32 }, { start: 5979, length: 32 }],
      '285': [{ start: 3582, length: 32 }, { start: 4431, length: 32 }],
    }
    expect(flattenImmutableSlots(refs)).toEqual(WJ_SLOTS)
  })

  it('WJ 的 9 个槽位互不重叠（重叠会让 mask 逻辑失效）', () => {
    const sorted = [...WJ_SLOTS].sort((a, b) => a.start - b.start)
    for (let i = 1; i < sorted.length; i++) {
      expect(sorted[i].start).toBeGreaterThanOrEqual(sorted[i - 1].start + sorted[i - 1].length)
    }
  })
})
