// Worker 客户端（P5-7）
//
// 把「创建 Worker / 派发任务 / 等响应 / 超时」这一段隔开，好处有二：
// 1. 组件里不出现 new Worker，测试可以用假的 worker 对象注入；
// 2. 超时与销毁策略集中一处，避免每次调用都新建一个 25MB 编译器实例。

import type { CompileRequest, CompileResult, WorkerRequest, WorkerResponse } from './solc-compile'

export interface WorkerLike {
  postMessage: (msg: WorkerRequest) => void
  addEventListener: (type: 'message', handler: (e: MessageEvent<WorkerResponse>) => void) => void
  removeEventListener: (type: 'message', handler: (e: MessageEvent<WorkerResponse>) => void) => void
  terminate: () => void
}

const DEFAULT_TIMEOUT_MS = 120_000

/**
 * 单个 Worker 上串行执行编译任务。
 *
 * 为什么串行：solc 的实例是有状态的 emscripten 模块，并发 compile 会互相踩内存。
 * 队列化比并行安全，而且用户本来也不会同时点两个「验证」。
 */
export class SolcWorkerClient {
  private worker: WorkerLike
  private nextId = 1
  private pending = new Map<number, {
    resolve: (result: CompileResult) => void
    timer: ReturnType<typeof setTimeout>
  }>()
  private queue: Promise<unknown> = Promise.resolve()
  private onMessage = (event: MessageEvent<WorkerResponse>) => {
    const { id } = event.data
    const entry = this.pending.get(id)
    if (!entry) return
    this.pending.delete(id)
    clearTimeout(entry.timer)
    entry.resolve(event.data.result)
  }

  private timeoutMs: number

  constructor(worker: WorkerLike, timeoutMs = DEFAULT_TIMEOUT_MS) {
    this.worker = worker
    this.timeoutMs = timeoutMs
    this.worker.addEventListener('message', this.onMessage)
  }

  /**
   * 当前挂起（已派发、未收响应也未超时）的任务数。
   *
   * 暴露这个数是刻意的：超时分支最容易写成「resolve 了但忘了从 map 里删」，
   * 那种泄漏不影响功能、只能靠内存慢慢涨才发现。
   * 有它就能在测试里直接断言，而不是等线上 OOM。
   */
  get pendingCount(): number {
    return this.pending.size
  }

  /** 排队编译；同一实例上的多次调用按顺序执行。 */
  compile(request: CompileRequest): Promise<CompileResult> {
    const run = () => this.dispatch(request)
    // 无论上一个成功还是失败，队列都要继续
    const result = this.queue.then(run, run)
    this.queue = result.catch(() => undefined)
    return result
  }

  private dispatch(request: CompileRequest): Promise<CompileResult> {
    const id = this.nextId++
    return new Promise<CompileResult>(resolve => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        resolve({
          ok: false,
          reason: 'compile-error',
          message: `编译超时（${Math.round(this.timeoutMs / 1000)} 秒）。合约较大或浏览器内存不足时可重试。`,
        })
      }, this.timeoutMs)

      this.pending.set(id, { resolve, timer })
      this.worker.postMessage({ id, request })
    })
  }

  destroy() {
    for (const [, entry] of this.pending) clearTimeout(entry.timer)
    this.pending.clear()
    this.worker.removeEventListener('message', this.onMessage)
    this.worker.terminate()
  }
}
