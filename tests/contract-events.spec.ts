import { describe, expect, it } from 'vitest'
import type { Abi, Log } from 'viem'
import { encodeEventTopics, encodeAbiParameters, parseAbi } from 'viem'
import {
  DEFAULT_RECENT_BLOCKS,
  MAX_BLOCK_SPAN,
  decodeLog,
  resolveBlockRange,
  sortLogsNewestFirst,
  summarizeEvents,
  type DecodedEvent,
} from '../src/utils/contract-events'

describe('resolveBlockRange — 最近 N 块', () => {
  it('正常区间含两端（span = N，不是 N-1）', () => {
    const r = resolveBlockRange('last-n', '50', 1000n)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.range.fromBlock).toBe(951n)
    expect(r.range.toBlock).toBe(1000n)
    // 951..1000 = 50 块。写成 1000-951=49 是最容易犯的 off-by-one
    expect(r.range.spanBlocks).toBe(50)
  })

  it('空输入回落缺省 50 块', () => {
    const r = resolveBlockRange('last-n', '', 1000n)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.range.spanBlocks).toBe(DEFAULT_RECENT_BLOCKS)
  })

  it('链高不足 N 块时从块 0 开始，不出现负数块号', () => {
    const r = resolveBlockRange('last-n', '50', 10n)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.range.fromBlock).toBe(0n)
    expect(r.range.toBlock).toBe(10n)
    expect(r.range.spanBlocks).toBe(11)
    expect(r.note).toContain('块 0')
  })

  it('恰好等于链高时 fromBlock = 0 且 span = 链高+1', () => {
    const r = resolveBlockRange('last-n', '11', 10n)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.range.fromBlock).toBe(0n)
    expect(r.range.spanBlocks).toBe(11)
  })

  it('超过单次上限被拒（不扫全链）', () => {
    const r = resolveBlockRange('last-n', String(MAX_BLOCK_SPAN + 1), 10_000_000n)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain(String(MAX_BLOCK_SPAN))
  })

  it('上限本身可以查（边界包含）', () => {
    expect(resolveBlockRange('last-n', String(MAX_BLOCK_SPAN), 10_000_000n).ok).toBe(true)
  })

  it('0 / 负数 / 小数 / 非数字全部拒绝', () => {
    for (const bad of ['0', '-1', '1.5', 'abc', '1e3', '0x10']) {
      expect(resolveBlockRange('last-n', bad, 1000n).ok, bad).toBe(false)
    }
  })

  it('纯空白等同空输入 → 回落缺省值（trim 后为空是「没填」，不是「填错了」）', () => {
    const r = resolveBlockRange('last-n', '   ', 1000n)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.range.spanBlocks).toBe(DEFAULT_RECENT_BLOCKS)
  })
})

describe('resolveBlockRange — 从块号开始', () => {
  it('正常区间', () => {
    const r = resolveBlockRange('from-block', '990', 1000n)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.range.fromBlock).toBe(990n)
    expect(r.range.spanBlocks).toBe(11)
  })

  it('起点高于最新高度 → 拒绝，而不是查空', () => {
    const r = resolveBlockRange('from-block', '1001', 1000n)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('高于最新高度')
  })

  it('起点等于最新高度可以查（只查一个块）', () => {
    const r = resolveBlockRange('from-block', '1000', 1000n)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.range.spanBlocks).toBe(1)
  })

  it('区间超上限 → 拒绝并说明实际块数', () => {
    const r = resolveBlockRange('from-block', '1', 100_000n)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('100000')
  })

  it('空输入 / 非数字拒绝', () => {
    expect(resolveBlockRange('from-block', '', 1000n).ok).toBe(false)
    expect(resolveBlockRange('from-block', 'abc', 1000n).ok).toBe(false)
    expect(resolveBlockRange('from-block', '-5', 1000n).ok).toBe(false)
  })

  it('块 0 可以查', () => {
    const r = resolveBlockRange('from-block', '0', 0n)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.range.fromBlock).toBe(0n)
  })
})

// ---------- decodeLog / 排序 / 汇总 ----------

const abi = parseAbi([
  'event Transfer(address indexed from, address indexed to, uint256 value)',
  'event Approval(address indexed owner, address indexed spender, uint256 value)',
]) as Abi

function makeLog(
  eventName: 'Transfer' | 'Approval',
  args: { from?: `0x${string}`; to?: `0x${string}`; value: bigint },
  blockNumber: bigint,
): Log {
  const topics = encodeEventTopics({
    abi,
    eventName,
    args: eventName === 'Transfer'
      ? { from: args.from, to: args.to }
      : {},
  } as never) as [`0x${string}`, ...`0x${string}`[]]
  const data = eventName === 'Transfer'
    ? encodeAbiParameters([{ type: 'uint256' }], [args.value])
    : encodeAbiParameters(
        [{ type: 'address' }, { type: 'uint256' }],
        [args.from ?? '0x0000000000000000000000000000000000000000', args.value],
      )
  return {
    address: '0x7fba9BB966189Db8C4fE33B7bf67Bfa24203c6AD',
    topics,
    data,
    blockNumber,
    transactionHash: `0x${'ab'.repeat(32)}`,
    transactionIndex: 0,
    blockHash: `0x${'cd'.repeat(32)}`,
    logIndex: 0,
    removed: false,
  } as unknown as Log
}

describe('decodeLog', () => {
  it('解出事件名与具名参数（indexed 与 非 indexed 都归到名字上）', () => {
    const log = makeLog('Transfer', { from: '0x1111111111111111111111111111111111111111', to: '0x2222222222222222222222222222222222222222', value: 42n }, 100n)
    const d = decodeLog(log, abi)
    expect(d.eventName).toBe('Transfer')
    const byName = Object.fromEntries(d.args.map(a => [a.name, a.value]))
    expect(byName.from.toLowerCase()).toBe('0x1111111111111111111111111111111111111111')
    expect(byName.to.toLowerCase()).toBe('0x2222222222222222222222222222222222222222')
    expect(byName.value).toBe('42')
    expect(d.blockNumber).toBe(100n)
  })

  it('ABI 里没有的事件 → 「未知事件」但保留原始 data，不抛错不吞信息', () => {
    const other = parseAbi(['event Other(uint256 x)']) as Abi
    const log = makeLog('Transfer', { value: 1n }, 100n)
    const d = decodeLog(log, other)
    expect(d.eventName).toBe('未知事件')
    expect(d.args).toHaveLength(0)
    expect(d.data).toBe(log.data)
    expect(d.topic0).toBe(log.topics[0])
    expect(d.blockNumber).toBe(100n)
  })

  it('data 被截断 → 静默降级为未知事件（不把整个面板炸掉）', () => {
    const log = makeLog('Transfer', { from: '0x1111111111111111111111111111111111111111', value: 1n }, 100n)
    const broken = { ...log, data: '0x1234' } as Log
    expect(decodeLog(broken, abi).eventName).toBe('未知事件')
  })
})

function ev(blockNumber: bigint, eventName = 'Transfer'): DecodedEvent {
  return { eventName, args: [], blockNumber, transactionHash: '', address: '', topic0: '', data: '0x' }
}

describe('sortLogsNewestFirst', () => {
  it('新块在前；同块保持原顺序（稳定，不因排序打乱同块内的事件次序）', () => {
    const input = [ev(5n, 'A'), ev(7n, 'B'), ev(5n, 'C'), ev(6n, 'D')]
    const out = sortLogsNewestFirst(input)
    expect(out.map(e => e.eventName)).toEqual(['B', 'D', 'A', 'C'])
  })

  it('不改原数组', () => {
    const input = [ev(1n), ev(2n)]
    const copy = [...input]
    sortLogsNewestFirst(input)
    expect(input).toEqual(copy)
  })
})

describe('summarizeEvents', () => {
  it('按次数倒序；同次数按名字字典序（顺序稳定，便于比对）', () => {
    const s = summarizeEvents([ev(1n, 'B'), ev(2n, 'A'), ev(3n, 'B'), ev(4n, 'C')])
    expect(s).toEqual([
      { eventName: 'B', count: 2 },
      { eventName: 'A', count: 1 },
      { eventName: 'C', count: 1 },
    ])
  })

  it('空数组返回空', () => {
    expect(summarizeEvents([])).toEqual([])
  })
})
