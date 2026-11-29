/**
 * 合约事件查询的纯逻辑层（v1 `tools/core/index.html` 的 Events 面板对等）
 *
 * v1 的做法是 `contract.events.allEvents({ fromBlock }, cb)` —— web3 1.x 的 allEvents
 * 同时做了「按块号区间拉历史」和「建 filter 订阅后续」，两种语义揉在一起。
 * v2 拆成两件独立的事：
 *   1. 拉历史：`eth_getLogs` 一次性按区间取（一次调用，不扫全链）
 *   2. 订阅：可选，WS `watchContractEvent`，只推新块
 *
 * 本模块只管第 1 件里「区间怎么算」和「日志怎么读」这两段纯逻辑：
 * 没有 RPC、没有 DOM、没有 Vue，10 毫秒能测完。
 *
 * ⚠️ 硬性约束（P5-6 验收要点）：**事件按块号区间拉取，不扫全链**。
 * 全链扫描在 Jouleverse 上是自伤——公共节点会被一次几十万块的 getLogs 打满，
 * 且前端没有分页保护时会把返回体全塞进内存。所以这里有两道闸：
 *   - `MAX_BLOCK_SPAN` 单次区间上限
 *   - `fromBlock > toBlock` / 起点高于最新高度 直接拒绝，而不是「查了返回空」
 */
import { decodeEventLog, type Abi, type Log } from 'viem'

/** 「最近 N 块」缺省值，与 v1 的 `from = 50` 对齐 */
export const DEFAULT_RECENT_BLOCKS = 50
/** 单次拉取的区间上限。5000 块 ≈ 20 小时，一次 getLogs 在公共节点上可接受。 */
export const MAX_BLOCK_SPAN = 5000

export type EventRangeCriteria = 'last-n' | 'from-block'

export interface BlockRange {
  fromBlock: bigint
  toBlock: bigint
  /** toBlock - fromBlock + 1，含两端 */
  spanBlocks: number
}

export type RangeResult =
  | { ok: true; range: BlockRange; note: string }
  | { ok: false; error: string }

/**
 * 把「最近 N 块 / 从某块开始」翻译成确定的块号区间。
 *
 * @param criteria 查询口径
 * @param input    用户原始输入（字符串，来自输入框）
 * @param latestBlock 当前最新高度（bigint；由调用方从 RPC 取，本函数不查链）
 */
export function resolveBlockRange(
  criteria: EventRangeCriteria,
  input: string,
  latestBlock: bigint,
): RangeResult {
  const raw = (input ?? '').trim()

  if (latestBlock < 0n) return { ok: false, error: '最新块高无效' }

  if (criteria === 'last-n') {
    // 空输入回落缺省值（v1 也是这个行为，但它顺手把输入框改成 50；这里不改 UI，只回报值）
    const text = raw === '' ? String(DEFAULT_RECENT_BLOCKS) : raw
    if (!/^\d+$/.test(text)) return { ok: false, error: '块数必须是正整数' }
    const count = Number(text)
    if (count < 1) return { ok: false, error: '块数至少为 1' }
    if (count > MAX_BLOCK_SPAN) {
      return { ok: false, error: `单次最多查 ${MAX_BLOCK_SPAN} 块，请缩小范围` }
    }
    // 链还没长到 N 块时从 0 开始，不出现负数块号
    const from = latestBlock - BigInt(count) + 1n
    const fromBlock = from < 0n ? 0n : from
    const spanBlocks = Number(latestBlock - fromBlock + 1n)
    return {
      ok: true,
      range: { fromBlock, toBlock: latestBlock, spanBlocks },
      note: from < 0n ? `链上只有 ${latestBlock + 1n} 块，已从块 0 开始` : `最近 ${count} 块`,
    }
  }

  // criteria === 'from-block'
  if (raw === '') return { ok: false, error: '请输入起始块号' }
  if (!/^\d+$/.test(raw)) return { ok: false, error: '起始块号必须是非负整数' }
  const fromBlock = BigInt(raw)
  if (fromBlock > latestBlock) {
    return { ok: false, error: `起始块号 ${fromBlock} 高于最新高度 ${latestBlock}` }
  }
  const spanBlocks = Number(latestBlock - fromBlock + 1n)
  if (spanBlocks > MAX_BLOCK_SPAN) {
    return {
      ok: false,
      error: `从块 ${fromBlock} 到最新共 ${spanBlocks} 块，超过单次上限 ${MAX_BLOCK_SPAN}，请改用「最近 N 块」或提高起始块号`,
    }
  }
  return {
    ok: true,
    range: { fromBlock, toBlock: latestBlock, spanBlocks },
    note: `从块 ${fromBlock} 起的 ${spanBlocks} 块`,
  }
}

export interface DecodedEvent {
  /** 事件名；解不出时为 `未知事件` */
  eventName: string
  /** 已解码参数，`name: 值` 形式，按 ABI 顺序 */
  args: { name: string; value: string }[]
  blockNumber: bigint
  transactionHash: string
  address: string
  /** topics[0]，即事件签名哈希；解不出时用于人工核对 */
  topic0: string
  /** 原始 data，解码失败时原样展示，不吞掉信息 */
  data: string
}

/** bigint / 数组 / bytes 字符串化。地址做短展示由视图决定，这里给全量。 */
function render(v: unknown): string {
  if (typeof v === 'bigint') return v.toString()
  if (typeof v === 'boolean') return v ? 'true' : 'false'
  if (Array.isArray(v)) return JSON.stringify(v.map(x => (typeof x === 'bigint' ? x.toString() : x)))
  if (typeof v === 'object' && v !== null) {
    return JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x))
  }
  return String(v)
}

/**
 * 解一条日志。
 *
 * 解不出来**不是错误**：日志可能来自该合约 ABI 未声明的事件（比如 ERC20 的 Transfer
 * 在某个只声明了业务事件的 ABI 里没有），也可能是匿名事件/未来新增事件。
 * v1 直接把原始对象放进 console，v2 给一个结构化壳子 + 原文，仍然可读。
 */
export function decodeLog(log: Log, abi: Abi): DecodedEvent {
  const base = {
    blockNumber: log.blockNumber ?? 0n,
    transactionHash: log.transactionHash ?? '',
    address: log.address,
    topic0: log.topics[0] ?? '',
    data: log.data,
  }
  try {
    const decoded = decodeEventLog({
      abi,
      data: log.data,
      topics: log.topics,
      strict: false,
    })
    const eventAbi = abi.find(
      x => x.type === 'event' && x.name === decoded.eventName,
    ) as { inputs?: readonly { name?: string; indexed?: boolean }[] } | undefined
    const inputs = eventAbi?.inputs ?? []
    const raw = decoded.args as unknown

    // ⚠️ 必须校验「非 indexed 参数真的解出来了」。
    // viem 的 `strict: false` 对 data 区长度不足是**静默容忍**的：它只按 topics 解出
    // indexed 参数，非 indexed 参数直接缺失，不抛错。实测 `data: '0x1234'` 和 `data: '0x'`
    // 都能「成功」解出 `Transfer`，但 `value` 不存在。
    // 若不拦，面板会把一条数据残缺的日志渲染成完整事件 —— 比报错更糟。
    // decoded.args 是**对象**（按参数名），残缺时不是缺值而是**缺键**：
    // 只有 indexed 参数在 topics 里，data 区被截断时非 indexed 的键直接不出现。
    // 所以判据是「每个 ABI 参数都应出现在解码结果里」，不是「数组长度够不够」。
    const decodedObj = raw as Record<string, unknown>
    const missing = inputs.filter((input, i) => {
      const key = input.name || String(i)
      return !(key in decodedObj)
    })
    if (missing.length > 0) return { ...base, eventName: '未知事件', args: [] }

    const args: { name: string; value: string }[] = Array.isArray(raw)
      ? raw.map((v, i) => ({ name: inputs[i]?.name || `arg${i}`, value: render(v) }))
      : Object.entries(raw as Record<string, unknown>).map(([k, v]) => ({ name: k, value: render(v) }))
    // 再加一道：任一参数值为 undefined 说明 ABI 与日志不匹配
    if (args.some(a => a.value === 'undefined')) return { ...base, eventName: '未知事件', args: [] }
    return { ...base, eventName: String(decoded.eventName), args }
  } catch {
    return { ...base, eventName: '未知事件', args: [] }
  }
}

/** 按区块倒序（新→旧），同一块内保持 RPC 原始顺序 */
export function sortLogsNewestFirst(events: DecodedEvent[]): DecodedEvent[] {
  return [...events].sort((a, b) => (a.blockNumber === b.blockNumber ? 0 : a.blockNumber > b.blockNumber ? -1 : 1))
}

/** 统计每个事件名出现次数，按次数倒序、同次数按名字字典序，用于面板顶部概览 */
export function summarizeEvents(events: DecodedEvent[]): { eventName: string; count: number }[] {
  const map = new Map<string, number>()
  for (const e of events) map.set(e.eventName, (map.get(e.eventName) ?? 0) + 1)
  return [...map.entries()]
    .map(([eventName, count]) => ({ eventName, count }))
    .sort((a, b) => (a.count === b.count ? a.eventName.localeCompare(b.eventName) : b.count - a.count))
}
