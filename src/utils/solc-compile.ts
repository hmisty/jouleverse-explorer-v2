// 浏览器端 solc 编译（P5-7）
//
// 为什么要自己一个 Worker：solc 的 soljson.js 是 8–25MB 的 emscripten 产物，
// 在主线程 eval 会直接卡死页面。v1 也是用 Worker 做的（scripts/workers/solcWorker.js）。
//
// 与 v1 的差别：
// - v1 的 Worker 用 `importScripts('https://binaries.soliditylang.org/bin/…')`，
//   依赖 CDN 且被 CORS/网络环境影响；这里把 soljson 放 `public/solc/`，
//   由本站提供，离线可用，也不泄露用户在看哪个合约。
// - v1 只回传字节码，这里把 `immutableReferences` 一起回传——
//   P5-7 的比对必须靠它才能正确判定（见 utils/contract-reproducibility.ts）。

export interface CompileRequest {
  /** 源码全文（单文件，已 flatten） */
  source: string
  /** 源文件名，会作为 solc 输出的 contracts 键 */
  sourceFile: string
  /** 源码里的目标合约名 */
  contractName: string
  solcVersion: string
}

export interface CompileSuccess {
  ok: true
  /** 0x 开头的运行时代码 */
  bytecode: `0x${string}`
  /** solc 的 immutableReferences 原样透传（AST id → 偏移表） */
  immutableReferences: Record<string, { start: number; length: number }[]>
  /** 编译器的真实版本串，用来核对「加载到的版本」与「要求的版本」是否一致 */
  compilerVersion: string
}

export interface CompileFailure {
  ok: false
  /** 机器可判别的失败原因 */
  reason: 'unsupported-version' | 'fetch-failed' | 'no-compiler' | 'compile-error' | 'no-contract' | 'version-mismatch'
  message: string
}

export type CompileResult = CompileSuccess | CompileFailure

/** 实际有 soljson 文件的版本（与 public/solc/ 下的文件名对应）。 */
export const availableSolcVersions = ['0.5.16', '0.5.17', '0.8.0', '0.8.7', '0.8.20'] as const

const SOLJSON_FILES: Record<string, string> = {
  '0.5.16': 'soljson-v0.5.16+commit.9c3226ce.js',
  '0.5.17': 'soljson-v0.5.17+commit.d19bba13.js',
  '0.8.0': 'soljson-v0.8.0+commit.c7dfd78e.js',
  '0.8.7': 'soljson-v0.8.7+commit.e28d00a7.js',
  '0.8.20': 'soljson-v0.8.20+commit.a1b79de6.js',
}

export function soljsonUrl(version: string, base = './'): string | null {
  const file = SOLJSON_FILES[version]
  if (!file) return null
  return `${base}solc/${file}`
}

interface SoljsonInstance {
  cwrap: (name: string, ret: string, args: string[]) => (...params: unknown[]) => string
}

async function loadCompiler(version: string, base: string): Promise<SoljsonInstance> {
  const url = soljsonUrl(version, base)
  if (!url) throw Object.assign(new Error(`不支持的编译器版本 ${version}`), { reason: 'unsupported-version' })

  const res = await fetch(url)
  if (!res.ok) throw Object.assign(new Error(`加载 soljson 失败 HTTP ${res.status}（${url}）`), { reason: 'fetch-failed' })
  const src = await res.text()

  // soljson 是 UMD：在 CommonJS 形状的沙箱里执行后挂到 exports 上
  const sandbox: { exports: Record<string, unknown> } = { exports: {} }
  const factory = new Function('module', 'exports', 'require', src) as (
    module: unknown, exports: unknown, require: unknown,
  ) => void
  factory(sandbox, sandbox.exports, () => {})
  const soljson = sandbox.exports as unknown as SoljsonInstance
  if (typeof soljson.cwrap !== 'function') {
    throw Object.assign(new Error('soljson 未暴露 cwrap，文件可能损坏'), { reason: 'no-compiler' })
  }
  return soljson
}

export async function compileInBrowser(req: CompileRequest, base = './'): Promise<CompileResult> {
  let soljson: SoljsonInstance
  try {
    soljson = await loadCompiler(req.solcVersion, base)
  } catch (err) {
    const e = err as Error & { reason?: CompileFailure['reason'] }
    return { ok: false, reason: e.reason ?? 'fetch-failed', message: e.message }
  }

  let compileFn: (...p: unknown[]) => string
  let versionFn: () => string
  try {
    compileFn = soljson.cwrap('solidity_compile', 'string', ['string', 'number'])
    versionFn = soljson.cwrap('solidity_version', 'string', [])
  } catch (err) {
    return { ok: false, reason: 'no-compiler', message: `无法取得编译入口：${(err as Error).message}` }
  }

  const actualVersion = versionFn()
  // 版本核对：npm 的 solc@0.8.7 实际是 0.7.5（2026-11-30 实测），
  // 若文件被换错，编译可能「成功」但字节码完全不对。宁可先报错。
  if (!actualVersion.startsWith(req.solcVersion)) {
    return {
      ok: false,
      reason: 'version-mismatch',
      message: `期望编译器 ${req.solcVersion}，实际加载到 ${actualVersion}`,
    }
  }

  const input = {
    language: 'Solidity',
    sources: { [req.sourceFile]: { content: req.source } },
    settings: {
      optimizer: { enabled: true, runs: 200 },
      evmVersion: 'istanbul',
      outputSelection: {
        '*': { '*': ['evm.deployedBytecode.object', 'evm.deployedBytecode.immutableReferences'] },
      },
    },
  }

  let output: {
    errors?: { severity: string; formattedMessage?: string; message: string }[]
    contracts?: Record<string, Record<string, {
      evm: { deployedBytecode: { object: string; immutableReferences?: Record<string, { start: number; length: number }[]> } }
    }>>
  }
  try {
    output = JSON.parse(compileFn(JSON.stringify(input), 0))
  } catch (err) {
    return { ok: false, reason: 'compile-error', message: `编译输出无法解析：${(err as Error).message}` }
  }

  const errors = (output.errors ?? []).filter(e => e.severity === 'error')
  if (errors.length) {
    return {
      ok: false,
      reason: 'compile-error',
      message: errors.map(e => e.formattedMessage ?? e.message).join('\n'),
    }
  }

  const contract = output.contracts?.[req.sourceFile]?.[req.contractName]
  if (!contract) {
    const names = Object.keys(output.contracts?.[req.sourceFile] ?? {})
    return {
      ok: false,
      reason: 'no-contract',
      message: `编译输出里没有 ${req.contractName}；可用：${names.join(', ') || '（无）'}`,
    }
  }

  return {
    ok: true,
    bytecode: `0x${contract.evm.deployedBytecode.object}` as `0x${string}`,
    immutableReferences: contract.evm.deployedBytecode.immutableReferences ?? {},
    compilerVersion: actualVersion,
  }
}

// ---------------------------------------------------------------------------
// Worker 消息协议（worker 文件与主线程共用这两个类型）
// ---------------------------------------------------------------------------
export interface WorkerRequest { id: number; request: CompileRequest }
// 注意：这里不能写成 `{id,result:CompileSuccess} | {id,result:CompileFailure}`。
// 那样 TypeScript 会把「带 id 的成功结果」判为不可赋值给联合类型
// （联合的每个分支都要求 result 是**具体**那一种），
// 而 `CompileResult` 本身已经是可判别联合，用它可以正常收窄。
export interface WorkerResponse { id: number; result: CompileResult }
