/**
 * 顶部网络标识（v1 `showHideConnect()` 对等）
 *
 * v1 `app/index.html:151-203` 的头部始终带一个网络徽标：
 *   - `[Jouleverse Mainnet]`：`__joule_networks = { '0xe52': …, '0xf30': … }` 命中；
 *   - `[137]` 这类数字：不在已知网络里，此时**同一个链接变成 `switchNetwork()`**，
 *     也就是「网络不对」这件事本身就是切链的入口；
 *   - `[?]`：完全没检测到钱包环境，链接指向 chainlist。
 *
 * v2 原来头部只有「连接钱包 / 地址 / 余额」，没有任何网络信息。
 * 后果很具体：用户钱包停在以太坊主网时，v2 界面一切正常（只读数据来自自己的 RPC，
 * 与钱包在哪条链无关），直到发起写操作才失败——那一刻用户已经点过签名了。
 * v1 是靠这个徽标把「链不对」提前暴露在页面顶部。
 *
 * 本模块只做「输入 chainId → 输出该怎么显示 / 该不该给切链入口」的纯映射，
 * 不碰 Vue、不碰 window，便于单测。取值一律走 chainId 数值（EIP-155），
 * 不用 networkId（已废弃，多数 RPC 恒返回 1）、也不认任何字符串文案。
 */

/**
 * 已知网络：chainId → 展示名。v1 的 `__joule_networks` 就是这张表的两条
 * （v1 写 'Jouleverse Mainnet' / 'Jouleverse Testnet'）。
 *
 * ⚠️ 显示名故意用「Jouleverse」而不是 v1 的「Jouleverse Mainnet」：
 * PR #98 已把 `wallet_addEthereumChain` 的 chainName 定死为「Jouleverse」
 * （带 Mainnet 后缀会被钱包当成另一条新链再添一遍）。徽标若显示“Mainnet”，
 * 用户会以为钱包里那条网络跟这里显示的不是同一张网。两处必须同一个字符串。
 */
export const KNOWN_CHAINS: Record<number, string> = {
  3666: 'Jouleverse',
  3888: 'Jouleverse 测试网',
}

/** 本浏览器服务的那条链。徽标据此判断「对不对」。 */
export const EXPECTED_CHAIN_ID = 3666

export type ChainBadgeKind =
  /** 正常：就在 Jouleverse 主网 */
  | 'expected'
  /** 已知但不对的网络（如测试网） */
  | 'other-known'
  /** 认不出来的链，显示数字 */
  | 'unknown'
  /** 拿不到钱包 / 拿不到 chainId */
  | 'absent'

export interface ChainBadge {
  kind: ChainBadgeKind
  /** 徽标里显示的文字 */
  label: string
  /** 解析出来的 chainId；absent 时为 null */
  chainId: number | null
  /** 该不该把它当作「点一下就能修好」的按钮 */
  action: 'none' | 'switch'
}

/**
 * 把钱包给的 chainId 解析成数字。接受 `'0xe52'`（EIP-1193 标准返回）、
 * `3666`（少数钱包直接给数值）、`'3666'`（个别实现给十进制串）。
 * 其它一律视为**拿不到**，返回 null，由调用方走 absent 分支——
 * 不要猜，猜错会把「未知网络」显示成「Jouleverse」。
 */
export function parseChainId(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isInteger(raw) && raw > 0 ? raw : null
  }
  if (typeof raw === 'string') {
    const s = raw.trim()
    if (!s) return null
    // 0x 前缀按十六进制，否则按十进制。注意 Number.parseInt('3666', 16) = 13926，
    // 十进制串误按 16 进制解析会得到一条不存在的链——这是最容易埋进去的静默错误。
    const n = /^0x[0-9a-f]+$/i.test(s) ? Number.parseInt(s.slice(2), 16) : Number.parseInt(s, 10)
    return Number.isFinite(n) && n > 0 ? n : null
  }
  return null
}

/** chainId → 徽标。纯函数：同样的输入永远给同样的输出，便于快照式断言。 */
export function describeChain(raw: unknown): ChainBadge {
  const chainId = parseChainId(raw)
  if (chainId === null) {
    return { kind: 'absent', label: '?', chainId: null, action: 'none' }
  }
  if (chainId === EXPECTED_CHAIN_ID) {
    return { kind: 'expected', label: KNOWN_CHAINS[chainId] ?? `链 ${chainId}`, chainId, action: 'none' }
  }
  const known = KNOWN_CHAINS[chainId]
  if (known) {
    return { kind: 'other-known', label: known, chainId, action: 'switch' }
  }
  // v1 在这里显示的是裸数字（`parseInt(__chainId, 16)`），保留同样信息量，
  // 但加「链」字前缀，避免用户把 137 当成余额或区块号。
  return { kind: 'unknown', label: `链 ${chainId}`, chainId, action: 'switch' }
}

/** 徽标的悬浮提示：解释「为什么这里有个数字」，比只显示数字有用。 */
export function chainBadgeTitle(badge: ChainBadge): string {
  switch (badge.kind) {
    case 'expected':
      return `当前网络：${badge.label}（chainId=${badge.chainId}）`
    case 'other-known':
    case 'unknown':
      return `钱包当前在 ${badge.label}（chainId=${badge.chainId}），点此切换到 Jouleverse（${EXPECTED_CHAIN_ID}）`
    case 'absent':
      return '未检测到钱包网络信息，点此查看 Jouleverse 网络参数'
  }
}
