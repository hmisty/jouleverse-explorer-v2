/**
 * 自定义 ABI 交互的纯逻辑层（v1 `tools/contractx` 的「粘贴 ABI + 地址 → 函数表单」对等）
 *
 * v1 是 web3.eth.Contract(abi, address) 直接吃 JSON ABI 字符串，表单从 ABI 自动铺开。
 * v2 的对应物不能依赖 web3，且必须能在 10 毫秒内测完，所以拆成三段纯函数：
 *   1. `parseAbiJson`  —— 校验并归一化用户粘贴的 ABI
 *   2. `parseArgValue` —— 把输入框里的字符串按 solidity 类型转成 viem 入参
 *   3. `encodeCalldata`—— 生成 calldata（v1 的「calldata 生成」能力）
 *
 * 三条硬约束：
 * - **不猜**。ABI 不合法就报错并指出位置，不做「尽力修复」——错修的 ABI 会让用户对着
 *   错误的选择器发交易，比直接失败危险得多。
 * - **不做单位换算**。用户填 1000000000000000000 就是 1e18 wei，不替他换算成 1 J。
 *   换算是视图层可选提示，不是解析层默认行为。
 * - **uint 上界严判**。填一个超过 2^256-1 的数直接报错，而不是让它静默溢出成别的值。
 */
import { encodeFunctionData, toFunctionSelector, type Abi, type AbiFunction } from 'viem'

export interface AbiFnParam {
  name: string
  type: string
  /** tuple 类型的子组件 */
  components?: AbiFnParam[]
}

export interface AbiFnInput {
  name: string
  stateMutability: string
  inputs: AbiFnParam[]
  outputs: AbiFnParam[]
  /** 4 字节选择器，便于用户核对 */
  selector: string
  /** 函数签名，如 `transfer(address,uint256)` */
  signature: string
}

export type ParseAbiResult =
  | { ok: true; functions: AbiFnInput[]; ignored: number }
  | { ok: false; error: string }

function normalizeParam(p: unknown): AbiFnParam | null {
  if (!p || typeof p !== 'object') return null
  const o = p as { name?: unknown; type?: unknown; components?: unknown }
  if (typeof o.type !== 'string') return null
  const param: AbiFnParam = { name: typeof o.name === 'string' ? o.name : '', type: o.type }
  if (Array.isArray(o.components)) {
    const subs = o.components.map(normalizeParam).filter((x): x is AbiFnParam => x !== null)
    if (subs.length !== o.components.length) return null
    param.components = subs
  }
  return param
}

/**
 * 解析用户粘贴的 ABI（JSON 数组）。
 *
 * `ignored` 计数被跳过的条目（event / error / constructor / fallback / receive 以及结构不全的）——
 * 这些不是错误，但用户应当知道「我粘了 20 条，只有 6 个函数可用」。
 */
export function parseAbiJson(text: string): ParseAbiResult {
  const raw = (text ?? '').trim()
  if (!raw) return { ok: false, error: '请粘贴 ABI（JSON 数组）' }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (e) {
    return { ok: false, error: `不是合法 JSON：${(e as Error).message}` }
  }

  // 兼容 Hardhat artifact 整体粘贴（{ abi: [...] }）——v1 用户常这么干
  const arr = Array.isArray(parsed)
    ? parsed
    : (parsed && typeof parsed === 'object' && Array.isArray((parsed as { abi?: unknown }).abi))
      ? (parsed as { abi: unknown[] }).abi
      : null
  if (!arr) return { ok: false, error: 'ABI 必须是 JSON 数组（或含 abi 字段的 artifact）' }
  if (arr.length === 0) return { ok: false, error: 'ABI 数组为空' }

  const functions: AbiFnInput[] = []
  let ignored = 0
  for (const item of arr) {
    const o = item as { type?: unknown; name?: unknown; inputs?: unknown; outputs?: unknown; stateMutability?: unknown }
    if (!o || typeof o !== 'object' || o.type !== 'function' || typeof o.name !== 'string' || !o.name) {
      ignored++
      continue
    }
    const inputsRaw = Array.isArray(o.inputs) ? o.inputs : []
    const outputsRaw = Array.isArray(o.outputs) ? o.outputs : []
    const inputs = inputsRaw.map(normalizeParam)
    const outputs = outputsRaw.map(normalizeParam)
    if (inputs.some(x => x === null) || outputs.some(x => x === null)) {
      ignored++
      continue
    }
    const fn = {
      type: 'function',
      name: o.name,
      inputs: inputs as AbiFnParam[],
      outputs: outputs as AbiFnParam[],
      stateMutability: typeof o.stateMutability === 'string' ? o.stateMutability : 'nonpayable',
    }
    let selector = ''
    try {
      selector = toFunctionSelector(fn as unknown as AbiFunction)
    } catch {
      ignored++ // 参数类型无法归一化（多见于 0.4 时代的怪 ABI）
      continue
    }
    const signature = `${fn.name}(${(inputs as AbiFnParam[]).map(p => p.type).join(',')})`
    functions.push({
      name: fn.name,
      stateMutability: fn.stateMutability,
      inputs: inputs as AbiFnParam[],
      outputs: outputs as AbiFnParam[],
      selector,
      signature,
    })
  }

  if (functions.length === 0) {
    return { ok: false, error: `ABI 里没有可用函数（${arr.length} 条条目全部被跳过）` }
  }
  return { ok: true, functions, ignored }
}

export type ParseArgResult = { ok: true; value: unknown } | { ok: false; error: string }

const UINT256_MAX = (1n << 256n) - 1n

/** 按 solidity 类型把字符串解析成 viem 需要的 JS 值 */
export function parseArgValue(raw: string, param: AbiFnParam): ParseArgResult {
  const text = (raw ?? '').trim()
  const type = param.type

  // 数组类型：支持 JSON 形式 ["1","2"] 或逗号分隔 1,2
  if (type.endsWith('[]')) {
    if (!text) return { ok: false, error: '数组不能为空（空数组请填 []）' }
    const inner = type.slice(0, -2)
    let items: string[]
    if (text.startsWith('[')) {
      try {
        const v = JSON.parse(text)
        if (!Array.isArray(v)) return { ok: false, error: '数组格式应为 [..]' }
        items = v.map(x => String(x))
      } catch {
        return { ok: false, error: '数组不是合法 JSON' }
      }
    } else {
      items = text.split(',').map(s => s.trim())
    }
    const out: unknown[] = []
    for (const [i, item] of items.entries()) {
      const r = parseArgValue(item, { name: '', type: inner })
      if (!r.ok) return { ok: false, error: `第 ${i + 1} 项：${r.error}` }
      out.push(r.value)
    }
    return { ok: true, value: out }
  }

  if (type === 'bool') {
    if (text === 'true' || text === '1') return { ok: true, value: true }
    if (text === 'false' || text === '0') return { ok: true, value: false }
    return { ok: false, error: 'bool 只能是 true / false（或 1 / 0）' }
  }

  if (type === 'address') {
    if (!/^0x[0-9a-fA-F]{40}$/.test(text)) return { ok: false, error: '地址应为 0x + 40 位十六进制' }
    return { ok: true, value: text }
  }

  if (type.startsWith('uint') || type.startsWith('int')) {
    if (!/^-?\d+$/.test(text)) return { ok: false, error: '整数类型只能填十进制非负/负整数' }
    let v: bigint
    try {
      v = BigInt(text)
    } catch {
      return { ok: false, error: '数值超出可表示范围' }
    }
    if (type.startsWith('uint') && v < 0n) return { ok: false, error: 'uint 不能为负' }
    if (v > UINT256_MAX || v < -(1n << 255n)) return { ok: false, error: '数值超出 256 位范围' }
    return { ok: true, value: v }
  }

  if (type === 'string') return { ok: true, value: text }

  if (type.startsWith('bytes')) {
    if (!/^0x([0-9a-fA-F]{2})*$/.test(text)) return { ok: false, error: 'bytes 应为偶数长度的 0x 十六进制串' }
    const fixed = type !== 'bytes' ? Number(type.slice(5)) : null
    if (fixed !== null && (text.length - 2) / 2 !== fixed) {
      return { ok: false, error: `${type} 需要正好 ${fixed} 字节` }
    }
    return { ok: true, value: text }
  }

  return { ok: false, error: `暂不支持的参数类型：${type}` }
}

export type EncodeResult = { ok: true; calldata: string } | { ok: false; error: string }

/** 生成 calldata（含 4 字节选择器）；参数校验失败直接返回错误，不产出半成品 */
export function encodeCalldata(
  abi: Abi,
  fnName: string,
  params: AbiFnParam[],
  rawArgs: string[],
): EncodeResult {
  if (rawArgs.length !== params.length) {
    return { ok: false, error: `该函数需要 ${params.length} 个参数，收到 ${rawArgs.length} 个` }
  }
  const values: unknown[] = []
  for (const [i, param] of params.entries()) {
    const r = parseArgValue(rawArgs[i] ?? '', param)
    if (!r.ok) return { ok: false, error: `参数 ${param.name || i}：${r.error}` }
    values.push(r.value)
  }
  try {
    const data = encodeFunctionData({
      abi,
      functionName: fnName,
      args: values,
    } as never)
    return { ok: true, calldata: data }
  } catch (e) {
    return { ok: false, error: `编码失败：${(e as { shortMessage?: string; message?: string }).shortMessage
      ?? (e as Error).message}` }
  }
}

/** 把 ABI 里所有 function 条目转成 viem 可用的最小 Abi（只保留 function，避免 event/error 干扰编码） */
export function toFunctionOnlyAbi(functions: AbiFnInput[]): Abi {
  return functions.map(f => ({
    type: 'function',
    name: f.name,
    stateMutability: f.stateMutability,
    inputs: f.inputs,
    outputs: f.outputs,
  })) as unknown as Abi
}
