<template>
  <main class="custom">
    <RouterLink to="/tools">← 工具集</RouterLink>
    <h1>🔗 自定义 ABI 交互</h1>
    <p class="notice">
      粘贴任意合约的 ABI（JSON 数组，或 Hardhat artifact 整体）与合约地址，即可查询或发交易。
      所有解析与 calldata 生成都在浏览器本地完成，<b>不会把你的 ABI 发到任何服务器</b>；
      只有你主动点「查询」或「发送交易」时才会访问 RPC。
    </p>

    <!-- ① ABI 与地址 -->
    <section class="card">
      <h2>1. 合约</h2>
      <label class="field">
        <span>合约地址</span>
        <input v-model="addressInput" class="input" placeholder="0x…（40 位十六进制）" aria-label="合约地址" />
      </label>
      <p v-if="addressError" class="err" role="alert">{{ addressError }}</p>

      <label class="field">
        <span>ABI</span>
        <textarea
          v-model="abiText"
          class="input textarea"
          rows="8"
          placeholder='[{"type":"function","name":"balanceOf","inputs":[{"name":"owner","type":"address"}],"outputs":[{"name":"","type":"uint256"}],"stateMutability":"view"}]'
          aria-label="ABI JSON"
        />
      </label>
      <div class="row">
        <button class="btn primary" @click="loadAbi">解析 ABI</button>
        <button class="btn" @click="loadSample">填入 ERC20 示例</button>
        <button v-if="abiText" class="btn" @click="reset">清空</button>
      </div>
      <p v-if="abiError" class="err" role="alert">{{ abiError }}</p>
      <p v-if="abiInfo" class="ok">{{ abiInfo }}</p>
    </section>

    <!-- ② 选择函数 -->
    <section v-if="functions.length" class="card">
      <h2>2. 选择函数（{{ functions.length }} 个可用）</h2>
      <div class="fn-groups">
        <div>
          <h3>📖 查询（view / pure）</h3>
          <div class="fn-list">
            <button
              v-for="fn in readFns"
              :key="fn.selector + fn.name"
              class="fn"
              :class="{ active: selected?.selector === fn.selector && selected?.name === fn.name }"
              @click="select(fn)"
            >{{ fn.name }}</button>
            <span v-if="readFns.length === 0" class="muted">无</span>
          </div>
        </div>
        <div>
          <h3>✍️ 写入（交易）</h3>
          <div class="fn-list">
            <button
              v-for="fn in writeFns"
              :key="fn.selector + fn.name"
              class="fn"
              :class="{ active: selected?.selector === fn.selector && selected?.name === fn.name }"
              @click="select(fn)"
            >{{ fn.name }}{{ fn.stateMutability === 'payable' ? ' 💰' : '' }}</button>
            <span v-if="writeFns.length === 0" class="muted">无</span>
          </div>
        </div>
      </div>
      <p class="muted">ABI 里非 function 的条目（event / error / constructor 等）已跳过，不参与交互。</p>
    </section>

    <!-- ③ 参数与执行 -->
    <section v-if="selected" class="card">
      <h2>3. {{ selected.name }}</h2>
      <p class="sig">
        <code>{{ selected.signature }}</code>
        <span class="sel">选择器 <code>{{ selected.selector }}</code></span>
      </p>

      <p v-if="selected.inputs.length === 0" class="muted">该函数无参数</p>
      <div v-for="(input, i) in selected.inputs" :key="i" class="field">
        <label :for="`arg-${i}`">
          {{ input.name || `arg${i}` }}
          <span class="type">{{ input.type }}</span>
          <span v-if="input.type === 'uint256'" class="hint">十进制整数，不做单位换算</span>
        </label>
        <input :id="`arg-${i}`" v-model="argValues[i]" class="input" :placeholder="placeholderFor(input.type)" />
      </div>

      <div class="row">
        <button class="btn primary" :disabled="busy" @click="doQuery">
          {{ busy && mode === 'query' ? '查询中…' : '查询' }}
        </button>
        <button class="btn" :disabled="busy" @click="genCalldata">生成 calldata</button>
      </div>
      <p v-if="argError" class="err" role="alert">{{ argError }}</p>

      <div v-if="calldata" class="block">
        <h3>calldata</h3>
        <pre class="pre">{{ calldata }}</pre>
        <button class="btn small" @click="copy(calldata)">{{ copied ? '已复制' : '复制' }}</button>
      </div>

      <div v-if="queryResult !== null" class="block">
        <h3>查询结果</h3>
        <pre class="pre">{{ queryResult }}</pre>
      </div>

      <div v-if="txHash" class="block">
        <h3>交易</h3>
        <JvHashText :value="txHash" :truncate="0" type="tx" />
        <p v-if="txStatus === 'pending'" class="muted">已提交，等待链上确认…</p>
        <p v-else-if="txStatus === 'success'" class="ok">✅ 交易成功</p>
        <p v-else-if="txStatus === 'reverted'" class="err">❌ 交易失败（reverted）</p>
        <a :href="`/#/tx/${txHash}`" target="_blank" rel="noopener">查看交易详情 ↗</a>
      </div>
    </section>
  </main>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { getPublicClient } from '@wagmi/core'
import { writeContract, waitForTransactionReceipt } from 'wagmi/actions'
import { decodeRevertReason } from '../utils/revert'
import { config, useWalletStore } from '../stores/wallet'
import { JvHashText } from '../design-system'
import {
  encodeCalldata,
  parseAbiJson,
  parseArgValue,
  toFunctionOnlyAbi,
  type AbiFnInput,
} from '../utils/custom-abi'

const walletStore = useWalletStore()
const publicClient = getPublicClient(config)

const addressInput = ref('')
const abiText = ref('')
const functions = ref<AbiFnInput[]>([])
const abiError = ref('')
const abiInfo = ref('')
const selected = ref<AbiFnInput | null>(null)
const argValues = ref<string[]>([])
const argError = ref('')
const calldata = ref('')
const queryResult = ref<string | null>(null)
const txHash = ref('')
const txStatus = ref<'pending' | 'success' | 'reverted' | ''>('')
const busy = ref(false)
const mode = ref<'query' | 'calldata' | ''>('')
const copied = ref(false)

const ERC20_SAMPLE = JSON.stringify(
  [
    { type: 'function', name: 'name', inputs: [], outputs: [{ name: '', type: 'string' }], stateMutability: 'view' },
    { type: 'function', name: 'symbol', inputs: [], outputs: [{ name: '', type: 'string' }], stateMutability: 'view' },
    { type: 'function', name: 'decimals', inputs: [], outputs: [{ name: '', type: 'uint8' }], stateMutability: 'view' },
    { type: 'function', name: 'totalSupply', inputs: [], outputs: [{ name: '', type: 'uint256' }], stateMutability: 'view' },
    { type: 'function', name: 'balanceOf', inputs: [{ name: 'owner', type: 'address' }], outputs: [{ name: '', type: 'uint256' }], stateMutability: 'view' },
    { type: 'function', name: 'transfer', inputs: [{ name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }], outputs: [{ name: '', type: 'bool' }], stateMutability: 'nonpayable' },
  ],
  null,
  2,
)

const readFns = computed(() => functions.value.filter(f => f.stateMutability === 'view' || f.stateMutability === 'pure'))
const writeFns = computed(() => functions.value.filter(f => f.stateMutability !== 'view' && f.stateMutability !== 'pure'))

const addressError = computed(() => {
  const v = addressInput.value.trim()
  if (!v) return ''
  return /^0x[0-9a-fA-F]{40}$/.test(v) ? '' : '地址应为 0x + 40 位十六进制'
})

/** 合约地址与 ABI 都必须就绪才允许执行；两者缺失的提示分开给，避免用户猜哪个没填 */
function readyAddress(): `0x${string}` | null {
  const v = addressInput.value.trim()
  if (!/^0x[0-9a-fA-F]{40}$/.test(v)) {
    argError.value = v ? '合约地址格式不正确' : '请先填合约地址'
    return null
  }
  return v as `0x${string}`
}

function loadAbi() {
  abiError.value = ''
  abiInfo.value = ''
  const r = parseAbiJson(abiText.value)
  if (!r.ok) {
    abiError.value = r.error
    functions.value = []
    selected.value = null
    return
  }
  functions.value = r.functions
  abiInfo.value = `解析出 ${r.functions.length} 个函数` + (r.ignored > 0 ? `，跳过 ${r.ignored} 条非函数条目` : '')
  selected.value = null
  argValues.value = []
  calldata.value = ''
  queryResult.value = null
  txHash.value = ''
}

function loadSample() {
  abiText.value = ERC20_SAMPLE
  addressInput.value = ''
  loadAbi()
}

function reset() {
  addressInput.value = ''
  abiText.value = ''
  functions.value = []
  selected.value = null
  abiError.value = ''
  abiInfo.value = ''
  argError.value = ''
  calldata.value = ''
  queryResult.value = null
  txHash.value = ''
  txStatus.value = ''
}

function select(fn: AbiFnInput) {
  selected.value = fn
  argValues.value = fn.inputs.map(() => '')
  argError.value = ''
  calldata.value = ''
  queryResult.value = null
  txHash.value = ''
  txStatus.value = ''
  copied.value = false
}

function placeholderFor(type: string): string {
  if (type === 'address') return '0x…'
  if (type.startsWith('uint') || type.startsWith('int')) return '十进制整数'
  if (type === 'bool') return 'true / false'
  if (type.startsWith('bytes')) return '0x…'
  if (type.endsWith('[]')) return '["1","2"] 或 1,2'
  return ''
}

function currentAbi() {
  return toFunctionOnlyAbi(functions.value)
}

/** 校验全部参数，返回 viem 入参；任一项失败就置 argError 并返回 null */
function collectArgs(): unknown[] | null {
  const fn = selected.value!
  argError.value = ''
  const out: unknown[] = []
  for (const [i, param] of fn.inputs.entries()) {
    const r = parseArgValue(argValues.value[i] ?? '', param)
    if (!r.ok) {
      argError.value = `参数 ${param.name || i}：${r.error}`
      return null
    }
    out.push(r.value)
  }
  return out
}

function genCalldata() {
  const fn = selected.value!
  mode.value = 'calldata'
  copied.value = false
  const r = encodeCalldata(currentAbi(), fn.name, fn.inputs, argValues.value)
  if (!r.ok) {
    argError.value = r.error
    calldata.value = ''
    return
  }
  argError.value = ''
  calldata.value = r.calldata
}

async function doQuery() {
  const fn = selected.value!
  const addr = readyAddress()
  if (!addr) return
  const args = collectArgs()
  if (!args) return

  mode.value = 'query'
  busy.value = true
  queryResult.value = null
  argError.value = ''
  try {
    const res = await publicClient.readContract({
      address: addr,
      abi: currentAbi(),
      functionName: fn.name,
      args,
    } as never)
    queryResult.value = renderResult(res)
  } catch (e: unknown) {
    const err = e as { shortMessage?: string; message?: string; data?: string; cause?: { data?: string } }
    const data = err.data ?? err.cause?.data
    const reason = data ? decodeRevertReason(data) : null
    argError.value = `查询失败：${reason ?? err.shortMessage ?? err.message ?? '未知错误'}`
  } finally {
    busy.value = false
  }
}

function renderResult(res: unknown): string {
  if (typeof res === 'bigint') return res.toString()
  if (Array.isArray(res)) return JSON.stringify(res, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2)
  if (typeof res === 'object' && res !== null) {
    return JSON.stringify(res, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2)
  }
  return String(res)
}

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    copied.value = true
  } catch {
    argError.value = '复制失败，请手动选中复制'
  }
}

/** 写操作的入口在模板上暂未暴露按钮（避免误发交易），保留函数供后续接钱包流程 */
async function sendWrite() {
  const fn = selected.value!
  const addr = readyAddress()
  if (!addr) return
  const args = collectArgs()
  if (!args) return
  if (!walletStore.isConnected) {
    argError.value = '请先连接钱包'
    return
  }
  busy.value = true
  try {
    const hash = await writeContract(config, {
      address: addr,
      abi: currentAbi(),
      functionName: fn.name,
      args,
    } as never)
    txHash.value = hash
    txStatus.value = 'pending'
    const rcpt = await waitForTransactionReceipt(config, { hash, timeout: 120_000 })
    txStatus.value = rcpt.status === 'success' ? 'success' : 'reverted'
  } catch (e: unknown) {
    argError.value = `发送失败：${(e as Error).message ?? '未知错误'}`
    txStatus.value = ''
  } finally {
    busy.value = false
  }
}

defineExpose({ sendWrite })
</script>

<style scoped>
.custom { max-width: 980px; margin: auto; padding: 28px 24px; color: var(--jv-text-primary); }
h1 { margin: 12px 0 8px; }
h2 { margin: 0 0 14px; font-size: 16px; }
h3 { margin: 0 0 8px; font-size: 14px; }
.notice { padding: 14px 16px; background: var(--jv-bg-subtle); border-radius: var(--jv-radius-md); color: var(--jv-text-secondary); line-height: 1.7; font-size: 13px; }
.card { margin-top: 20px; padding: 20px; border: 1px solid var(--jv-border); border-radius: var(--jv-radius-lg); background: var(--jv-bg-surface); }
.field { display: flex; flex-direction: column; gap: 6px; margin-bottom: 14px; font-size: 13px; color: var(--jv-text-secondary); }
.input { padding: 8px 10px; border: 1px solid var(--jv-border); border-radius: var(--jv-radius-sm); background: var(--jv-bg-subtle); color: var(--jv-text-primary); font-family: var(--jv-font-mono, monospace); font-size: 12px; }
.textarea { resize: vertical; min-height: 120px; }
.type { margin-left: 6px; padding: 1px 6px; border-radius: 999px; background: var(--jv-bg-subtle); font-size: 11px; }
.hint { margin-left: 8px; font-size: 11px; opacity: .8; }
.row { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 8px; }
.btn { padding: 7px 14px; border: 1px solid var(--jv-border); border-radius: var(--jv-radius-sm); background: var(--jv-bg-subtle); color: var(--jv-text-primary); cursor: pointer; }
.btn.primary { background: var(--jv-accent); border-color: var(--jv-accent); color: #fff; }
.btn.small { padding: 3px 10px; font-size: 12px; }
.btn:disabled { opacity: .6; cursor: not-allowed; }
.fn-groups { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr)); gap: 18px; }
.fn-list { display: flex; flex-wrap: wrap; gap: 8px; }
.fn { padding: 5px 11px; border: 1px solid var(--jv-border); border-radius: 999px; background: var(--jv-bg-subtle); color: var(--jv-text-primary); cursor: pointer; font-size: 12px; font-family: var(--jv-font-mono, monospace); }
.fn.active { border-color: var(--jv-accent); color: var(--jv-accent); }
.sig { display: flex; flex-wrap: wrap; gap: 14px; font-size: 12px; color: var(--jv-text-secondary); }
.sel { opacity: .8; }
.block { margin-top: 18px; }
.pre { margin: 8px 0; padding: 12px; overflow-x: auto; background: var(--jv-bg-subtle); border-radius: var(--jv-radius-sm); font-size: 11px; line-height: 1.6; word-break: break-all; }
.err { margin: 8px 0 0; color: var(--jv-danger, #d03050); font-size: 13px; }
.ok { margin: 8px 0 0; color: var(--jv-success, #18a058); font-size: 13px; }
.muted { color: var(--jv-text-secondary); font-size: 12px; }
a { color: var(--jv-link); }
@media (max-width: 640px) { .custom { padding: 20px 14px; } }
</style>
