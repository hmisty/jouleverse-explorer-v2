// PinPanel 的纯逻辑层（从 385 行组件里抽出）
//
// 这些函数原本埋在 src/components/PinPanel.vue 的 <script setup> 里，
// 因此**无法被测试**：组件层不在 check-feature-roadmap.ts 的扫描范围，
// 也没有任何 spec 引用它。而它们恰好是这块功能里唯一能离线验证的部分
// —— 拓扑排序错 → 读到空值；格式化错 → 把 0 显示成普通数字；
// 参数转换错 → 发给合约的 argv 类型不对（bool 变字符串、uint 精度丢失）。
//
// 抽出后 tests/pin-panel-logic.spec.ts 10ms 跑完，不再需要模拟钱包与 multicall。

import type { PinConfig } from '../contracts/toolbox'
import { extractPinRefs, type PinEnv, type PinValue } from './pinExpr'

/** 收集 pin 的全部表达式（args / expr / cond），用于判断依赖 */
export function pinExprs(p: Pick<PinConfig, 'args' | 'expr' | 'cond'>): string[] {
  return [
    ...(p.args ?? []),
    ...(p.expr ? [p.expr] : []),
    ...(p.cond?.expr ? [p.cond.expr] : []),
  ]
}

/**
 * 依赖拓扑排序：被引用的 pin 必须排在引用者之前。
 *
 * 循环依赖不抛错——面板仍有可用价值，只跳过该回边（依赖方会读到未定义值并显示错误），
 * 比整块面板白屏好。返回顺序对同一批无依赖的 pin 保持原声明顺序，保证 UI 稳定。
 */
export function topoSort(pins: PinConfig[], onCycle?: (label: string) => void): PinConfig[] {
  const byLabel = new Map(pins.map((p) => [p.label, p]))
  const visited = new Set<string>()
  const stack = new Set<string>()
  const order: PinConfig[] = []

  const refsOf = (p: PinConfig): string[] => {
    const refs = new Set<string>()
    for (const e of pinExprs(p)) {
      for (const r of extractPinRefs(e)) refs.add(r)
    }
    // 只保留「确实是另一个 pin」的引用；$v 是当前函数返回值，不算依赖
    return [...refs].filter((r) => r !== 'v' && byLabel.has(r))
  }

  const visit = (p: PinConfig) => {
    if (visited.has(p.label)) return
    if (stack.has(p.label)) {
      onCycle?.(p.label)
      return
    }
    stack.add(p.label)
    for (const r of refsOf(p)) {
      const dep = byLabel.get(r)
      if (dep) visit(dep)
    }
    stack.delete(p.label)
    visited.add(p.label)
    order.push(p)
  }

  for (const p of pins) visit(p)
  return order
}

/** 某 pin 是否引用了 env 里尚未计算出的值（$v 除外，它是本次调用的返回值） */
export function needsEnvFlush(
  p: Pick<PinConfig, 'args' | 'expr' | 'cond'>,
  env: PinEnv,
): boolean {
  for (const expr of pinExprs(p)) {
    for (const name of extractPinRefs(expr)) {
      if (name === 'v') continue
      if (!(name in env)) return true
    }
  }
  return false
}

/** 链上返回值 → 表达式环境值（bigint 保留，元组的数字键丢弃） */
export function toEnvValue(v: unknown): PinValue {
  if (typeof v === 'bigint' || typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return v
  if (Array.isArray(v)) return v.map(toEnvValue)
  if (v && typeof v === 'object') {
    const o: Record<string, PinValue> = {}
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (/^\d+$/.test(k)) continue // 跳过元组数字键（viem 结果同时带 0/1 下标与字段名）
      o[k] = toEnvValue(val)
    }
    return o
  }
  return String(v)
}

/** 按 format 把表达式的值渲染成展示文本 */
export function fmtValue(v: PinValue, format: PinConfig['format']): string {
  switch (format) {
    case 'number':
      return Number(v).toLocaleString('en-US')
    case 'percent':
      return `${Number(v).toFixed(2)}%`
    case 'j':
      return typeof v === 'bigint' ? formatJ(v) : String(v)
    case 'address':
      return typeof v === 'string' && v.startsWith('0x') && v.length > 12
        ? `${v.slice(0, 6)}…${v.slice(-4)}`
        : String(v)
    case 'timestamp': {
      const n = Number(v)
      if (!Number.isFinite(n) || n === 0) return String(v)
      return new Date(n * 1000).toLocaleString('zh-CN', { hour12: false })
    }
    case 'bool':
      return v === true || v === 'true' ? '✅' : '❌'
    case 'text':
      return String(v)
    case 'raw':
    default:
      return JSON.stringify(toPlain(v))
  }
}

/** 1 J = 1e18 wei；用 BigInt 除法避免 Number 丢精度（与 amount-dual 口径一致） */
function formatJ(wei: bigint): string {
  const base = 10n ** 18n
  const whole = wei / base
  const frac = wei % base
  if (frac === 0n) return `${whole} J`
  const fracStr = frac.toString().padStart(18, '0').replace(/0+$/, '')
  return `${whole}.${fracStr} J`
}

/** bigint → 字符串，嵌套结构递归展开（JSON.stringify 不能直接序列化 bigint） */
function toPlain(x: PinValue): unknown {
  if (typeof x === 'bigint') return x.toString()
  if (Array.isArray(x)) return x.map(toPlain)
  if (x && typeof x === 'object') {
    const o: Record<string, unknown> = {}
    for (const [k, val] of Object.entries(x as Record<string, PinValue>)) o[k] = toPlain(val)
    return o
  }
  return x
}

/** 按 ABI 输入类型把表达式值转成合约调用参数 */
export function coerceArg(v: PinValue, type: string): unknown {
  if (type === 'bool') return v === true || v === 'true'
  if (type === 'address' || type.startsWith('bytes')) return String(v)
  // uint/int 走 BigInt：Number(v) 在 >2^53 时会静默丢精度（金额类参数尤其危险）
  if (type.startsWith('uint') || type.startsWith('int')) return toBigIntStrict(v)
  if (type.endsWith('[]')) return String(v)
  return String(v)
}

/**
 * 转 BigInt，但拒绝「转出来是个坏值」的输入。
 *
 * 原实现 `BigInt(Math.trunc(Number(v)))`：Number('') = 0、Number(NaN) = NaN，
 * 于是空字符串或未就绪的值会被静默当成 0 发给合约——链上要么 revert，
 * 要么执行一次「参数为 0」的调用，结果看起来正常但含义完全变了。
 */
function toBigIntStrict(v: PinValue): bigint {
  if (typeof v === 'bigint') return v
  if (typeof v === 'boolean') return v ? 1n : 0n
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error('pin 表达式: 数值参数不是有限数')
    if (!Number.isInteger(v)) throw new Error(`pin 表达式: 整数参数不能带小数（${v}）`)
    if (!Number.isSafeInteger(v)) throw new Error('pin 表达式: 整数参数超出安全范围，请用字符串传入')
    return BigInt(v)
  }
  const s = String(v).trim()
  if (s === '') throw new Error('pin 表达式: 整数参数为空')
  if (!/^-?\d+$/.test(s)) throw new Error(`pin 表达式: 整数参数不是整数（${s}）`)
  return BigInt(s)
}
