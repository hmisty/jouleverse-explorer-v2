// 合约验证：编译产物的「可复现性」判定（P5-7 第二步）
//
// 背景（2026-11-30 实测，19 个主网合约全量跑过）：
// 把清单里的参数原样喂给对应版本的 solc，编译出的运行时代码与链上代码
// **字节长度 100% 相同**，但直接比对会失败——因为 `immutable` 变量在编译产物里
// 是**全零占位**，真实值在构造函数执行时才 patch 进去。
//
// 实测 WJ 合约：196 个差异字节，全部落在 9 个 immutable 槽位上：
//   PERMIT_TYPEHASH  → 链上 0x6e71edae…（keccak256 常量）
//   deploymentChainId→ 链上 0x0e52（3666）
//   _DOMAIN_SEPARATOR→ 链上 0x12139475…（依赖 chainId + 本合约地址）
//   CALLBACK_SUCCESS → 链上 0x439148f0…（keccak256 常量）
// 除此之外没有一个字节不同。这证明「源码 + 编译参数」是对的。
//
// ⚠️ 如果照 v1 的做法（只去元数据后直接比），这个合约会永远显示「验证失败 99%」，
// 而这个结论是**错的**——用户会以为链上代码被改过。
// 正确做法：把 immutable 槽位从比对中剔除，并明确告知「这几处是部署时写入的，无法从源码得出」。

import type { Hex } from 'viem'
import { normalizeBytecode, stripMetadata } from './bytecode-verification'

/** solc 输出的 immutableReferences：[AST id] → [{start, length}]（字节偏移） */
export type ImmutableReferences = Readonly<Record<string, readonly { start: number; length: number }[]>>

export interface ImmutableSlot {
  /** AST 节点 id（solc 内部编号，不对应源码行号） */
  astId: string
  start: number
  length: number
}

/**
 * 把 solc 的 immutableReferences 摊平成按偏移排序的槽位列表。
 *
 * 对畸形输入保持沉默（返回空数组）而不是抛异常：这个函数在渲染路径上被调用，
 * solc 输出结构被上游改动时应该退化成「不做 mask」，而不是整页白屏。
 */
export function flattenImmutableSlots(refs: ImmutableReferences | undefined | null): ImmutableSlot[] {
  if (!refs || typeof refs !== 'object') return []
  const slots: ImmutableSlot[] = []
  for (const [astId, list] of Object.entries(refs)) {
    if (!Array.isArray(list)) continue
    for (const ref of list) {
      if (!ref || typeof ref.start !== 'number' || typeof ref.length !== 'number') continue
      slots.push({ astId, start: ref.start, length: ref.length })
    }
  }
  return slots.sort((a, b) => a.start - b.start)
}

export interface ReproComparison {
  /** 剔除 immutable 槽位与元数据后，两侧是否完全一致 */
  reproducible: boolean
  /** 是否因为剔除了 immutable 才一致（false = 连剔除都不一致，说明编译参数真的错了） */
  needsImmutableMask: boolean
  /** 参与 mask 的槽位数（已过滤掉落在元数据区/越界的槽位） */
  immutableSlotCount: number
  /** 剔除后仍存在的差异字节序号（从 1 起，最多 10 个，便于定位） */
  residualDiffBytes: number[]
  /** 两侧字节长度（去 0x、按字节） */
  compiledLength: number
  onChainLength: number
}

/**
 * 判定编译产物是否「可复现」链上代码。
 *
 * 判定顺序很重要：
 * 1. 先比全量（含元数据）——完全相同就是最佳情况，直接通过；
 * 2. 再去元数据比——只有元数据不同也算通过（源码里加注释/挪文件路径的常见情形）；
 * 3. 最后把 immutable 槽位一起剔除——此时若一致，说明逻辑完全可复现，
 *    差异只是部署时写入的值。**必须把这条单独标出来**，
 *    否则「验证通过」会误导成「连 immutable 值都能从源码算出来」。
 *
 * 任一步通过即 `reproducible: true`，但 `needsImmutableMask` 会告诉调用方用的是哪一步。
 */
export function compareReproducibility(
  compiledRaw: string,
  onChainRaw: string,
  refs?: ImmutableReferences,
): ReproComparison {
  const compiled = normalizeBytecode(compiledRaw)
  const onChain = normalizeBytecode(onChainRaw)

  // 槽位偏移是相对**完整运行时代码**的；stripMetadata 只砍尾部，前端偏移不变。
  // 但要保证槽位整体落在「去掉元数据后的本体」里，否则拿短串去切会切错。
  const compiledBody = stripMetadata(compiled).code
  const compiledBytes = compiled.length / 2
  const onChainBytes = onChain.length / 2
  const bodyBytes = compiledBody.length / 2
  const usableSlots = flattenImmutableSlots(refs).filter(
    s => s.length > 0 && s.start >= 0 && s.start + s.length <= bodyBytes,
  )

  const base = {
    compiledLength: compiledBytes,
    onChainLength: onChainBytes,
    immutableSlotCount: usableSlots.length,
  }

  // 第 1 步：全量
  if (compiled.length > 0 && compiled === onChain) {
    return { ...base, reproducible: true, needsImmutableMask: false, residualDiffBytes: [] }
  }

  // 第 2 步：去元数据
  const onChainBody = stripMetadata(onChain).code
  if (compiledBody.length > 0 && compiledBody === onChainBody) {
    return { ...base, reproducible: true, needsImmutableMask: false, residualDiffBytes: [] }
  }

  // 第 3 步：再剔除 immutable 槽位。
  // 长度不同时无论怎么剔除都不可能一致 —— 直接给结论，别让人等一个假希望。
  if (usableSlots.length === 0 || compiledBody.length !== onChainBody.length) {
    return {
      ...base,
      reproducible: false,
      needsImmutableMask: false,
      residualDiffBytes: collectDiffBytes(compiledBody, onChainBody),
    }
  }

  const residual = collectDiffBytes(compiledBody, onChainBody, usableSlots)
  return {
    ...base,
    reproducible: residual.length === 0,
    needsImmutableMask: residual.length === 0,
    residualDiffBytes: residual,
  }
}

/**
 * 收集差异字节（1 起序号）。
 *
 * `mask` 给出时，落在槽位区间内的差异被忽略——这些字节是部署时写入的，
 * 源码层面本来就不该相同。
 */
export function collectDiffBytes(
  a: string,
  b: string,
  mask: readonly ImmutableSlot[] = [],
): number[] {
  const diffs: number[] = []
  const limit = Math.min(a.length, b.length)
  for (let i = 0; i < limit; i += 2) {
    if (a.slice(i, i + 2) === b.slice(i, i + 2)) continue
    const byteIndex = i / 2
    if (mask.some(slot => byteIndex >= slot.start && byteIndex < slot.start + slot.length)) continue
    diffs.push(byteIndex + 1)
    if (diffs.length >= 10) break
  }
  return diffs
}

/**
 * 从链上代码里读出 immutable 槽位的实际值，用于在 UI 上展示
 * 「这个位置部署时被写成了什么」——这是判断「是不是同一个合约」的实证，
 * 比一句「验证通过」有信息量得多。
 *
 * 越界的槽位直接不产出：宁可少一行，也不能把半截值标成完整取值。
 */
export function readImmutableValues(
  onChain: string,
  slots: readonly ImmutableSlot[],
): { astId: string; start: number; length: number; value: Hex }[] {
  const code = normalizeBytecode(onChain)
  const values: { astId: string; start: number; length: number; value: Hex }[] = []
  for (const slot of slots) {
    const from = slot.start * 2
    const to = (slot.start + slot.length) * 2
    if (slot.start < 0 || slot.length <= 0 || to > code.length) continue
    values.push({ astId: slot.astId, start: slot.start, length: slot.length, value: `0x${code.slice(from, to)}` as Hex })
  }
  return values
}
