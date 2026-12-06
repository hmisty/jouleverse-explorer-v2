/**
 * 首页「网络状态」判据（v1 `mainController.js:25` 对等）
 *
 * v1 的判据是 `current - result.timestamp < 60`：
 *   // last block is within 60 sec
 *   $scope.status = '🟢 数据正常'  else '🔴 数据异常'
 *
 * v2 原来用 `< 300`（`bc33ed0` 起的 `home.vue`，注释写「5 分钟内有新区块则在线」）。
 * 这个阈值把判据放宽了 5 倍，后果不是「更宽容」而是「几乎恒为在线」：
 * Jouleverse 实测平均出块 **15.00 秒**（2026-12-06 抽样 100 块），
 * 60 秒 ≈ 4 个块不出，300 秒 ≈ **20 个块**不出。
 * 也就是说链真出问题时，这个指示器要接近 5 分钟才变色——那时候用户早就
 * 在抱怨「交易卡住了」，指示灯只是跟着重复一遍用户已经知道的事。
 *
 * 但也不能直接抄 60：v2 有另一层信息优势——**WS 实时推送**（`wsConnected`）。
 * 有推送时「最新块龄」本来就应该很小；没推送时（WS 断了/被墙/浏览器不支持）
 * 只能靠轮询，此时 60 秒的边界值太紧，一次慢轮询就会误报离线。
 * 所以判据按「有没有实时推送」分两档，而不是一个数字打天下。
 */

/** 实测平均出块时间（秒）。2026-12-06 对 rpc.jnsdao.com 抽样 100 块，结果 15.00。 */
export const AVG_BLOCK_TIME_SECONDS = 15

/** v1 的原始阈值：4 个块。保留这个名字，是为了让对等关系在代码里可见。 */
export const V1_STALE_THRESHOLD_SECONDS = 60

export type NetworkStatus = 'online' | 'offline' | 'unknown'

export interface NetworkStatusInput {
  /** 最新区块时间戳（秒）。拿不到传 null。 */
  latestBlockTimestamp: number | null
  /** 当前时间（秒）。显式传入而不是内部取 Date.now()，便于单测。 */
  now: number
  /**
   * 是否有 WS 实时推送。有推送时用 60s（v1 阈值）；没有时放宽到 2 个出块周期。
   * 不给则按「没有推送」处理（轮询方是信息更少的一方，用宽阈值）。
   */
  hasLivePush?: boolean
}

/**
 * 无实时推送时的阈值：2 个出块周期 = 30 秒。
 *
 * 为什么不是 v1 的 60：这里放宽到 60 也可以，但 60 秒已经意味着「连续 4 个块没来」，
 * 对轮询方来说，只要轮询间隔（30s）没丢一次以上就不该报警。
 * 取 2 个周期 = 30s，与轮询间隔同阶，误报率与灵敏度都还能接受。
 * 关键是**它必须比 300 小一个量级**，否则指示灯没有信息量。
 */
export const POLLING_STALE_THRESHOLD_SECONDS = AVG_BLOCK_TIME_SECONDS * 2

/**
 * 判定网络状态。
 *
 * 三种情况要分开：
 * - 拿不到时间戳 → unknown（不是 offline。没数据 ≠ 链挂了，
 *   把「我们没查到」显示成「链出问题」是让用户去怀疑一个不存在的问题）
 * - 时间戳在未来（本机时钟偏慢）→ online。时钟偏差不是链的问题。
 * - 超过阈值 → offline
 */
export function describeNetworkStatus(input: NetworkStatusInput): NetworkStatus {
  const { latestBlockTimestamp, now, hasLivePush = false } = input

  if (latestBlockTimestamp === null || !Number.isFinite(latestBlockTimestamp)) {
    return 'unknown'
  }
  if (!Number.isFinite(now)) return 'unknown'

  const age = now - latestBlockTimestamp
  // 本机时钟比链慢时会得到负值。当作 0 处理（刚刚出块），不要判成异常。
  if (age < 0) return 'online'

  const threshold = hasLivePush ? V1_STALE_THRESHOLD_SECONDS : POLLING_STALE_THRESHOLD_SECONDS
  return age < threshold ? 'online' : 'offline'
}

/** 状态 → 文案。unknown 必须是「检测中」而不是「离线」。 */
export function networkStatusText(status: NetworkStatus): string {
  switch (status) {
    case 'online':
      return '网络在线'
    case 'offline':
      return '网络离线'
    case 'unknown':
      return '检测中...'
  }
}

/** 该阈值下「相当于几个块没出」，用于悬浮提示解释判据（可选展示）。 */
export function staleBlocks(thresholdSeconds: number): number {
  return Math.round(thresholdSeconds / AVG_BLOCK_TIME_SECONDS)
}
