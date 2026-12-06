import { describe, expect, it } from 'vitest'
import {
  AVG_BLOCK_TIME_SECONDS,
  V1_STALE_THRESHOLD_SECONDS,
  POLLING_STALE_THRESHOLD_SECONDS,
  describeNetworkStatus,
  networkStatusText,
  staleBlocks,
} from '../src/utils/network-status'

const NOW = 1_800_000_000 // 固定时间基准，避免与真实时钟耦合

describe('describeNetworkStatus — 拿不到数据时是 unknown，不是 offline', () => {
  it('时间戳为 null → unknown', () => {
    expect(describeNetworkStatus({ latestBlockTimestamp: null, now: NOW })).toBe('unknown')
  })

  it('时间戳是 NaN / Infinity → unknown', () => {
    expect(describeNetworkStatus({ latestBlockTimestamp: Number.NaN, now: NOW })).toBe('unknown')
    expect(describeNetworkStatus({ latestBlockTimestamp: Number.POSITIVE_INFINITY, now: NOW })).toBe('unknown')
  })

  it('now 非法 → unknown', () => {
    expect(describeNetworkStatus({ latestBlockTimestamp: NOW, now: Number.NaN })).toBe('unknown')
  })
})

describe('describeNetworkStatus — 有实时推送时用 v1 的 60 秒', () => {
  const at = (age: number) =>
    describeNetworkStatus({ latestBlockTimestamp: NOW - age, now: NOW, hasLivePush: true })

  it('刚出块（0 秒）→ online', () => {
    expect(at(0)).toBe('online')
  })

  it('59 秒 → online（v1 判据 <60）', () => {
    expect(at(59)).toBe('online')
  })

  it('60 秒 → offline（v1 判据严格小于 60）', () => {
    expect(at(60)).toBe('offline')
  })

  it('299 秒 → offline（这正是 v2 原来会误判成 online 的区间）', () => {
    expect(at(299)).toBe('offline')
  })
})

describe('describeNetworkStatus — 无推送时放宽到 2 个出块周期', () => {
  const at = (age: number) =>
    describeNetworkStatus({ latestBlockTimestamp: NOW - age, now: NOW })

  it('没给 hasLivePush 时按「无推送」处理（轮询方信息更少，用宽阈值）', () => {
    expect(at(29)).toBe('online')
    expect(at(30)).toBe('offline')
  })

  it('显式 hasLivePush=false 与不传等价', () => {
    const withFalse = describeNetworkStatus({ latestBlockTimestamp: NOW - 30, now: NOW, hasLivePush: false })
    expect(withFalse).toBe('offline')
  })

  it('无推送时的阈值仍是 30 秒，比 v2 原来的 300 小一个量级', () => {
    expect(POLLING_STALE_THRESHOLD_SECONDS).toBe(30)
    expect(POLLING_STALE_THRESHOLD_SECONDS).toBeLessThan(300 / 5)
  })
})

describe('describeNetworkStatus — 时钟偏差', () => {
  it('本机时钟比链慢（时间戳在未来）→ online，不判异常', () => {
    const r = describeNetworkStatus({ latestBlockTimestamp: NOW + 120, now: NOW, hasLivePush: true })
    expect(r).toBe('online')
  })

  it('未来时间戳即便差很多也不报 offline（时钟问题不是链问题）', () => {
    const r = describeNetworkStatus({ latestBlockTimestamp: NOW + 86400, now: NOW })
    expect(r).toBe('online')
  })
})

describe('判据口径', () => {
  it('实测出块时间常量是 15 秒（2026-12-06 抽样 100 块）', () => {
    expect(AVG_BLOCK_TIME_SECONDS).toBe(15)
  })

  it('v1 阈值 60 秒 ≈ 4 个块，v2 原来的 300 秒 ≈ 20 个块', () => {
    expect(staleBlocks(V1_STALE_THRESHOLD_SECONDS)).toBe(4)
    expect(staleBlocks(300)).toBe(20)
  })

  it('v1 阈值与实测出块时间一致（60 不是拍出来的数字）', () => {
    expect(V1_STALE_THRESHOLD_SECONDS).toBe(AVG_BLOCK_TIME_SECONDS * 4)
  })
})

describe('networkStatusText', () => {
  it('三种状态各有可读文案', () => {
    expect(networkStatusText('online')).toBe('网络在线')
    expect(networkStatusText('offline')).toBe('网络离线')
    expect(networkStatusText('unknown')).toBe('检测中...')
  })

  it('unknown 的文案绝不能是「离线」（没查到 ≠ 链挂了）', () => {
    expect(networkStatusText('unknown')).not.toContain('离线')
  })
})
