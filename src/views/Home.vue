<template>
  <div class="home">
    <div class="page-header">
      <div class="logo-row">
        <svg width="40" height="40" viewBox="0 0 512 512" xmlns="http://www.w3.org/2000/svg">
          <circle cx="256" cy="256" r="256" fill="#EB1727"/>
          <path fill="#fefefe" d="M202.4025 130.5h127.195q.2 75-.5 150-5 79.5-82.5 97.5-34.4 6.2-68-3-54.3-18.8-64.5-75.5a133 133 0 0 1-2.5-28h56q3.2 66.9 69 55.5 27-8 33.5-35.5.3-4.3 2-13 .7-49 .5-98a1260 1260 0 0 0-71-1M305.6 226l60 100 60-100"/>
        </svg>
        <h1>Jouleverse</h1>
      </div>

      <div class="status-bar">
        <div
          class="status-pill"
          :class="{ online: networkStatus === 'online', offline: networkStatus === 'offline' }"
          :title="statusPillTitle"
        >
          <span class="dot"></span>
          <span>{{ networkStatusText(networkStatus) }}</span>
        </div>
        <div class="stat-pill" v-if="latestBlock">
          <span class="pill-label">最新区块</span>
          <span class="pill-value">#{{ latestBlock.number }}</span>
        </div>
        <div class="stat-pill" v-if="networkUptime">
          <span class="pill-label">稳定运行</span>
          <span class="pill-value">{{ networkUptime }}</span>
          <!-- 自创世块起算。v1 把这段时长链到 block 0，v2 原来只显示时长、点不动 -->
          <router-link to="/block/0" class="pill-link" title="查看创世区块">since block 0</router-link>
        </div>
        <div class="stat-pill" v-if="wsConnected">
          <span class="pill-label">实时推送</span>
          <span class="pill-value ws-live">✓ 在线</span>
        </div>
      </div>
    </div>

    <div class="content">
      <!-- 搜索框 -->
      <div class="search-section">
        <div class="search-box">
          <input
            v-model="searchQuery"
            @keyup.enter="handleSearch"
            placeholder="搜索区块、交易、地址或 JNS 域名..."
            class="search-input"
          >
          <button @click="handleSearch" class="search-btn">搜索</button>
        </div>
        <div class="search-hints">
          {{ t('quickLinks') }}<router-link to="/jns" class="quick-link">{{ t('navJnsQuery') }}</router-link>
          <router-link to="/domains" class="quick-link">{{ t('navEntry') }}</router-link>
          <router-link to="/tools" class="quick-link">{{ t('navTools') }}</router-link>
        </div>

        <!-- 无法识别的搜索词：给出「该怎么写」的示例，而不是跳到「区块不存在」 -->
        <div v-if="searchHelpVisible" class="search-help" role="alert">
          <div class="search-help-head">
            <span class="search-help-title">{{ searchHelpTitle }}</span>
            <button class="search-help-close" aria-label="关闭帮助" @click="dismissSearchHelp">×</button>
          </div>
          <p class="search-help-intro">可以试试输入以下内容：</p>
          <ul class="search-help-list">
            <li v-for="item in SEARCH_HELP_EXAMPLES" :key="item.label">
              <span class="search-help-label">{{ item.label }}</span>
              <code class="search-help-example" @click="fillSearchExample(item.example)">{{ item.example }}</code>
            </li>
          </ul>
        </div>
        <!-- 一键添加/切换主网（v1 main.html:66-69 switchNetwork 对等）
             只在检测不到该链时才有意义，所以按钮常驻、点了自己判断切换还是添加 -->
        <div class="network-add">
          <button class="add-network-btn" @click="handleAddNetwork" :disabled="addNetworkBusy">
            <span class="add-network-icon">⛓</span>
            {{ addNetworkBusy ? '处理中…' : '一键添加 Jouleverse 主网' }}
          </button>
          <span v-if="addNetworkMessage" class="add-network-msg" :class="addNetworkOk ? 'ok' : 'warn'">
            {{ addNetworkMessage }}
          </span>
        </div>
      </div>

      <!-- Timelock 能量信息 -->
      <div class="panel">
        <div class="panel-header">
          <h2>Timelock 能量信息</h2>
        </div>
        <JvLoading v-if="timelockLoading" label="加载能量数据中..." />
        <div v-else class="timelock-grid">
          <div class="timelock-card" v-if="timelockCore">
            <div class="card-title">核心时间锁</div>
            <div class="card-stats">
              <div class="stat-cell" v-for="(val, label) in timelockCoreStats" :key="label">
                <span class="stat-label">{{ label }}</span>
                <span class="stat-value" :class="{ highlight: label === '可用余额' }">{{ val }}</span>
              </div>
            </div>
          </div>
          <div class="timelock-card" v-if="timelockEco">
            <div class="card-title">生态时间锁</div>
            <div class="card-stats">
              <div class="stat-cell" v-for="(val, label) in timelockEcoStats" :key="label">
                <span class="stat-label">{{ label }}</span>
                <span class="stat-value" :class="{ highlight: label === '可用余额' }">{{ val }}</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 最新区块列表 -->
      <div class="panel">
        <div class="panel-header">
          <h2>最新区块</h2>
          <button @click="$router.push('/blocks')" class="link-btn">查看全部 →</button>
        </div>
        <JvLoading v-if="loading" label="加载区块数据中..." />
        <div v-else-if="blocks.length > 0" class="blocks-list">
          <div
            v-for="block in blocks"
            :key="block.hash"
            class="block-card"
            :class="{ 'block-card--new': block.isNew }"
            @click="$router.push(`/block/${block.number}`)"
          >
            <div class="block-card-head">
              <div class="block-num-row">
                <span class="muted">区块</span>
                <span class="block-num">#{{ block.number }}</span>
              </div>
              <div class="block-age-row">
                <span v-if="block.isNew" class="new-badge">新</span>
                <span class="muted">{{ formatAge(block.timestamp) }}</span>
              </div>
            </div>
            <div class="block-card-body">
              <!-- 哈希长度不可压缩，独占一行；三个短数值放在下一行等宽分栏 -->
              <div class="meta-row meta-row--hash">
                <span class="muted">哈希</span>
                <JvHashText :value="block.hash" type="block" :truncate="8" :linkable="false" :copyable="false" />
              </div>
              <div class="block-card-stats">
                <div class="meta-row">
                  <span class="muted">交易数</span>
                  <span>{{ block.transactions.length }}</span>
                </div>
                <div class="meta-row">
                  <span class="muted">Gas</span>
                  <span>{{ formatNumber(block.gasUsed) }}</span>
                </div>
                <div class="meta-row">
                  <span class="muted">大小</span>
                  <span>{{ block.size }} bytes</span>
                </div>
              </div>
            </div>
          </div>
        </div>
        <JvPageState v-else type="empty" title="暂无区块数据" />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import { formatUnits } from 'viem'
import type { Block as ViemBlock } from 'viem'
import { watchBlocks } from 'viem/actions'
import { formatAge, formatNumber } from '../utils/format'
import { timelockABI, TIMELOCK_CORE_ADDRESS, TIMELOCK_ECO_ADDRESS } from '../contracts/timelock'
import type { TimelockData } from '../contracts/timelock'
import { publicClient, wsPublicClient } from '../config/client'
import {
  resolveSearchInput,
  SEARCH_HELP_EXAMPLES,
  type SearchUnknownReason,
} from '../utils/search-resolve'
import { JvLoading, JvPageState, JvHashText } from '../design-system'
import { switchOrAddChain, outcomeMessage, type Eip1193Provider } from '../utils/add-chain'
import {
  describeNetworkStatus,
  networkStatusText,
  V1_STALE_THRESHOLD_SECONDS,
  POLLING_STALE_THRESHOLD_SECONDS,
  staleBlocks,
  type NetworkStatus,
} from '../utils/network-status'
import { t } from '../i18n'

const router = useRouter()

interface Block {
  number: number
  hash: string
  timestamp: number
  transactions: string[]
  gasUsed: bigint
  /** 区块字节大小（v1 最新区块表有 Size 列）。viem 给的是 bigint */
  size: bigint
  isNew?: boolean
}

const networkStatus = ref<NetworkStatus>('unknown')
const blocks = ref<Block[]>([])
const latestBlock = ref<Block | null>(null)
const loading = ref(false)
const searchQuery = ref('')

// 一键添加主网的状态（v1 用 alert 弹窗，v2 用行内提示，不打断阅读）
const addNetworkBusy = ref(false)
const addNetworkMessage = ref('')
const addNetworkOk = ref(false)

const handleAddNetwork = async () => {
  if (addNetworkBusy.value) return
  addNetworkBusy.value = true
  addNetworkMessage.value = ''
  try {
    // window.ethereum 未注入时不报错，交给 switchOrAddChain 返回 no-provider
    const provider = (globalThis as { ethereum?: Eip1193Provider }).ethereum
    const outcome = await switchOrAddChain(provider)
    addNetworkOk.value = outcome.status === 'switched' || outcome.status === 'added'
    addNetworkMessage.value = outcomeMessage(outcome)
  } finally {
    addNetworkBusy.value = false
  }
}
const networkUptime = ref('')
const wsConnected = ref(false)

/**
 * 状态 pill 的判据说明。挂在 title 上而不是常驻文字：
 * 「3 秒前出块」这类信息只在用户怀疑网络时才需要，平时占位置反而噪音。
 */
const statusPillTitle = computed(() => {
  const threshold = wsConnected.value ? V1_STALE_THRESHOLD_SECONDS : POLLING_STALE_THRESHOLD_SECONDS
  const blocks = staleBlocks(threshold)
  const mode = wsConnected.value ? '实时推送' : '轮询'
  if (networkStatus.value === 'offline') {
    return `超过 ${threshold} 秒（约 ${blocks} 个块）没有新块，按${mode}判据视为离线`
  }
  if (networkStatus.value === 'unknown') {
    return '尚未取到最新区块时间戳'
  }
  return `${mode}判据：${threshold} 秒（约 ${blocks} 个块）内有新块即在线`
})

let unwatchBlocks: (() => void) | null = null

const timelockCore = ref<TimelockData | null>(null)
const timelockEco = ref<TimelockData | null>(null)
const timelockLoading = ref(false)


const formatUptime = (genesis: number): string => {
  const diff = Math.floor(Date.now() / 1000) - genesis
  const days = Math.floor(diff / 86400)
  const hours = Math.floor((diff % 86400) / 3600)
  const years = Math.floor(days / 365)
  const remDays = days % 365
  if (years > 0) return `${years}年${remDays}天${hours}小时`
  if (days > 0) return `${days}天${hours}小时`
  return `${hours}小时${Math.floor((diff % 3600) / 60)}分钟`
}


const formatEnergy = (num: bigint): string => {
  const v = Number(formatUnits(num, 18))
  if (v >= 1e8) return `${(v / 1e8).toFixed(2).replace(/\.00$/, '')}亿 J`
  if (v >= 1e4) return `${(v / 1e4).toFixed(2).replace(/\.00$/, '')}万 J`
  return `${v.toFixed(2).replace(/\.00$/, '')} J`
}

const timelockCoreStats = computed(() => timelockCore.value ? ({
  '月度预算': formatEnergy(timelockCore.value.monthlyBudget),
  '已使用': formatEnergy(timelockCore.value.used),
  '已释放': formatEnergy(timelockCore.value.released),
  '可用余额': formatEnergy(timelockCore.value.available),
}) : {})

const timelockEcoStats = computed(() => timelockEco.value ? ({
  '月度预算': formatEnergy(timelockEco.value.monthlyBudget),
  '已使用': formatEnergy(timelockEco.value.used),
  '已释放': formatEnergy(timelockEco.value.released),
  '可用余额': formatEnergy(timelockEco.value.available),
}) : {})

const fetchTimelockData = async (address: string) => {
  try {
    // multicall 聚合：5 次 RPC → 1 次（multicall3 2026-08-11 自部署）
    const [monthlyBudget, monthlyBlocks, used, released, available] = await publicClient.multicall({
      contracts: [
        { address: address as `0x${string}`, abi: timelockABI, functionName: 'MONTHLY_BUDGET' },
        { address: address as `0x${string}`, abi: timelockABI, functionName: 'MONTHLY_BLOCKS' },
        { address: address as `0x${string}`, abi: timelockABI, functionName: 'used' },
        { address: address as `0x${string}`, abi: timelockABI, functionName: 'released' },
        { address: address as `0x${string}`, abi: timelockABI, functionName: 'available' },
      ],
      allowFailure: false,
    })
    return { monthlyBudget, monthlyBlocks, used, released, available } as TimelockData
  } catch { return null }
}

const fetchAllTimelockData = async () => {
  timelockLoading.value = true
  try {
    const [core, eco] = await Promise.all([
      fetchTimelockData(TIMELOCK_CORE_ADDRESS),
      fetchTimelockData(TIMELOCK_ECO_ADDRESS),
    ])
    timelockCore.value = core
    timelockEco.value = eco
  } finally { timelockLoading.value = false }
}

const GENESIS_TIMESTAMP = 1664451960

const fetchLatestBlocks = async () => {
  loading.value = true
  try {
    const latest = await publicClient.getBlockNumber()
    networkUptime.value = formatUptime(GENESIS_TIMESTAMP)
    const blockNumbers = Array.from({ length: 10 }, (_, i) => latest - BigInt(i))
    const fetched = await Promise.all(blockNumbers.map(n => publicClient.getBlock({ blockNumber: n })))
    if (fetched[0]) {
      latestBlock.value = {
        number: Number(latest),
        hash: fetched[0].hash || '',
        timestamp: Number(fetched[0].timestamp),
        transactions: fetched[0].transactions as string[],
        gasUsed: fetched[0].gasUsed,
        size: fetched[0].size,
      }
      // 判据见 utils/network-status.ts：有 WS 推送时用 v1 的 60s，
      // 没有推送时放宽到 2 个出块周期（30s）。原来这里写死 300s，
      // 相当于 20 个块不出才变红——指示灯基本没有信息量。
      networkStatus.value = describeNetworkStatus({
        latestBlockTimestamp: Number(fetched[0].timestamp),
        now: Math.floor(Date.now() / 1000),
        hasLivePush: wsConnected.value,
      })
    }
    blocks.value = fetched.filter(Boolean).map(b => ({
      number: Number(b!.number),
      hash: b!.hash || '',
      timestamp: Number(b!.timestamp),
      transactions: b!.transactions as string[],
      gasUsed: b!.gasUsed,
      size: b!.size,
    }))
  } catch { networkStatus.value = 'offline' }
  finally { loading.value = false }
}

// viem watchBlocks：WS transport 下自动使用 eth_subscribe('newHeads') 推送
// - 断线自动重连（viem transport 层内置，指数退避）
// - emitOnBegin：连接建立后立即推送一次当前最新块（作为初始帧，不标"新"）
// - 用块号递增判断真实新区块，避免 viem prevBlock 在首帧为 undefined 导致漏标
let lastBlockNumber = 0n
const setupBlockWatch = () => {
  unwatchBlocks = watchBlocks(wsPublicClient, {
    emitOnBegin: true,
    onBlock: (block) => {
      const isNew = lastBlockNumber !== 0n && block.number > lastBlockNumber
      lastBlockNumber = block.number
      handleNewBlock(block, isNew)
    },
    onError: (err) => {
      wsConnected.value = false
      console.error('[Home] 区块推送订阅错误:', err)
    },
  })
}

const handleNewBlock = (b: ViemBlock, markNew: boolean) => {
  const newBlock: Block = {
    number: Number(b.number),
    hash: b.hash || '',
    timestamp: Number(b.timestamp),
    transactions: (b.transactions as string[]) || [],
    gasUsed: b.gasUsed,
    size: b.size,
    isNew: markNew,
  }
  latestBlock.value = newBlock
  networkStatus.value = 'online'
  wsConnected.value = true
  // 按 hash 去重后插入头部，避免与初始 HTTP 加载重复
  blocks.value = [newBlock, ...blocks.value.filter(x => x.hash !== newBlock.hash)].slice(0, 10)
  if (markNew) {
    setTimeout(() => {
      const blk = blocks.value.find(x => x.hash === newBlock.hash)
      if (blk) blk.isNew = false
    }, 3000)
  }
}

// 搜索框：解析逻辑抽在 utils/search-resolve.ts（纯函数 + 30 条用例），
// 这里只负责「解析结果 → 路由」和无法识别时的帮助提示。
// 改动前的问题：40 位 hex 地址会先命中 /^\d+$/ 被当区块号；无法识别时静默
// push(`/block/<乱码>`)，用户看到「区块不存在」却不知道自己错在哪。
const searchHelpVisible = ref(false)
const searchHelpReason = ref<SearchUnknownReason | null>(null)

const searchHelpTitle = computed(() => {
  if (searchHelpReason.value === 'empty') return '请输入要搜索的内容'
  if (searchHelpReason.value === 'invalid-jva') return '这个 JVA / B32 地址校验不通过'
  return `不知道如何处理搜索词「${searchQuery.value.trim()}」`
})

const dismissSearchHelp = () => { searchHelpVisible.value = false }

const fillSearchExample = (example: string) => {
  searchQuery.value = example
  dismissSearchHelp()
}

const handleSearch = () => {
  const r = resolveSearchInput(searchQuery.value)

  if (r.kind === 'unknown') {
    // 空输入本来就不该弹帮助（用户只是不小心按了回车）
    searchHelpVisible.value = r.reason !== 'empty'
    searchHelpReason.value = r.reason ?? null
    return
  }

  searchHelpVisible.value = false

  if (r.kind === 'jns') { router.push(`/jns?domain=${encodeURIComponent(r.value)}`); return }
  if (r.kind === 'tx') { router.push(`/tx/${r.value}`); return }
  if (r.kind === 'address') { router.push(`/address/${r.value}`); return }
  router.push(`/block/${r.value}`)
}

onMounted(() => { fetchLatestBlocks(); fetchAllTimelockData(); setupBlockWatch() })
onUnmounted(() => { unwatchBlocks?.() })
</script>

<style scoped>
.home {
  max-width: 1200px;
  margin: 0 auto;
  padding: 20px;
}

/* ── Header ── */
.page-header {
  padding: 28px 0;
  border-bottom: 1px solid var(--jv-border);
  margin-bottom: 28px;
}

.logo-row {
  display: flex;
  align-items: center;
  gap: 14px;
  margin-bottom: 18px;
}

.logo-row h1 {
  margin: 0;
  font-size: 1.8rem;
  font-weight: 700;
  color: var(--jv-text-primary);
}

.status-bar {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
}

.status-pill, .stat-pill {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 6px 14px;
  background: var(--jv-bg-subtle);
  border-radius: var(--jv-radius-full);
  font-size: 0.85rem;
}

.status-pill .dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--jv-text-muted);
  flex-shrink: 0;
}

.status-pill { color: var(--jv-text-muted); }

.status-pill.online { background: var(--jv-success-bg); color: var(--jv-success); }
.status-pill.online .dot { background: var(--jv-success); box-shadow: 0 0 0 3px color-mix(in srgb, var(--jv-success) 25%, transparent); }
.status-pill.offline { background: var(--jv-error-bg); color: var(--jv-error); }
.status-pill.offline .dot { background: var(--jv-error); }

.pill-label { color: var(--jv-text-muted); }
.pill-value { color: var(--jv-text-primary); font-weight: 600; }
.ws-live { color: var(--jv-success); }

/* 稳定运行 pill 里的「since block 0」链接：跟随 pill 字号，不撑高 */
.pill-link {
  color: var(--jv-link);
  text-decoration: none;
  font-size: 0.78rem;
  border-bottom: 1px dashed currentColor;
}
.pill-link:hover { color: var(--jv-link-hover); border-bottom-style: solid; }

/* ── Content ── */
.content { display: flex; flex-direction: column; gap: 24px; }

/* ── Search ── */
.search-section { }

.search-box {
  display: flex;
  gap: 10px;
  max-width: 640px;
}

.search-input {
  flex: 1;
  padding: 12px 16px;
  border: 1px solid var(--jv-border);
  border-radius: var(--jv-radius-lg);
  font-size: 0.95rem;
  background: var(--jv-bg-surface);
  color: var(--jv-text-primary);
  outline: none;
  transition: border-color var(--jv-duration-fast) var(--jv-ease);
}

.search-input::placeholder { color: var(--jv-text-muted); }
.search-input:focus {
  border-color: var(--jv-border-focus);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--jv-brand) 12%, transparent);
}

.search-btn {
  padding: 12px 22px;
  background: var(--jv-brand);
  color: #fff;
  border: none;
  border-radius: var(--jv-radius-lg);
  font-size: 0.95rem;
  font-weight: 600;
  cursor: pointer;
  transition: background var(--jv-duration-fast) var(--jv-ease), transform var(--jv-duration-fast);
  white-space: nowrap;
}

.search-btn:hover { background: var(--jv-brand-hover); transform: translateY(-1px); }
.search-btn:active { background: var(--jv-brand-pressed); transform: translateY(0); }

.search-hints {
  margin-top: 10px;
  font-size: 0.82rem;
  color: var(--jv-text-muted);
}

.quick-link {
  color: var(--jv-link);
  text-decoration: none;
  margin-left: 6px;
}
.quick-link:hover { text-decoration: underline; color: var(--jv-link-hover); }

/* 一键添加主网：与「快速链接」同一视觉层级，不抢搜索框的位置 */
.network-add {
  margin-top: 12px;
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.add-network-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 1px solid var(--jv-border);
  background: var(--jv-bg-surface);
  color: var(--jv-text-secondary);
  font-size: 0.82rem;
  padding: 5px 12px;
  border-radius: var(--jv-radius-md);
  cursor: pointer;
  transition: border-color var(--jv-duration-fast) var(--jv-ease),
              color var(--jv-duration-fast) var(--jv-ease);
}
.add-network-btn:hover:not(:disabled) {
  border-color: var(--jv-brand);
  color: var(--jv-brand);
}
.add-network-btn:disabled { cursor: default; opacity: 0.65; }
.add-network-btn:focus-visible {
  outline: 2px solid var(--jv-brand);
  outline-offset: 2px;
}

.add-network-icon { font-size: 0.9em; }

.add-network-msg { font-size: 0.8rem; }
.add-network-msg.ok { color: var(--jv-success); }
.add-network-msg.warn { color: var(--jv-warning, var(--jv-text-muted)); }

/* 搜索帮助面板：只在解析失败时出现，用侧边竖线而非红框，
   因为「没搜到」多数不是错误，只是格式不认识 */
.search-help {
  max-width: 640px;
  margin-top: 14px;
  padding: 14px 16px;
  border-left: 3px solid var(--jv-link);
  border-radius: var(--jv-radius-sm, 6px);
  background: var(--jv-bg-subtle);
}

.search-help-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.search-help-title {
  font-weight: 600;
  font-size: 0.9rem;
  color: var(--jv-text-primary);
  word-break: break-all;
}

.search-help-close {
  flex: none;
  border: none;
  background: none;
  cursor: pointer;
  font-size: 1.1rem;
  line-height: 1;
  padding: 0 4px;
  color: var(--jv-text-muted);
}
.search-help-close:hover { color: var(--jv-text-primary); }

.search-help-intro {
  margin: 8px 0 6px;
  font-size: 0.84rem;
  color: var(--jv-text-muted);
}

.search-help-list {
  margin: 0;
  padding-left: 18px;
  font-size: 0.84rem;
  color: var(--jv-text-primary);
}
.search-help-list li { margin: 5px 0; }

.search-help-label {
  display: inline-block;
  min-width: 96px;
  color: var(--jv-text-muted);
}

.search-help-example {
  cursor: pointer;
  font-family: var(--jv-font-mono, ui-monospace, monospace);
  font-size: 0.8rem;
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--jv-bg-surface);
  word-break: break-all;
}
.search-help-example:hover { color: var(--jv-link); text-decoration: underline; }

/* ── Panel ── */
.panel {
  background: var(--jv-bg-surface);
  border: 1px solid var(--jv-border);
  border-radius: var(--jv-radius-lg);
  padding: 20px;
}

.panel-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 18px;
}

.panel-header h2 {
  margin: 0;
  font-size: 1.1rem;
  font-weight: 600;
  color: var(--jv-text-primary);
}

.link-btn {
  background: none;
  border: none;
  color: var(--jv-link);
  font-size: 0.875rem;
  font-weight: 500;
  cursor: pointer;
  padding: 6px 10px;
  border-radius: var(--jv-radius-md);
  transition: background var(--jv-duration-fast) var(--jv-ease);
}
.link-btn:hover { background: var(--jv-brand-subtle); }

/* ── Timelock ── */
.timelock-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
  gap: 14px;
}

.timelock-card {
  background: var(--jv-bg-subtle);
  border: 1px solid var(--jv-border);
  border-radius: var(--jv-radius-md);
  padding: 16px;
}

.card-title {
  font-size: 0.95rem;
  font-weight: 600;
  color: var(--jv-text-primary);
  margin-bottom: 14px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--jv-border);
}

.card-stats {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

.stat-cell {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px;
  background: var(--jv-bg-surface);
  border-radius: var(--jv-radius-md);
  border: 1px solid var(--jv-border);
}

.stat-label { color: var(--jv-text-muted); font-size: 0.78rem; }
.stat-value { color: var(--jv-text-primary); font-size: 0.95rem; font-weight: 600; }
.stat-value.highlight { color: var(--jv-brand); }

/* ── Blocks list ── */
.blocks-list { display: flex; flex-direction: column; gap: 10px; }

.block-card {
  padding: 14px 16px;
  background: var(--jv-bg-subtle);
  border: 1px solid var(--jv-border);
  border-radius: var(--jv-radius-md);
  cursor: pointer;
  transition: background var(--jv-duration-fast) var(--jv-ease),
              border-color var(--jv-duration-fast) var(--jv-ease),
              transform var(--jv-duration-fast) var(--jv-ease);
}

.block-card:hover {
  background: var(--jv-brand-subtle);
  border-color: var(--jv-brand);
  transform: translateY(-2px);
}

.block-card--new {
  background: var(--jv-success-bg) !important;
  border-color: var(--jv-success) !important;
  animation: slideIn var(--jv-duration-normal) var(--jv-ease) both;
}

@keyframes slideIn {
  from { transform: translateY(-8px); opacity: 0; }
  to   { transform: translateY(0);    opacity: 1; }
}

.block-card-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 10px;
}

.block-num-row { display: flex; align-items: center; gap: 6px; }
.block-num { font-size: 1.1rem; font-weight: 700; color: var(--jv-text-primary); }
.block-age-row { display: flex; align-items: center; gap: 6px; }
.muted { color: var(--jv-text-muted); font-size: 0.85rem; }

.block-card-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

/* 哈希行：标签与值紧邻（不 space-between 拉到两端，否则标签与值视觉上失联） */
.meta-row--hash { justify-content: flex-start; gap: 12px; }
.meta-row--hash > :last-child { overflow: hidden; text-overflow: ellipsis; }

/* 三个短数值：紧凑横排、按内容宽度，宽度不够时整体折行。
   不用 auto-fit 1fr —— 那会把 3 个短值均分到整行，标签与自己的值隔着半个屏幕。 */
.block-card-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 28px;
}
.block-card-stats .meta-row { gap: 6px; }

.meta-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 0.85rem;
  color: var(--jv-text-secondary);
}

.new-badge {
  display: inline-block;
  padding: 2px 7px;
  background: var(--jv-success);
  color: #fff;
  font-size: 0.72rem;
  font-weight: 700;
  border-radius: var(--jv-radius-sm);
  animation: pulse 1.8s infinite;
}

@keyframes pulse {
  0%, 100% { opacity: 1; }
  50%       { opacity: 0.65; }
}

@media (max-width: 768px) {
  .page-header { padding: 18px 0; }
  .logo-row h1 { font-size: 1.4rem; }
  .status-bar { gap: 8px; }
  .search-box { max-width: 100%; }
  .timelock-grid { grid-template-columns: 1fr; }
  .block-card-body { grid-template-columns: 1fr; }
}
</style>
