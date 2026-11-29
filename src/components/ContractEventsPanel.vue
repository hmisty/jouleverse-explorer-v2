<template>
  <section class="ev-panel">
    <header class="ev-head">
      <h3>🔔 事件查询</h3>
      <p class="ev-hint">
        按块号区间一次性拉取（<b>不扫全链</b>，单次上限 {{ MAX_BLOCK_SPAN }} 块）。
        当前合约共 {{ eventNames.length }} 类事件。
      </p>
    </header>

    <div class="ev-controls">
      <label class="ev-field">
        <span>范围</span>
        <select v-model="criteria" class="ev-input" aria-label="查询范围口径">
          <option value="last-n">最近 N 块</option>
          <option value="from-block">从块号开始</option>
        </select>
      </label>
      <label class="ev-field">
        <span>{{ criteria === 'last-n' ? '块数' : '起始块号' }}</span>
        <input
          v-model="rangeInput"
          class="ev-input"
          :placeholder="criteria === 'last-n' ? String(DEFAULT_RECENT_BLOCKS) : '例如 8664400'"
          aria-label="块数或起始块号"
        />
      </label>
      <button class="ev-btn primary" :disabled="querying" @click="query">
        {{ querying ? '查询中…' : '拉取事件' }}
      </button>
      <button
        class="ev-btn"
        :class="{ active: subscribing }"
        :disabled="!canSubscribe"
        @click="toggleSubscribe"
      >{{ subscribing ? '停止实时' : '实时订阅' }}</button>
    </div>

    <p v-if="error" class="ev-error" role="alert">{{ error }}</p>
    <p v-if="note" class="ev-note">{{ note }}</p>

    <div v-if="events.length" class="ev-summary">
      <span class="ev-total">共 {{ events.length }} 条</span>
      <span v-for="s in summary" :key="s.eventName" class="ev-chip">
        {{ s.eventName }} <b>{{ s.count }}</b>
      </span>
    </div>

    <div v-if="events.length === 0 && queried && !error" class="ev-empty">
      该区间内没有事件。Jouleverse 出块间隔约 15 秒，{{ DEFAULT_RECENT_BLOCKS }} 块约 12 分钟，可适当放大范围。
    </div>

    <ol v-if="events.length" class="ev-list">
      <li v-for="(e, i) in events" :key="`${e.transactionHash}-${i}`" class="ev-item">
        <div class="ev-item-head">
          <b class="ev-name">{{ e.eventName }}</b>
          <span class="ev-block">#{{ e.blockNumber.toString() }}</span>
          <a v-if="e.transactionHash" class="ev-tx" :href="`/#/tx/${e.transactionHash}`" target="_blank" rel="noopener">
            {{ shortHash(e.transactionHash) }} ↗
          </a>
        </div>
        <dl v-if="e.args.length" class="ev-args">
          <div v-for="a in e.args" :key="a.name" class="ev-arg">
            <dt>{{ a.name }}</dt>
            <dd :title="a.value">{{ a.value }}</dd>
          </div>
        </dl>
        <details v-else class="ev-raw">
          <summary>原始数据（事件不在该合约 ABI 内或数据残缺）</summary>
          <pre>topic0: {{ e.topic0 }}
data: {{ e.data }}</pre>
        </details>
      </li>
    </ol>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { watchContractEvent } from 'viem/actions'
import type { Abi, Log } from 'viem'
import { publicClient, wsPublicClient } from '../config/client'
import {
  DEFAULT_RECENT_BLOCKS,
  MAX_BLOCK_SPAN,
  decodeLog,
  resolveBlockRange,
  sortLogsNewestFirst,
  summarizeEvents,
  type DecodedEvent,
  type EventRangeCriteria,
} from '../utils/contract-events'
import type { ToolboxContract } from '../contracts/toolbox'

const props = defineProps<{ contract: ToolboxContract }>()

/** 展示上限：一次拉 5000 块可能命中上千条日志，全渲染会卡死（v1 是裸 pre，滚到天荒地老） */
const DISPLAY_LIMIT = 200

const criteria = ref<EventRangeCriteria>('last-n')
const rangeInput = ref(String(DEFAULT_RECENT_BLOCKS))
const events = ref<DecodedEvent[]>([])
const querying = ref(false)
const queried = ref(false)
const error = ref('')
const note = ref('')
const subscribing = ref(false)

let unwatch: (() => void) | null = null

const eventNames = computed(() =>
  (props.contract.abi as Abi).filter(x => x.type === 'event').map(x => ('name' in x ? x.name : '')),
)

/** 订阅需要合约 ABI 里至少有一个事件，且当前组件已拿到 RPC —— 无事件的合约不显示按钮 */
const canSubscribe = computed(() => eventNames.value.length > 0)

const summary = computed(() => summarizeEvents(events.value))

function shortHash(h: string): string {
  return h.length > 12 ? `${h.slice(0, 10)}…${h.slice(-4)}` : h
}

async function query() {
  if (querying.value) return
  error.value = ''
  note.value = ''
  queried.value = false
  events.value = []

  querying.value = true
  try {
    let latest: bigint
    try {
      latest = await publicClient.getBlockNumber({ cacheTime: 0 })
    } catch {
      error.value = '读取最新块高失败，请稍后重试'
      return
    }

    const resolved = resolveBlockRange(criteria.value, rangeInput.value, latest)
    if (!resolved.ok) {
      error.value = resolved.error
      return
    }
    note.value = resolved.note

    const logs = await publicClient.getLogs({
      address: props.contract.address,
      fromBlock: resolved.range.fromBlock,
      toBlock: resolved.range.toBlock,
    })

    const decoded = sortLogsNewestFirst(logs.map((log: Log) => decodeLog(log, props.contract.abi as Abi)))
    queried.value = true
    if (decoded.length > DISPLAY_LIMIT) {
      events.value = decoded.slice(0, DISPLAY_LIMIT)
      note.value = `${note.value} · 命中 ${decoded.length} 条，仅展示最新 ${DISPLAY_LIMIT} 条`
    } else {
      events.value = decoded
    }
  } catch (e: unknown) {
    error.value = `拉取失败：${(e as { shortMessage?: string; message?: string }).shortMessage
      ?? (e as { message?: string }).message ?? '未知错误'}`
  } finally {
    querying.value = false
  }
}

function toggleSubscribe() {
  if (subscribing.value) {
    unwatch?.()
    unwatch = null
    subscribing.value = false
    note.value = '实时订阅已停止'
    return
  }
  error.value = ''
  try {
    unwatch = watchContractEvent(wsPublicClient, {
      address: props.contract.address,
      abi: props.contract.abi as Abi,
      onLogs: (logs) => {
        // 新事件插到最前面；同一条日志可能因重组重复推送，按 txHash+logIndex 去重
        const fresh = logs.map(log => decodeLog(log as Log, props.contract.abi as Abi))
        const seen = new Set(events.value.map(e => `${e.transactionHash}-${e.blockNumber}`))
        const added = fresh.filter(e => !seen.has(`${e.transactionHash}-${e.blockNumber}`))
        if (added.length) {
          events.value = sortLogsNewestFirst([...added, ...events.value]).slice(0, DISPLAY_LIMIT)
          queried.value = true
        }
      },
      onError: (err) => {
        error.value = `订阅中断：${(err as Error).message ?? '未知错误'}`
        subscribing.value = false
        unwatch = null
      },
    })
    subscribing.value = true
    note.value = '已建立 WebSocket 订阅，等待新事件…'
  } catch (e: unknown) {
    error.value = `订阅失败：${(e as Error).message ?? '未知错误'}`
  }
}

onBeforeUnmount(() => {
  unwatch?.()
  unwatch = null
})
</script>

<style scoped>
.ev-panel { margin-top: 28px; padding: 20px; border: 1px solid var(--jv-border); border-radius: var(--jv-radius-lg); background: var(--jv-bg-surface); }
.ev-head h3 { margin: 0 0 6px; }
.ev-hint { margin: 0 0 16px; color: var(--jv-text-secondary); font-size: 13px; line-height: 1.6; }
.ev-controls { display: flex; flex-wrap: wrap; gap: 12px; align-items: flex-end; }
.ev-field { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--jv-text-secondary); }
.ev-input { padding: 6px 10px; border: 1px solid var(--jv-border); border-radius: var(--jv-radius-sm); background: var(--jv-bg-subtle); color: var(--jv-text-primary); min-width: 140px; }
.ev-btn { padding: 7px 14px; border: 1px solid var(--jv-border); border-radius: var(--jv-radius-sm); background: var(--jv-bg-subtle); color: var(--jv-text-primary); cursor: pointer; }
.ev-btn.primary { background: var(--jv-accent); border-color: var(--jv-accent); color: #fff; }
.ev-btn.active { border-color: var(--jv-accent); color: var(--jv-accent); }
.ev-btn:disabled { opacity: .6; cursor: not-allowed; }
.ev-error { margin: 14px 0 0; color: var(--jv-danger, #d03050); font-size: 13px; }
.ev-note { margin: 12px 0 0; color: var(--jv-text-secondary); font-size: 13px; }
.ev-summary { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 16px 0 0; }
.ev-total { font-size: 13px; color: var(--jv-text-secondary); }
.ev-chip { padding: 2px 8px; border-radius: 999px; background: var(--jv-bg-subtle); font-size: 12px; }
.ev-empty { margin: 16px 0 0; color: var(--jv-text-secondary); font-size: 13px; }
.ev-list { list-style: none; padding: 0; margin: 16px 0 0; display: flex; flex-direction: column; gap: 10px; }
.ev-item { padding: 12px; border: 1px solid var(--jv-border); border-radius: var(--jv-radius-sm); background: var(--jv-bg-subtle); }
.ev-item-head { display: flex; flex-wrap: wrap; gap: 10px; align-items: baseline; }
.ev-name { color: var(--jv-accent); }
.ev-block { font-size: 12px; color: var(--jv-text-secondary); }
.ev-tx { font-size: 12px; color: var(--jv-link); }
.ev-args { margin: 8px 0 0; display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr)); gap: 6px 16px; }
.ev-arg { display: flex; gap: 8px; min-width: 0; font-size: 12px; }
.ev-arg dt { color: var(--jv-text-secondary); flex: 0 0 auto; }
.ev-arg dd { margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--jv-font-mono, monospace); }
.ev-raw summary { margin-top: 8px; font-size: 12px; color: var(--jv-text-secondary); cursor: pointer; }
.ev-raw pre { margin: 8px 0 0; padding: 10px; overflow-x: auto; background: var(--jv-bg-surface); border-radius: var(--jv-radius-sm); font-size: 11px; }
</style>
