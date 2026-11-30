import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { SolcWorkerClient, type WorkerLike } from '../src/utils/solc-worker-client'
import { soljsonUrl, availableSolcVersions, type WorkerResponse } from '../src/utils/solc-compile'

/** 可控的假 Worker：手动决定何时「编译完成」。 */
function makeFakeWorker() {
  const handlers: ((e: MessageEvent<WorkerResponse>) => void)[] = []
  const posted: { id: number; request: { contractName: string } }[] = []
  const worker: WorkerLike = {
    postMessage: msg => { posted.push(msg as never) },
    addEventListener: (_t, h) => { handlers.push(h) },
    removeEventListener: (_t, h) => {
      const i = handlers.indexOf(h)
      if (i >= 0) handlers.splice(i, 1)
    },
    terminate: vi.fn(),
  }
  const reply = (id: number, result: WorkerResponse['result']) => {
    for (const h of [...handlers]) h({ data: { id, result } } as MessageEvent<WorkerResponse>)
  }
  return { worker, posted, reply, handlers }
}

describe('SolcWorkerClient', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('把响应按 id 回给对应的调用', async () => {
    const { worker, posted, reply } = makeFakeWorker()
    const client = new SolcWorkerClient(worker)
    const p = client.compile({ source: 'x', sourceFile: 'a.sol', contractName: 'A', solcVersion: '0.8.0' })
    // 队列让派发延后一个微任务（这是有意的：保证串行），先让它跑完
    await vi.advanceTimersByTimeAsync(0)
    expect(posted).toHaveLength(1)
    reply(posted[0].id, { ok: true, bytecode: '0xabc', immutableReferences: {}, compilerVersion: '0.8.0+x' })
    await expect(p).resolves.toMatchObject({ ok: true, bytecode: '0xabc' })
  })

  // 🔴 队列语义：并发调用必须串行，且第二个任务要等第一个结束。
  // 如果实现改成直接 postMessage，两个任务会在同一个 emscripten 实例上交叉执行。
  it('并发调用被串行化：第二个任务在第一个结束前不会被派发', async () => {
    const { worker, posted, reply } = makeFakeWorker()
    const client = new SolcWorkerClient(worker)
    const p1 = client.compile({ source: 'a', sourceFile: 'a.sol', contractName: 'A', solcVersion: '0.8.0' })
    const p2 = client.compile({ source: 'b', sourceFile: 'b.sol', contractName: 'B', solcVersion: '0.8.0' })
    await vi.advanceTimersByTimeAsync(0)

    expect(posted).toHaveLength(1) // 只派发了第一个
    reply(posted[0].id, { ok: true, bytecode: '0x1', immutableReferences: {}, compilerVersion: '0.8.0' })
    await p1
    // 让微任务跑完，第二个才出队
    await vi.advanceTimersByTimeAsync(0)
    expect(posted).toHaveLength(2)

    reply(posted[1].id, { ok: true, bytecode: '0x2', immutableReferences: {}, compilerVersion: '0.8.0' })
    await expect(p2).resolves.toMatchObject({ bytecode: '0x2' })
  })

  it('上一个任务失败不会卡死队列', async () => {
    const { worker, posted, reply } = makeFakeWorker()
    const client = new SolcWorkerClient(worker)
    const p1 = client.compile({ source: 'a', sourceFile: 'a.sol', contractName: 'A', solcVersion: '0.8.0' })
    const p2 = client.compile({ source: 'b', sourceFile: 'b.sol', contractName: 'B', solcVersion: '0.8.0' })
    await vi.advanceTimersByTimeAsync(0)

    reply(posted[0].id, { ok: false, reason: 'compile-error', message: 'boom' })
    await expect(p1).resolves.toMatchObject({ ok: false, reason: 'compile-error' })
    await vi.advanceTimersByTimeAsync(0)
    expect(posted).toHaveLength(2)
    reply(posted[1].id, { ok: true, bytecode: '0x2', immutableReferences: {}, compilerVersion: '0.8.0' })
    await expect(p2).resolves.toMatchObject({ ok: true })
  })

  it('超时后返回可读错误，并清掉挂起项', async () => {
    const { worker, posted, reply } = makeFakeWorker()
    const client = new SolcWorkerClient(worker, 5_000)
    const p = client.compile({ source: 'a', sourceFile: 'a.sol', contractName: 'A', solcVersion: '0.8.0' })
    await vi.advanceTimersByTimeAsync(5_000)
    await expect(p).resolves.toMatchObject({ ok: false, message: expect.stringContaining('超时') })
    // 🔴 顺序要紧：必须在**发迟到响应之前**断言。
    // 迟到响应走的是 onMessage，那里也会 pending.delete(id)——
    // 先发响应再断言，等于让「正常路径」替「超时路径」把泄漏擦干净，测试永远绿。
    expect(client.pendingCount).toBe(0)
    // 迟到的响应不应抛错（此时已无挂起项，应当被安静丢弃）
    expect(() => reply(posted[0].id, { ok: true, bytecode: '0x1', immutableReferences: {}, compilerVersion: '0.8.0' })).not.toThrow()
    expect(client.pendingCount).toBe(0)
  })

  it('正常完成后不残留挂起项', async () => {
    const { worker, posted, reply } = makeFakeWorker()
    const client = new SolcWorkerClient(worker)
    const p = client.compile({ source: 'a', sourceFile: 'a.sol', contractName: 'A', solcVersion: '0.8.0' })
    await vi.advanceTimersByTimeAsync(0)
    expect(client.pendingCount).toBe(1)
    reply(posted[0].id, { ok: true, bytecode: '0x1', immutableReferences: {}, compilerVersion: '0.8.0' })
    await p
    expect(client.pendingCount).toBe(0)
  })

  it('destroy 后清空挂起并移除监听', async () => {
    const { worker } = makeFakeWorker()
    const client = new SolcWorkerClient(worker)
    void client.compile({ source: 'a', sourceFile: 'a.sol', contractName: 'A', solcVersion: '0.8.0' })
    await vi.advanceTimersByTimeAsync(0)
    client.destroy()
    expect(worker.terminate).toHaveBeenCalled()
    expect(client.pendingCount).toBe(0)
  })
})

describe('soljsonUrl', () => {
  it('已知版本映射到官方文件名', () => {
    expect(soljsonUrl('0.8.7')).toBe('./solc/soljson-v0.8.7+commit.e28d00a7.js')
  })

  it('尊重 base 前缀', () => {
    expect(soljsonUrl('0.8.0', '/app/')).toBe('/app/solc/soljson-v0.8.0+commit.c7dfd78e.js')
  })

  // genesis 用 0.4.18：没有 soljson，必须明确返回 null，而不是拼出一个 404 的路径
  it('未知版本返回 null（不拼出不存在的路径）', () => {
    expect(soljsonUrl('0.4.18')).toBeNull()
    expect(soljsonUrl('0.9.9')).toBeNull()
  })

  it('可用版本列表与 manifest 里除 genesis 外的版本一致', () => {
    expect([...availableSolcVersions]).toEqual(['0.5.16', '0.5.17', '0.8.0', '0.8.7', '0.8.20'])
  })
})
