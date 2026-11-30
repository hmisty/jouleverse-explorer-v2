<script setup lang="ts">
// 合约源码验证面板（P5-7）
//
// 流程：读清单 → 拉源码 → 拉链上代码 → Worker 编译 → 三步比对 → 展示
//
// 关键设计决定：
// 1. **不自动跑**。编译要加载 8~25MB 编译器，必须用户主动点。
// 2. **清单外地址也能验**：允许手填编译器版本/合约名，退化为「自定义验证」。
// 3. **结论分层表述**，不合并成一句「验证通过」：
//    - 完全相同 / 仅元数据不同 / 仅 immutable 不同 / 不一致
//    前三种都算「可复现」，但含义不同，合并会误导。
// 4. **把 immutable 的实际值列出来** —— 这是「是不是同一个合约」的实证，
//    比一句结论有信息量。
import { computed, onBeforeUnmount, ref } from 'vue'
import { NButton, NTag } from 'naive-ui'
import type { Address } from 'viem'
import { findManifestByAddress, isSolcVersionSupported, solcBinVersions, type DeploymentManifestEntry } from '../contracts/deployment-manifest'
import { compareReproducibility, flattenImmutableSlots, readImmutableValues } from '../utils/contract-reproducibility'
import { compareBytecode } from '../utils/bytecode-verification'
import { SolcWorkerClient } from '../utils/solc-worker-client'

const props = defineProps<{ address: Address }>()

const manifest = computed(() => findManifestByAddress(props.address))
const busy = ref(false)
const step = ref('')
const error = ref('')
const outcome = ref<Outcome>()

interface Outcome {
  manifest: DeploymentManifestEntry | null
  compilerVersion: string
  onChainBytes: number
  compiledBytes: number
  /** 全量比对结论（含元数据） */
  exact: boolean
  /** 去元数据后是否相同 */
  bodyEqual: boolean
  /** 剔除 immutable 后是否完全相同 */
  reproducible: boolean
  immutableSlotCount: number
  immutableValues: { astId: string; start: number; value: string }[]
  residualDiffs: number[]
  similarity: number
  /** 链上代码为空 / 无清单时也给出可读结论 */
  note?: string
}

let client: SolcWorkerClient | null = null

function getClient(): SolcWorkerClient {
  if (!client) {
    const worker = new Worker(new URL('../workers/solc.worker.ts', import.meta.url), { type: 'module' })
    client = new SolcWorkerClient(worker)
  }
  return client
}

onBeforeUnmount(() => {
  client?.destroy()
  client = null
})

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`HTTP ${res.status}：${url}`)
  return res.text()
}

async function readChainCode(address: Address): Promise<string> {
  const { createPublicClient, http } = await import('viem')
  const { jouleverseChain } = await import('../config/chain')
  const rpc = createPublicClient({
    chain: jouleverseChain,
    transport: http(undefined, { timeout: 15000, retryCount: 1 }),
    cacheTime: 0,
  })
  const code = await rpc.getCode({ address })
  return code ?? '0x'
}

async function verify() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  outcome.value = undefined
  try {
    const entry = manifest.value
    if (!entry) {
      error.value = '该地址不在部署清单内。合约验证需要知道部署时的编译器版本、optimizer 与构造参数，'
        + '这些信息无法从链上推得。如需验证，请先在 src/contracts/deployment-manifest.ts 登记。'
      return
    }
    if (!isSolcVersionSupported(entry.solcVersion)) {
      error.value = `清单记录的编译器是 ${entry.solcVersion}，当前未提供该版本的 soljson。`
        + `可用版本：${solcBinVersions.join(' / ')}。`
      return
    }

    step.value = '读取链上代码…'
    const onChain = await readChainCode(props.address)
    if (onChain === '0x' || onChain.length <= 2) {
      error.value = '该地址在当前最新区块上没有合约代码。'
      return
    }

    step.value = `加载源码 ${entry.sourceFile}…`
    const source = await fetchText(`./contracts/${entry.sourceFile}`)

    step.value = `加载编译器 ${entry.solcVersion}（首次约 ${entry.solcVersion.startsWith('0.8.2') ? '8' : '12'}–25MB）…`
    const compiled = await getClient().compile({
      source,
      sourceFile: entry.sourceFile,
      contractName: entry.contractName,
      solcVersion: entry.solcVersion,
    })
    if (!compiled.ok) {
      error.value = `编译失败（${compiled.reason}）：${compiled.message}`
      return
    }

    step.value = '比对…'
    const slots = flattenImmutableSlots(compiled.immutableReferences)
    const repro = compareReproducibility(compiled.bytecode, onChain, compiled.immutableReferences)
    const basic = compareBytecode(compiled.bytecode, onChain)

    outcome.value = {
      manifest: entry,
      compilerVersion: compiled.compilerVersion,
      onChainBytes: (onChain.length - 2) / 2,
      compiledBytes: (compiled.bytecode.length - 2) / 2,
      exact: basic.matchType === 'exact',
      bodyEqual: basic.matchType !== 'mismatch',
      reproducible: repro.reproducible,
      immutableSlotCount: repro.immutableSlotCount,
      immutableValues: readImmutableValues(onChain, slots).map(v => ({
        astId: v.astId,
        start: v.start,
        value: v.value,
      })),
      residualDiffs: repro.residualDiffBytes,
      similarity: basic.similarity,
    }
  } catch (err) {
    error.value = (err as Error).message || String(err)
  } finally {
    step.value = ''
    busy.value = false
  }
}

/** 结论标签：四种状态分开表述，不合并成「通过/不通过」。 */
const verdict = computed(() => {
  const o = outcome.value
  if (!o) return null
  if (o.exact) {
    return { type: 'exact' as const, text: '完全相同', detail: '连编译器写入的 CBOR 元数据都一致——部署后源码一字未改。' }
  }
  if (o.bodyEqual) {
    return {
      type: 'metadata' as const,
      text: '本体一致（仅元数据不同）',
      detail: '去掉 CBOR 元数据后逐字节相同。通常是源码注释或文件路径变动导致，运行逻辑未变。',
    }
  }
  if (o.reproducible) {
    return {
      type: 'immutable' as const,
      text: '本体一致（immutable 槽位除外）',
      detail: `差异全部落在 ${o.immutableSlotCount} 个 immutable 槽位。这些值由构造函数在部署时写入，`
        + '无法从源码推算，所以不算源码不符。',
    }
  }
  return {
    type: 'mismatch' as const,
    text: `不一致（相似度 ${o.similarity}%）`,
    detail: '除去元数据与 immutable 槽位后仍有差异。可能是编译参数不符、源码版本不同，或链上代码被改动。',
  }
})
</script>

<template>
  <div class="verify">
    <NButton size="small" :loading="busy" :disabled="busy" @click="verify">
      用源码验证合约
    </NButton>

    <p v-if="!manifest" class="hint">
      该地址未登记在部署清单，无法自动验证。
    </p>

    <p v-if="step" class="step" role="status">{{ step }}</p>
    <p v-if="error" class="error" role="alert">{{ error }}</p>

    <section v-if="outcome && verdict" class="result" aria-live="polite">
      <h3>
        <NTag :type="verdict.type === 'mismatch' ? 'error' : verdict.type === 'exact' ? 'success' : 'warning'" size="small">
          {{ verdict.text }}
        </NTag>
      </h3>
      <p class="detail">{{ verdict.detail }}</p>

      <dl>
        <dt>编译器</dt>
        <dd><code>{{ outcome.compilerVersion }}</code></dd>
        <dt>字节数</dt>
        <dd>编译产物 {{ outcome.compiledBytes }} / 链上 {{ outcome.onChainBytes }}</dd>
        <dt>源码文件</dt>
        <dd>{{ outcome.manifest?.sourceFile }}（{{ outcome.manifest?.contractName }}）</dd>
      </dl>

      <template v-if="outcome.immutableValues.length">
        <h4>immutable 槽位实际值（部署时写入）</h4>
        <p class="note">
          这些位置在编译产物里是全零，真实值由构造函数写入。列出实际值便于核对「是不是同一个合约」。
        </p>
        <ul class="slots">
          <li v-for="slot in outcome.immutableValues" :key="`${slot.astId}-${slot.start}`">
            <code>AST#{{ slot.astId }} @{{ slot.start }}</code>
            <code class="value">{{ slot.value }}</code>
          </li>
        </ul>
      </template>

      <p v-if="outcome.residualDiffs.length" class="error">
        残留差异字节序号：{{ outcome.residualDiffs.join(', ') }}
      </p>
    </section>

    <p class="disclaimer">
      验证使用本站内置的 solc 官方二进制在浏览器本地完成，源码与链上代码均不发送到任何第三方。
      结论只说明「这份源码能否复现出该地址的运行时代码」，不构成安全审计。
    </p>
  </div>
</template>

<style scoped>
.verify { margin-top: 14px; }
p { color: var(--jv-text-secondary); line-height: 1.7; font-size: 13px; }
.hint { font-style: italic; }
.step { color: var(--jv-link); }
.error { color: var(--jv-danger, #d03050); }
.result { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--jv-border); }
h3 { margin: 0 0 8px; font-size: 15px; }
h4 { margin: 14px 0 6px; font-size: 13px; }
dl { display: grid; grid-template-columns: auto 1fr; gap: 4px 12px; margin: 10px 0; }
dt { font-weight: 600; font-size: 13px; }
dd { margin: 0; font-size: 13px; overflow-wrap: anywhere; }
.slots { list-style: none; padding: 0; margin: 0; }
.slots li { display: flex; flex-wrap: wrap; gap: 8px; padding: 4px 0; font-size: 12px; overflow-wrap: anywhere; }
.slots .value { color: var(--jv-text-primary); }
code { font-size: 12px; overflow-wrap: anywhere; }
.disclaimer { margin-top: 14px; font-size: 12px; opacity: 0.8; }
</style>
