// 地址页「代币转账记录」的日志合并 + 完整性判定（2026-12-25 新增）
//
// 背景（真实缺陷）：loadTransactions 的两个 eth_getLogs 各自 `.catch(() => [])`，
// 单侧 RPC 失败被静默成空数组 → 页面照样显示「X 笔记录」，用户看到的是缺了一半的
// 历史；两侧都失败时甚至显示「0 笔 / 暂无代币转账记录」。
// 这里锁定三件事：① 完整 → ok；② 单侧失败 → partial 且保留另一侧数据；
// ③ 两侧都失败 → failed 且**不返回**「空即无交易」的假象。
import { describe, it, expect } from 'vitest'
import {
  mergeTransferLogs,
  resolveTransferStatus,
  type TransferDirectionResult,
  type TransferLogLike,
} from '../src/utils/transfer-log-merge'

const log = (hash: string, block: number): TransferLogLike => ({ transactionHash: hash, blockNumber: '0x' + block.toString(16) })
const ok = (logs: TransferLogLike[]): TransferDirectionResult => ({ logs, failed: false })

describe('resolveTransferStatus', () => {
  it('两侧成功 → ok', () => expect(resolveTransferStatus(false, false)).toBe('ok'))
  it('仅转出失败 → partial', () => expect(resolveTransferStatus(true, false)).toBe('partial'))
  it('仅转入失败 → partial', () => expect(resolveTransferStatus(false, true)).toBe('partial'))
  it('两侧都失败 → failed（不得当成「0 笔」）', () => expect(resolveTransferStatus(true, true)).toBe('failed'))
})

describe('mergeTransferLogs 完整性', () => {
  it('两侧都成功 → status ok，failedSides 为空', () => {
    const r = mergeTransferLogs(ok([log('0xa', 100)]), ok([log('0xb', 101)]))
    expect(r.status).toBe('ok')
    expect(r.failedSides).toEqual([])
    expect(r.logs).toHaveLength(2)
  })

  it('转出失败 → status partial，另一侧（转入）数据必须保留', () => {
    const r = mergeTransferLogs({ logs: [], failed: true }, ok([log('0xb', 101)]))
    expect(r.status).toBe('partial')
    expect(r.failedSides).toEqual(['out'])
    expect(r.logs.map(l => l.transactionHash)).toEqual(['0xb'])
  })

  it('转入失败 → status partial，failedSides 报 in', () => {
    const r = mergeTransferLogs(ok([log('0xa', 100)]), { logs: [], failed: true })
    expect(r.status).toBe('partial')
    expect(r.failedSides).toEqual(['in'])
    expect(r.logs).toHaveLength(1)
  })

  it('两侧都失败 → status failed，logs 空且 failedSides 两侧都在（调用方据此判「加载失败」）', () => {
    const r = mergeTransferLogs({ logs: [], failed: true }, { logs: [], failed: true })
    expect(r.status).toBe('failed')
    expect(r.failedSides).toEqual(['out', 'in'])
    expect(r.logs).toEqual([])
  })
})

describe('mergeTransferLogs 去重与排序（口径不变）', () => {
  it('同一 txHash 只保留一条（自转/同 tx 多段）', () => {
    const r = mergeTransferLogs(ok([log('0xsame', 100)]), ok([log('0xsame', 100), log('0xother', 90)]))
    expect(r.logs.map(l => l.transactionHash)).toEqual(['0xsame', '0xother'])
  })

  it('按区块号降序', () => {
    const r = mergeTransferLogs(ok([log('0xa', 100), log('0xc', 300)]), ok([log('0xb', 200)]))
    expect(r.logs.map(l => l.blockNumber)).toEqual([300, 200, 100].map(n => '0x' + n.toString(16)))
  })

  it('缺 transactionHash 的日志不参与去重也不丢（丢了等于少记录）', () => {
    const r = mergeTransferLogs(ok([{ blockNumber: '0x1' }, { blockNumber: '0x1' }]), ok([]))
    expect(r.logs).toHaveLength(2)
    expect(r.status).toBe('ok')
  })

  it('缺 blockNumber 时不抛（排序当 0）', () => {
    const r = mergeTransferLogs(ok([{ transactionHash: '0xnb' }]), ok([log('0xa', 5)]))
    expect(r.logs[0].transactionHash).toBe('0xa')
  })

  it('空两侧 → ok 且空列表（这是真的没有交易，与 failed 不同）', () => {
    const r = mergeTransferLogs(ok([]), ok([]))
    expect(r.status).toBe('ok')
    expect(r.logs).toEqual([])
  })

  it('partial 时去重仍然生效（同一 tx 不因单侧失败而出现两次）', () => {
    // 转出侧失败但带回了部分日志（真实场景：超时前拿到一页）
    const r = mergeTransferLogs({ logs: [log('0xs', 10)], failed: true }, ok([log('0xs', 10)]))
    expect(r.status).toBe('partial')
    expect(r.logs).toHaveLength(1)
  })
})
