#!/usr/bin/env node
// scripts/verify-contracts-reproduce.mjs
// ─────────────────────────────────────────────────────────────
// 合约「可复现性」全量核查（手动触发 · 只读 · 需要本地 solc 二进制）
//
// 用途：证明 docs/contract-verification-2026-11-30.md 里的结论仍然成立——
//       用部署清单里的编译参数，能否从 public/contracts/*.sol 复现出链上运行时代码。
//
// 为什么需要这个脚本（而不是只靠 vitest）：
//   vitest 里的断言用的是**硬编码的字节串**，锁得住「比对逻辑」，
//   但锁不住「清单里的版本/参数是否仍与真实链匹配」——后者只有真的编译+读链才知道。
//   两者缺一不可。
//
// 依赖：solc 官方二进制（soljson）。**不要用 npm 的 solc@0.8.7**，
//   那个包发布坏了，内容实际是 0.7.5（2026-11-30 实测），会静默编译出错误字节码。
//
// 用法：
//   # 1. 准备 soljson（只需一次，约 80MB）
//   mkdir -p .solc-cache && cd .solc-cache
//   for v in 0.5.16 0.5.17 0.8.0 0.8.7 0.8.20; do
//     curl -sLO "https://binaries.soliditylang.org/bin/soljson-v${v}+commit.$(...).js"
//   done
//
//   # 2. 跑核查
//   node scripts/verify-contracts-reproduce.mjs
//
// 退出码：0 = 全部符合预期；1 = 有合约出现预期外的结论

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const RPC = process.env.VERIFY_RPC ?? 'https://rpc.jnsdao.com'
const CACHE = path.join(ROOT, '.solc-cache')

// soljson 文件名里的 commit hash（与 binaries.soliditylang.org 一致）
const SOLJSON_FILES = {
  '0.5.16': 'soljson-v0.5.16+commit.9c3226ce.js',
  '0.5.17': 'soljson-v0.5.17+commit.d19bba13.js',
  '0.8.0': 'soljson-v0.8.0+commit.c7dfd78e.js',
  '0.8.7': 'soljson-v0.8.7+commit.e28d00a7.js',
  '0.8.20': 'soljson-v0.8.20+commit.a1b79de6.js',
}

// ---------------------------------------------------------------------------
// 从 src/contracts/deployment-manifest.ts 读清单（不引入 TS 运行时）
// 用正则解析而不是 import，是为了让脚本零构建依赖。
// 代价：清单格式改了要同步改这里——所以下面会校验条数，漏了就报错而不是静默少跑。
// ---------------------------------------------------------------------------
function loadManifest() {
  const file = path.join(ROOT, 'src/contracts/deployment-manifest.ts')
  const src = fs.readFileSync(file, 'utf8')
  const start = src.indexOf('export const deploymentManifest')
  const end = src.indexOf('export function findManifestByAddress')
  const body = src.slice(start, end)

  const entries = []
  // 按 key: 'xxx' 切块，块内再取其他字段
  const chunks = body.split(/\n  \{\n/).slice(1)
  for (const chunk of chunks) {
    const key = chunk.match(/key: '([^']+)'/)
    const address = chunk.match(/address: '(0x[0-9a-fA-F]{40})'/)
    const sourceFile = chunk.match(/sourceFile: '([^']+)'/)
    const contractName = chunk.match(/contractName: '([^']+)'/)
    const solcVersion = chunk.match(/solcVersion: '([^']+)'/)
    const evmVersion = chunk.match(/evmVersion: '([^']+)'/)
    if (!key || !address || !sourceFile || !contractName || !solcVersion || !evmVersion) continue
    entries.push({
      key: key[1],
      address: address[1],
      sourceFile: sourceFile[1],
      contractName: contractName[1],
      solcVersion: solcVersion[1],
      evmVersion: evmVersion[1],
    })
  }
  return entries
}

// ---------------------------------------------------------------------------
// soljson 加载：**不依赖 npm 的 solc 包**。
//
// soljson 是 emscripten 产物，自带 cwrap，可以直接：
//   cwrap('solidity_version','string',[])()           → 版本串
//   cwrap('solidity_compile','string',['string','number'])(inputJson, 0)
//
// 为什么刻意不用 `solc/wrapper`：
//   1. 它会给项目引入 memorystream / follow-redirects 等一串与「验证合约」无关的依赖；
//   2. **npm 的 solc@0.8.7 这个包发布坏了**——`require('solc@0.8.7').version()` 返回
//      0.7.5（2026-11-30 实测），会静默用错编译器、得出「验证失败」的假结论。
//      直接用官方 soljson 二进制就没有这个坑。
// ---------------------------------------------------------------------------
const solcCache = new Map()

function loadSolc(version) {
  if (solcCache.has(version)) return solcCache.get(version)
  const file = SOLJSON_FILES[version]
  if (!file) throw new Error(`没有 ${version} 的 soljson 文件名映射`)
  const full = path.join(CACHE, file)
  if (!fs.existsSync(full)) throw new Error(`缺少编译器二进制：${full}`)

  const src = fs.readFileSync(full, 'utf8')
  const sandbox = { exports: {} }
  // soljson 是 UMD：在 CommonJS 形状的沙箱里执行后挂到 exports 上
  const factory = new Function('module', 'exports', 'require', '__dirname', src)
  factory(sandbox, sandbox.exports, () => {}, CACHE)

  const soljson = sandbox.exports
  if (typeof soljson.cwrap !== 'function') {
    throw new Error(`${file} 没有暴露 cwrap，可能不是预期的 soljson 构建`)
  }
  const compileFn = soljson.cwrap('solidity_compile', 'string', ['string', 'number'])
  const versionFn = soljson.cwrap('solidity_version', 'string', [])
  const instance = {
    version: () => versionFn(),
    compile: inputJson => compileFn(inputJson, 0),
  }
  solcCache.set(version, instance)
  return instance
}

async function getCode(address) {
  const res = await fetch(RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getCode', params: [address, 'latest'] }),
  })
  const json = await res.json()
  if (json.error) throw new Error(json.error.message ?? JSON.stringify(json.error))
  return json.result
}

function normalize(hex) {
  const s = String(hex ?? '').trim()
  return (s.startsWith('0x') || s.startsWith('0X') ? s.slice(2) : s).toLowerCase()
}

function stripMeta(code) {
  if (code.length < 10) return code
  const cbor = parseInt(code.slice(-4), 16)
  if (!(cbor > 0 && cbor < 200)) return code
  const len = cbor * 2 + 4
  if (len >= code.length) return code
  const start = code.length - len
  const first = parseInt(code.slice(start, start + 2), 16)
  if (first < 0xa1 || first > 0xa7) return code
  return code.slice(0, start)
}

function collectDiff(a, b, mask) {
  const out = []
  const limit = Math.min(a.length, b.length)
  for (let i = 0; i < limit; i += 2) {
    if (a.slice(i, i + 2) === b.slice(i, i + 2)) continue
    const byte = i / 2
    if (mask.some(s => byte >= s.start && byte < s.start + s.length)) continue
    out.push(byte + 1)
    if (out.length >= 10) break
  }
  return out
}

function flattenSlots(refs) {
  if (!refs) return []
  return Object.entries(refs)
    .flatMap(([astId, list]) => list.map(r => ({ astId, start: r.start, length: r.length })))
    .sort((a, b) => a.start - b.start)
}

// ---------------------------------------------------------------------------
// 已知结论（2026-11-30 实测）。偏离即为「预期外」，退出码 1。
// genesis 用 0.4.18，solc-bin 有该版本但 v1 从未成功加载过；这里记为 skip。
// ---------------------------------------------------------------------------
// 结论分布（2026-11-30 首次全量核查）：
//   exact          node_staking —— 连元数据都一样（部署后源码一字未改）
//   immutable-only wj           —— 唯一使用 `immutable` 的合约（9 个槽位）
//   metadata-only  其余 16 个    —— 去掉 CBOR 元数据后本体逐字节相同
//   skip           genesis      —— 0.4.18，无可用 soljson 映射（v1 也从没跑成功过）
const EXPECTED = {
  exact: ['node_staking'],
  immutableOnly: ['wj'],
  metadataOnly: [
    'airdrop', 'cryptojunks', 'flyingj', 'jns', 'jnsdaov', 'jnsvote', 'jti', 'jti2',
    'planet', 'jvcore', 'popbadge', 'redpacket', 'timelock_core', 'timelock_eco',
    'ecofund1', 'vote_staking',
  ],
  skipped: ['genesis'],
}

async function main() {
  const manifest = loadManifest()
  console.log(`清单 ${manifest.length} 条，RPC ${RPC}\n`)

  if (manifest.length !== 19) {
    console.error(`❌ 清单解析出 ${manifest.length} 条，应为 19 —— 解析器与清单格式已脱节，请同步脚本`)
    process.exit(1)
  }

  const results = []
  for (const entry of manifest) {
    if (!SOLJSON_FILES[entry.solcVersion]) {
      results.push({ ...entry, verdict: 'skip', note: `无 ${entry.solcVersion} 编译器` })
      continue
    }

    let solc, content, onchain
    try {
      solc = loadSolc(entry.solcVersion)
      content = fs.readFileSync(path.join(ROOT, 'public/contracts', entry.sourceFile), 'utf8')
      onchain = await getCode(entry.address)
    } catch (err) {
      results.push({ ...entry, verdict: 'prep-error', note: String(err.message).slice(0, 60) })
      continue
    }
    if (!onchain || onchain === '0x') {
      results.push({ ...entry, verdict: 'no-code', note: '该地址无代码' })
      continue
    }

    const input = {
      language: 'Solidity',
      sources: { [entry.sourceFile]: { content } },
      settings: {
        optimizer: { enabled: true, runs: 200 },
        evmVersion: entry.evmVersion,
        outputSelection: {
          '*': { '*': ['evm.deployedBytecode.object', 'evm.deployedBytecode.immutableReferences'] },
        },
      },
    }

    let out
    try {
      out = JSON.parse(solc.compile(JSON.stringify(input)))
    } catch (err) {
      results.push({ ...entry, verdict: 'compile-crash', note: String(err.message).slice(0, 60) })
      continue
    }
    const errors = (out.errors ?? []).filter(e => e.severity === 'error')
    if (errors.length) {
      results.push({ ...entry, verdict: 'compile-error', note: (errors[0].formattedMessage ?? '').split('\n')[0].slice(0, 70) })
      continue
    }
    const compiledContract = out.contracts?.[entry.sourceFile]?.[entry.contractName]
    if (!compiledContract) {
      results.push({ ...entry, verdict: 'no-contract', note: `输出里没有 ${entry.contractName}` })
      continue
    }

    const compiled = normalize(compiledContract.evm.deployedBytecode.object)
    const chain = normalize(onchain)
    const slots = flattenSlots(compiledContract.evm.deployedBytecode.immutableReferences)

    if (compiled === chain) {
      results.push({ ...entry, verdict: 'exact' })
      continue
    }
    const compiledBody = stripMeta(compiled)
    const chainBody = stripMeta(chain)
    if (compiledBody === chainBody) {
      results.push({ ...entry, verdict: 'metadata-only' })
      continue
    }
    if (compiledBody.length !== chainBody.length) {
      results.push({ ...entry, verdict: 'length-mismatch', note: `${compiledBody.length / 2} vs ${chainBody.length / 2} 字节` })
      continue
    }
    const residual = collectDiff(compiledBody, chainBody, slots)
    results.push({
      ...entry,
      verdict: residual.length === 0 ? 'immutable-only' : 'residual-diff',
      note: residual.length ? `残留差异字节 ${residual.join(',')}` : `${slots.length} 个 immutable 槽位`,
      slotCount: slots.length,
    })
  }

  // 输出
  const order = ['exact', 'immutable-only', 'metadata-only', 'residual-diff', 'length-mismatch', 'no-code', 'skip', 'compile-error', 'compile-crash', 'no-contract', 'prep-error']
  for (const verdict of order) {
    const group = results.filter(r => r.verdict === verdict)
    if (!group.length) continue
    const icon = { exact: '✅', 'immutable-only': '🟡', 'metadata-only': '🟡', skip: '⏭️' }[verdict] ?? '❌'
    console.log(`${icon} ${verdict} (${group.length})`)
    for (const r of group) console.log(`   ${r.key.padEnd(14)} ${r.note ?? ''}`)
  }

  // 与已知结论对照
  const actual = {
    exact: results.filter(r => r.verdict === 'exact').map(r => r.key).sort(),
    immutableOnly: results.filter(r => r.verdict === 'immutable-only').map(r => r.key).sort(),
    metadataOnly: results.filter(r => r.verdict === 'metadata-only').map(r => r.key).sort(),
    skipped: results.filter(r => r.verdict === 'skip').map(r => r.key).sort(),
  }
  const expected = {
    exact: [...EXPECTED.exact].sort(),
    immutableOnly: [...EXPECTED.immutableOnly].sort(),
    metadataOnly: [...EXPECTED.metadataOnly].sort(),
    skipped: [...EXPECTED.skipped].sort(),
  }

  console.log('')
  let failed = false
  for (const group of ['exact', 'immutableOnly', 'metadataOnly', 'skipped']) {
    const a = JSON.stringify(actual[group])
    const e = JSON.stringify(expected[group])
    if (a === e) {
      console.log(`✅ ${group} 与已知结论一致（${actual[group].length} 个）`)
    } else {
      console.log(`❌ ${group} 偏离已知结论`)
      console.log(`   期望: ${e}`)
      console.log(`   实际: ${a}`)
      failed = true
    }
  }

  const unexpected = results.filter(r => ['residual-diff', 'length-mismatch', 'compile-error', 'compile-crash', 'no-contract', 'no-code', 'prep-error'].includes(r.verdict))
  if (unexpected.length) {
    console.log(`❌ 有 ${unexpected.length} 个合约结论异常`)
    failed = true
  }

  console.log(failed
    ? '\n❌ 核查未通过'
    : '\n✅ 核查通过：18 个合约全部可复现（1 exact / 1 immutable-only / 16 metadata-only），'
      + ' 1 个（genesis/0.4.18）按预期跳过')
  process.exit(failed ? 1 : 0)
}

main().catch(err => {
  console.error('脚本异常:', err)
  process.exit(1)
})
