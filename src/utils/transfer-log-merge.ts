/**
 * transfer-log-merge.ts
 *
 * 地址页「代币转账记录」的日志合并与完整性判定。
 *
 * 背景（真实缺陷，2026-12-25 复核）：AddressDetail 的 eth_getLogs 两个方向
 * （转出 / 转入）各自 `.catch(() => [])`，失败被静默吞成「空数组」。
 * 于是单侧超时/报错时页面照样打勾「X 笔记录」——用户看到的是一份**看起来完整、
 * 其实少了一半**的转账历史，最坏时「0 笔记录」把有交易的地址显示成没交易过。
 * 这比报错更糟：报错会重试，静默少数据不会。
 *
 * 本模块只做两件纯逻辑：
 *   1. `mergeTransferLogs`：合并两方向 + 按 txHash 去重 + 按区块号降序，并给出完整性状态；
 *   2. 状态语义（ok / partial / failed）由调用方决定怎么呈现。
 *
 * 去重口径保持原实现不变：同一笔 tx 可能同时触发转入+转出（自转、或同 tx 内多段），
 * 只保留先出现的一条（原实现先 out 后 in）。
 */

export interface TransferLogLike {
  transactionHash?: string
  blockNumber?: string | number
}

export type TransferQueryStatus = 'ok' | 'partial' | 'failed'

export interface TransferDirectionResult<T extends TransferLogLike = TransferLogLike> {
  logs: T[]
  failed: boolean
}

export interface MergedTransferLogs<T extends TransferLogLike = TransferLogLike> {
  logs: T[]
  status: TransferQueryStatus
  /** 失败的方向，便于界面说清「哪一侧没查到」（'out' 转出 / 'in' 转入） */
  failedSides: Array<'out' | 'in'>
}

/** 两侧都失败 = 整体失败；一侧失败 = 部分结果（不得声称完整） */
export function resolveTransferStatus(outFailed: boolean, inFailed: boolean): TransferQueryStatus {
  if (outFailed && inFailed) return 'failed'
  if (outFailed || inFailed) return 'partial'
  return 'ok'
}

export function mergeTransferLogs<T extends TransferLogLike>(
  out: TransferDirectionResult<T>,
  incoming: TransferDirectionResult<T>,
): MergedTransferLogs<T> {
  const failedSides: Array<'out' | 'in'> = []
  if (out.failed) failedSides.push('out')
  if (incoming.failed) failedSides.push('in')

  const status = resolveTransferStatus(out.failed, incoming.failed)
  // 两侧都失败：没有任何可用数据，直接返回空（调用方按「加载失败」呈现，不要当「0 笔」）
  if (status === 'failed') return { logs: [], status, failedSides }

  const seen = new Set<string>()
  const merged: T[] = []
  for (const log of [...out.logs, ...incoming.logs]) {
    const hash = log.transactionHash
    // 没有 txHash 的日志无法去重，也不能丢（丢掉等于少一条记录），原样保留
    if (hash) {
      if (seen.has(hash)) continue
      seen.add(hash)
    }
    merged.push(log)
  }

  merged.sort((a, b) => Number(b.blockNumber ?? 0) - Number(a.blockNumber ?? 0))
  return { logs: merged, status, failedSides }
}
