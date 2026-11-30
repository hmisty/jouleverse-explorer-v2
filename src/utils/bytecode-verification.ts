// 合约验证纯逻辑层（P5-7，v1 `contractVerificationService.js` 对等移植）
//
// 与 v1 的关系：v1 的三件事——「去元数据」「比字节码」「算相似度」——都写在一个
// Angular service 里，且都和 web3/Worker 耦合，无法单测。本文件把这三件事抽成纯函数，
// 编译部分（solc）另走 Web Worker，从而让「比对结论」这一最需要正确性的环节可被覆盖。
//
// ⚠️ 与 v1 的三处**有意**差异（不是漂移，是修 bug，见下）：
// 1. v1 `removeMetadataByCBOR` 只看最后 2 字节算长度，然后无条件截断。
//    若合约本身没带 CBOR 元数据（`--no-cbor-metadata`，或最后两字节恰好落在
//    1..199 区间），v1 会把**真实运行时代码**当元数据砍掉，然后两侧都砍过再比，
//    仍然可能「验真」——这是把不相等的东西剪成相等，比报错危险得多。
//    本实现增加结构校验：截断点必须真的落在 CBOR map 起始字节上，否则不截。
// 2. v1 相似度按 **hex 字符**（半个字节）逐位比较，且 `matches` 里对长度差重复扣分。
//    本实现按**字节**比较，长度差只通过分母体现一次。
// 3. v1 在「仅一侧有元数据」时仍报「仅元数据哈希不同」，措辞骗人。
//    本实现用 `asymmetricMetadata` 标出这种不对称，让 UI 能说实话。

/** 元数据 CBOR 尾部长度上限（v1 取 200，实测 solc 输出的 metadata 远小于此）。 */
const MAX_CBOR_LENGTH = 200

export interface StripResult {
  /** 去元数据后的字节码（小写、无 0x 前缀） */
  code: string
  /** 被判定为元数据的尾部长度（hex 字符数），0 表示未剥离 */
  removedLength: number
  /** 未剥离时的原因，便于在 UI 上解释「为什么这次是按全量比」 */
  reason?: 'too-short' | 'implausible-length' | 'not-cbor-map'
}

/** 去掉 `0x` 前缀并统一小写；`undefined` / 空串归一为 `''`。 */
export function normalizeBytecode(code: string | undefined | null): string {
  if (!code) return ''
  const trimmed = code.trim()
  const body = trimmed.startsWith('0x') || trimmed.startsWith('0X') ? trimmed.slice(2) : trimmed
  return body.toLowerCase()
}

/**
 * 按 CBOR 尾部长度剥离 solc 元数据。
 *
 * solc 在运行时代码末尾追加 CBOR 编码的 metadata，最后 **2 字节大端**记录该 CBOR 块的长度。
 * 所以 `metadataLength = cborLength * 2 + 4`（hex 字符数）。
 *
 * 与 v1 的关键差别：算完长度后还要验证「截断处确实是一个 CBOR map」——
 * solc 的 metadata 顶层一定是 map（首字节 0xa1~0xa7 覆盖 1~7 个键的实际情况）。
 * 校验不过就不截，宁可退化成「全量比较」得出「不一致」，也不能把真代码剪掉后谎报一致。
 */
export function stripMetadata(bytecode: string): StripResult {
  const code = normalizeBytecode(bytecode)
  if (code.length < 10) return { code, removedLength: 0, reason: 'too-short' }
  if (code.length % 2 !== 0) return { code, removedLength: 0, reason: 'not-cbor-map' }

  const cborLength = parseInt(code.slice(-4), 16)
  if (!Number.isFinite(cborLength) || cborLength <= 0 || cborLength >= MAX_CBOR_LENGTH) {
    return { code, removedLength: 0, reason: 'implausible-length' }
  }

  const metadataLength = cborLength * 2 + 4
  if (metadataLength >= code.length) return { code, removedLength: 0, reason: 'implausible-length' }

  const start = code.length - metadataLength
  const firstByte = parseInt(code.slice(start, start + 2), 16)
  // 0xa1~0xa7：CBOR map，1~7 对键值。solc metadata 实际只用 1~3 对。
  if (!(firstByte >= 0xa1 && firstByte <= 0xa7)) {
    return { code, removedLength: 0, reason: 'not-cbor-map' }
  }

  return { code: code.slice(0, start), removedLength: metadataLength }
}

export type BytecodeMatchType = 'exact' | 'metadata-only' | 'mismatch'

export interface BytecodeComparison {
  matchType: BytecodeMatchType
  verified: boolean
  /** 0–100 整数；exact / metadata-only 恒为 100（去版权噪音后的等价判断） */
  similarity: number
  compiledLength: number
  onChainLength: number
  /** 字节级比较时，前多少个字节出现差异（从 1 起；完全一致为 null） */
  firstDiffByte: number | null
  /** 去元数据后是否发生了剥离，及剥离原因 */
  compiledStrip: StripResult
  onChainStrip: StripResult
  /** 两侧剥离情况不对称（只有一侧带元数据）——此时「仅元数据不同」的说法不准确 */
  asymmetricMetadata: boolean
}

/**
 * 比较编译产物与链上运行时代码。
 *
 * 三种结论（与 v1 `matchType` 对等）：
 * - `exact`：含元数据全等（同一编译器、同源码、同参数复现，连 ipfs 哈希都一样）
 * - `metadata-only`：本体逐字节相同，尾巴（元数据）不同或缺失
 * - `mismatch`：逻辑本身不同
 */
export function compareBytecode(compiled: string, onChain: string): BytecodeComparison {
  const a = normalizeBytecode(compiled)
  const b = normalizeBytecode(onChain)
  const compiledStrip = stripMetadata(a)
  const onChainStrip = stripMetadata(b)

  const base = {
    compiledLength: a.length / 2,
    onChainLength: b.length / 2,
    compiledStrip,
    onChainStrip,
    asymmetricMetadata: (compiledStrip.removedLength > 0) !== (onChainStrip.removedLength > 0),
  }

  if (a.length > 0 && a === b) {
    return {
      ...base,
      asymmetricMetadata: false,
      matchType: 'exact',
      verified: true,
      similarity: 100,
      firstDiffByte: null,
    }
  }

  const aClean = compiledStrip.code
  const bClean = onChainStrip.code
  if (aClean.length > 0 && aClean === bClean) {
    return { ...base, matchType: 'metadata-only', verified: true, similarity: 100, firstDiffByte: null }
  }

  return {
    ...base,
    matchType: 'mismatch',
    verified: false,
    similarity: estimateSimilarity(aClean, bClean),
    firstDiffByte: findFirstDiffByte(aClean, bClean),
  }
}

/**
 * 相似度：以字节为单位，按**最长公共前缀**占较长者的比例。
 *
 * 为什么不用逐位统计：字节码一旦有一处不同（哪怕只是多一个 push 参数），其后所有
 * 偏移量都会整体错位，逐位统计会因为「后面碰巧撞上同样的值」而虚高到 90%+，
 * 让人误以为「差不多快对了」。前缀占比虽然偏保守，但它单调、可解释，且不会被错位骗到。
 */
export function estimateSimilarity(a: string, b: string): number {
  const longer = Math.max(a.length, b.length)
  if (longer === 0) return 0
  const commonPrefix = countCommonPrefixChars(a, b)
  return Math.round((commonPrefix / longer) * 100)
}

function countCommonPrefixChars(a: string, b: string): number {
  const limit = Math.min(a.length, b.length)
  let i = 0
  // 半个字节（奇数位）不参与，保证按字节对齐
  while (i + 1 < limit && a[i] === b[i] && a[i + 1] === b[i + 1]) i += 2
  return i
}

/** 返回首个差异所在的字节序号（从 1 起），无差异或某一侧为空时返回 null。 */
export function findFirstDiffByte(a: string, b: string): number | null {
  if (a.length === 0 || b.length === 0) return null
  const limit = Math.min(a.length, b.length)
  for (let i = 0; i < limit; i += 2) {
    if (a.slice(i, i + 2) !== b.slice(i, i + 2)) return i / 2 + 1
  }
  return a.length === b.length ? null : limit / 2 + 1
}

/** 从源码里提取 pragma solidity 版本，作为部署清单缺失时的兜底（与 v1 同算法）。 */
export function extractPragmaVersion(source: string): string | null {
  const match = source.match(/pragma\s+solidity\s+([^;]+);/)
  if (!match) return null
  const spec = match[1].trim()
  if (spec.startsWith('^') || spec.startsWith('~') || spec.startsWith('>=')) {
    const found = spec.match(/(\d+\.\d+\.\d+)/)
    return found ? found[1] : null
  }
  if (spec.includes('<')) {
    const found = spec.match(/(\d+\.\d+\.\d+)/)
    return found ? found[1] : null
  }
  return /^\d+\.\d+\.\d+$/.test(spec) ? spec : null
}
