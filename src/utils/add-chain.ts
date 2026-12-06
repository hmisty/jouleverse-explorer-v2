/**
 * 一键添加 / 切换主网（v1 `switchNetwork()` 对等，EIP-3085 + EIP-3326）
 *
 * v1 `app/index.html:313-360` 的逻辑分两步，且第二步失败时才提示手工参数：
 *   1. `wallet_switchEthereumChain({ chainId: 0xe52 })`
 *   2. 抛 4902（未添加该链）→ `wallet_addEthereumChain({...})`
 *
 * v1 是「切换优先、失败再添加」，本实现同样顺序。理由：用户装了网络但没切换时，
 * 直接让他「添加」会得到一个重复网络条目，反而更乱。
 *
 * ⚠️ 参数按仓库 2026-10-29 的定调使用无端口正式端点：
 *    rpc = https://rpc.jnsdao.com（旧的 :8503 已废弃，不得出现在新代码里）
 *    ws  = wss://rpc.jnsdao.com/ws（EIP-3085 无 ws 字段，仅在提示文案里给）
 *
 * 本模块只负责「组装参数 + 调钱包」，不碰 Vue / 不碰 DOM，
 * 钱包 provider 由调用方注入，便于单测用假 provider 覆盖各分支。
 *
 * ── 2026-12-06 两处对等补齐（v1 有、v2 缺）──
 *
 * ① **手机钱包的错误码是 -32603，不只是 4902**。
 *    v1 源码那一行写得很直白：`if (error.code === 4902 || error.code === -32603)
 *    { addNetwork(ethereum) } // network not added. mm mobile has different error code!`
 *    v2 原来只认 4902，于是手机内置浏览器（MetaMask/欧易 App）里点「一键添加主网」
 *    永远走到 `error` 分支，用户看到「操作失败（-32603）」，而实际是「网络还没添加」。
 *
 * ② **切换成功不代表真的切过去了**。
 *    `wallet_switchEthereumChain` 返回 resolve 却不换链的实现在移动端并不罕见，
 *    本仓库 `stores/wallet.ts:157-165` 已经为同一现象写过注释：上游 injected connector
 *    会静默吞掉 switch 失败并返回旧 chainId。若这里不核验，界面会显示「已成功切换」
 *    而用户仍在旧链上签名——这正是最难被用户发现的那类错误（不报错、症状延迟到交易失败）。
 *    因此切换后回读 `eth_chainId` 确认实际链；只有回读不出来时才信任 resolve。
 */

/** EIP-3085 `wallet_addEthereumChain` 的参数体 */
export interface AddChainParams {
  chainId: string
  chainName: string
  nativeCurrency: { name: string; symbol: string; decimals: number }
  rpcUrls: string[]
  blockExplorerUrls: string[]
}

export const JOULEVERSE_CHAIN_ID_HEX = '0xe52' // 3666
export const JOULEVERSE_CHAIN_ID_DECIMAL = 3666

/** 与 src/config/chain.ts 同源的参数（此处独立声明是为了不引入依赖，便于纯函数测试） */
export const JOULEVERSE_ADD_CHAIN_PARAMS: AddChainParams = {
  chainId: JOULEVERSE_CHAIN_ID_HEX,
  chainName: 'Jouleverse',
  nativeCurrency: { name: 'Joule', symbol: 'J', decimals: 18 },
  rpcUrls: ['https://rpc.jnsdao.com'],
  blockExplorerUrls: ['https://jscan.jnsdao.com'],
}

/** 手工添加网络时给用户抄的参数（v1 在切换失败弹层的同款文案） */
export const MANUAL_CHAIN_HINT = {
  networkName: 'Jouleverse',
  rpcUrl: 'https://rpc.jnsdao.com',
  wsUrl: 'wss://rpc.jnsdao.com/ws',
  chainId: String(JOULEVERSE_CHAIN_ID_DECIMAL),
  symbol: 'J',
  explorer: 'https://jscan.jnsdao.com',
}

/** 最小 provider 接口：只要求 request，避免依赖 window.ethereum 的具体实现 */
export interface Eip1193Provider {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>
}

export type AddChainOutcome =
  | { status: 'switched' }
  | { status: 'added' }
  | { status: 'no-provider' }
  | { status: 'rejected' }
  /** resolve 了但钱包实际不在 3666（移动端静默失败） */
  | { status: 'mismatch'; actualChainId: number }
  | { status: 'error'; code?: number; message: string }

/** EIP-1193 用户拒绝（点取消） */
const USER_REJECTED = 4001
/** 钱包不认识该链（需要先 addEthereumChain） */
const UNRECOGNIZED_CHAIN = 4902
/**
 * 通用 JSON-RPC 内部错误。**手机钱包在「链未添加」时返回这个码而不是 4902**
 * （v1 源码原注释：`mm mobile has different error code!`）。
 * 它比 4902 宽泛得多，所以不能无条件当成「未添加」——见 switchOrAddChain 里的探测分支。
 */
const INTERNAL_JSON_RPC_ERROR = -32603

function errorCode(e: unknown): number | undefined {
  if (typeof e === 'object' && e !== null && 'code' in e) {
    const code = (e as { code?: unknown }).code
    if (typeof code === 'number') return code
  }
  return undefined
}

function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message
  if (typeof e === 'object' && e !== null && 'message' in e) {
    const msg = (e as { message?: unknown }).message
    if (typeof msg === 'string') return msg
  }
  return String(e)
}

/**
 * 回读钱包当前链 ID。读不出来（方法不支持 / provider 报错 / 返回值不可解析）返回 null，
 * 调用方据此走「无法核验」的宽松分支，而不是把不确定当成失败。
 */
async function readChainId(provider: Eip1193Provider): Promise<number | null> {
  try {
    const raw = await provider.request({ method: 'eth_chainId' })
    if (typeof raw === 'string') {
      const n = Number.parseInt(raw, 16)
      return Number.isFinite(n) ? n : null
    }
    // 少数钱包直接返回数值
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw
    return null
  } catch {
    return null
  }
}

/** 尝试 EIP-3085 添加，返回结局（添加成功后同样回读核验） */
async function addThenVerify(provider: Eip1193Provider): Promise<AddChainOutcome> {
  try {
    await provider.request({
      method: 'wallet_addEthereumChain',
      params: [JOULEVERSE_ADD_CHAIN_PARAMS],
    })
  } catch (addError) {
    const addCode = errorCode(addError)
    if (addCode === USER_REJECTED) return { status: 'rejected' }
    return { status: 'error', code: addCode, message: errorMessage(addError) }
  }

  // 添加成功后钱包一般会自动切过去；仍回读一次，避免「加了但没切」也报成功。
  const actual = await readChainId(provider)
  if (actual !== null && actual !== JOULEVERSE_CHAIN_ID_DECIMAL) {
    return { status: 'mismatch', actualChainId: actual }
  }
  return { status: 'added' }
}

/**
 * 切换（失败再添加）到 Jouleverse 主网。
 *
 * 返回结构化结果而不是抛异常：这是用户主动点按钮触发的流程，
 * 各种结局（切好 / 新增 / 用户取消 / 没切过去）都是正常路径，视图据此给不同文案。
 */
export async function switchOrAddChain(provider: Eip1193Provider | null | undefined): Promise<AddChainOutcome> {
  if (!provider || typeof provider.request !== 'function') {
    return { status: 'no-provider' }
  }

  // 第一步：切换。已添加过该链时这一步就够了，不必再走 add。
  try {
    await provider.request({
      method: 'wallet_switchEthereumChain',
      params: [{ chainId: JOULEVERSE_CHAIN_ID_HEX }],
    })
  } catch (switchError) {
    const code = errorCode(switchError)

    // 用户主动取消：不继续尝试添加，否则会再弹一次窗，像在纠缠用户
    if (code === USER_REJECTED) return { status: 'rejected' }

    // 钱包不认识该链 → 走 EIP-3085 添加
    if (code === UNRECOGNIZED_CHAIN) return addThenVerify(provider)

    // -32603 比 4902 宽泛（也涵盖普通的内部错误），不能一律当成「未添加」：
    // 先看钱包现在到底在哪条链上，真在 3666 就说明这个错误是误报，直接算切成功。
    if (code === INTERNAL_JSON_RPC_ERROR) {
      const actual = await readChainId(provider)
      // 已经在 3666：这个 -32603 是误报（部分钱包切链后仍抛内部错误），算切成功。
      if (actual === JOULEVERSE_CHAIN_ID_DECIMAL) return { status: 'switched' }
      // 不在 3666 或核不出来 → 当成「未添加」，沿用 v1 的做法去 add。
      return addThenVerify(provider)
    }

    return { status: 'error', code, message: errorMessage(switchError) }
  }

  // resolve 不代表真的切了：回读确认。读不出来时信任 resolve（不能因为核验失败就报错）。
  const actual = await readChainId(provider)
  if (actual !== null && actual !== JOULEVERSE_CHAIN_ID_DECIMAL) {
    return { status: 'mismatch', actualChainId: actual }
  }
  return { status: 'switched' }
}

/** 结果 → 用户文案（保持 v1 的语气，同时明确「已添加」与「已切换」的区别） */
export function outcomeMessage(outcome: AddChainOutcome): string {
  switch (outcome.status) {
    case 'switched':
      return '已成功切换至 Jouleverse 区块链主网'
    case 'added':
      return '已成功添加 Jouleverse 区块链主网'
    case 'no-provider':
      return '未检测到钱包环境，请先安装或解锁钱包'
    case 'rejected':
      return '已取消操作'
    case 'mismatch':
      // 关键：不要把这句写成「成功」。用户此刻在错误网络上，任何写操作都会签错链。
      return `钱包仍在另一条网络（chainId=${outcome.actualChainId}），请在钱包中手动切换到 Jouleverse（3666）`
    case 'error':
      return `操作失败（${outcome.code ?? '未知错误'}）：${outcome.message}`
  }
}
