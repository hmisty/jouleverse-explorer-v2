// solc 编译 Worker（P5-7）
//
// 独立文件而不是内联 `new Worker(new URL(...), {type:'module'})` 的写法，
// 是为了让 vitest 能直接对 src/utils/solc-compile.ts 做单元测试（不涉及 Worker），
// 而 Worker 只负责「把消息转给编译函数」这一层，逻辑尽量薄。
import { compileInBrowser, type CompileResult, type WorkerRequest, type WorkerResponse } from '../utils/solc-compile'

self.addEventListener('message', async (event: MessageEvent<WorkerRequest>) => {
  const { id, request } = event.data
  let result: CompileResult
  try {
    // base 传 './'：Worker 里相对路径以站点根为准，soljson 放在 public/solc/
    result = await compileInBrowser(request, './')
  } catch (err) {
    result = { ok: false, reason: 'compile-error', message: `Worker 异常：${(err as Error).message}` }
  }
  const response: WorkerResponse = { id, result }
  self.postMessage(response)
})
