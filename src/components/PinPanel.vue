<template>
  <div v-if="hasPins" class="pin-panel">
    <div class="pin-head">
      <h3>📌 重点关注</h3>
      <button class="pin-refresh" :disabled="loading" @click="load">
        {{ loading ? '读取中…' : '↻ 刷新' }}
      </button>
      <span v-if="updatedAt" class="pin-updated">更新于 {{ updatedAt }}</span>
    </div>

    <div class="pin-grid">
      <div v-for="item in items" :key="item.label" class="pin-item">
        <div class="pin-label">
          {{ item.label }}
          <span v-if="item.annotation" class="pin-ann" :title="item.annotation">{{ item.annotation }}</span>
        </div>
        <div v-if="item.error" class="pin-value pin-error">{{ item.error }}</div>
        <div v-else-if="item.cond" class="pin-value pin-cond" :class="item.condOk ? 'ok' : 'no'">
          {{ item.condOk ? item.condThen : item.condElse }}
        </div>
        <div v-else class="pin-value">{{ item.display }}</div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { getPublicClient } from '@wagmi/core'
import { config } from '../stores/wallet'
import { evaluatePinExpr, type PinEnv } from '../utils/pinExpr'
import { coerceArg, fmtValue, needsEnvFlush, toEnvValue, topoSort } from '../utils/pin-panel'
import type { PinConfig, ToolboxContract } from '../contracts/toolbox'

const props = defineProps<{ contract: ToolboxContract }>()

const publicClient = getPublicClient(config)

interface PinItem {
  label: string
  annotation?: string
  display?: string
  error?: string
  cond?: boolean
  condOk?: boolean
  condThen?: string
  condElse?: string
}

const hasPins = computed(() => (props.contract.pins?.length ?? 0) > 0)

const items = ref<PinItem[]>([])
const loading = ref(false)
const updatedAt = ref('')

// ---------- 加载 ----------

async function load() {
  if (loading.value) return
  const pins = props.contract.pins
  if (!pins || pins.length === 0) return

  loading.value = true
  try {
    const ordered = topoSort(pins, (label) => console.warn(`[PinPanel] 检测到循环依赖: ${label}`))
    const env: PinEnv = {}
    const abi = props.contract.abi
    const address = props.contract.address
    const results: PinItem[] = []

    // 波次聚合：无相互依赖的 fn pin 合并为一次 multicall
    let wave: { p: PinConfig; item: PinItem }[] = []

    const flushWave = async () => {
      if (wave.length === 0) return
      const calls = wave.map(({ p }) => {
        const fnDef = (abi as unknown as { name: string; inputs: { type: string }[] }[]).find(
          (x) => x.name === p.fn
        )
        if (!fnDef) throw new Error(`ABI 中无函数 ${p.fn}`)
        const args = (p.args ?? []).map((expr, i) => {
          const v = evaluatePinExpr(expr, env)
          return coerceArg(v, fnDef.inputs[i]?.type ?? 'string')
        })
        return {
          address,
          abi: abi as never,
          functionName: p.fn as never,
          args: args as never,
        }
      })
      // 同合约多调用聚合为 1 次 RPC（multicall3 2026-08-11 自部署）
      const res = await publicClient.multicall({ contracts: calls, allowFailure: true })
      wave.forEach(({ p, item }, i) => {
        const r = res[i]
        if (r.status === 'failure') {
          item.error = '调用失败'
          return
        }
        try {
          const raw = toEnvValue(r.result)
          const finalValue = p.expr
            ? evaluatePinExpr(p.expr, { ...env, v: raw })
            : raw
          env[p.label] = finalValue

          if (p.cond) {
            const condVal = evaluatePinExpr(p.cond.expr, { ...env, v: raw })
            item.cond = true
            item.condOk = condVal === true || condVal === 'true' || (typeof condVal === 'number' && condVal !== 0)
            item.condThen = p.cond.then
            item.condElse = p.cond.else
          } else {
            item.display = fmtValue(finalValue, p.format ?? 'raw')
          }
        } catch (e) {
          item.error = e instanceof Error ? e.message : String(e)
        }
      })
      wave = []
    }

    for (const p of ordered) {
      const item: PinItem = { label: p.label, annotation: p.annotation }
      try {
        if (p.fn) {
          // 参数/表达式依赖尚未计算的值 → 先 flush 当前波（保证依赖顺序）
          if (needsEnvFlush(p, env)) await flushWave()
          wave.push({ p, item })
        } else {
          // 纯计算 pin（无 RPC）：若依赖未计算的值同样先 flush
          if (needsEnvFlush(p, env)) await flushWave()
          const finalValue = p.expr
            ? evaluatePinExpr(p.expr, { ...env, v: '' })
            : ''
          env[p.label] = finalValue

          if (p.cond) {
            const condVal = evaluatePinExpr(p.cond.expr, env)
            item.cond = true
            item.condOk = condVal === true || condVal === 'true' || (typeof condVal === 'number' && condVal !== 0)
            item.condThen = p.cond.then
            item.condElse = p.cond.else
          } else {
            item.display = fmtValue(finalValue, p.format ?? 'raw')
          }
        }
      } catch (e) {
        item.error = e instanceof Error ? e.message : String(e)
      }
      results.push(item)
    }
    await flushWave()
    items.value = results
    updatedAt.value = new Date().toLocaleTimeString('zh-CN', { hour12: false })
  } finally {
    loading.value = false
  }
}

onMounted(load)
</script>

<style scoped>
.pin-panel {
  background: var(--jv-bg-surface);
  border: 1px solid var(--jv-border);
  border-radius: var(--jv-radius-lg);
  padding: 16px 20px;
  margin-bottom: 16px;
}

.pin-head {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 12px;
}

.pin-head h3 {
  margin: 0;
  font-size: 0.95rem;
  color: var(--jv-text-primary);
}

.pin-refresh {
  font-size: 0.75rem;
  padding: 3px 12px;
  border: 1px solid var(--jv-border);
  border-radius: var(--jv-radius-full);
  background: var(--jv-bg-subtle);
  color: var(--jv-text-secondary);
  cursor: pointer;
}

.pin-refresh:hover:not(:disabled) {
  border-color: var(--jv-brand);
  color: var(--jv-brand);
}

.pin-refresh:disabled {
  opacity: 0.6;
  cursor: wait;
}

.pin-updated {
  font-size: 0.72rem;
  color: var(--jv-text-muted);
}

.pin-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 10px;
}

.pin-item {
  border: 1px solid var(--jv-border);
  border-radius: var(--jv-radius-md);
  padding: 10px 14px;
  background: var(--jv-bg-subtle);
}

.pin-label {
  font-size: 0.78rem;
  color: var(--jv-text-secondary);
  margin-bottom: 6px;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.pin-ann {
  font-size: 0.68rem;
  color: var(--jv-text-muted);
  cursor: help;
}

.pin-value {
  font-size: 1.05rem;
  font-weight: 600;
  font-family: var(--jv-font-mono);
  color: var(--jv-text-primary);
  word-break: break-all;
}

.pin-cond.ok {
  color: var(--jv-success);
}

.pin-cond.no {
  color: var(--jv-text-muted);
}

.pin-error {
  font-size: 0.75rem;
  font-weight: 400;
  color: var(--jv-error);
  font-family: var(--jv-font-mono);
}
</style>
