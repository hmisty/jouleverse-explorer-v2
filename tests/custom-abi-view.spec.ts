import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'

/**
 * 自定义 ABI 交互页的视图用例。
 *
 * 重点不是「页面能渲染」，而是三条安全边界：
 * 1. ABI 不合法 → 报错且**不出现函数列表**（不能让人对着错误选择器发交易）
 * 2. 参数不合法 → **绝不发 RPC**（本地拦住，不是靠节点报错）
 * 3. 写入函数**没有暴露发送按钮**（当前版本只做查询 + calldata）
 */

const readContract = vi.fn()

vi.mock('../src/config/client', () => ({
  publicClient: { readContract: (...a: unknown[]) => readContract(...a) },
  wsPublicClient: {},
}))
vi.mock('@wagmi/core', () => ({ getPublicClient: () => ({ readContract: (...a: unknown[]) => readContract(...a) }) }))
vi.mock('wagmi/actions', () => ({ writeContract: vi.fn(), waitForTransactionReceipt: vi.fn() }))
vi.mock('../src/stores/wallet', () => ({
  config: {},
  useWalletStore: () => ({ isConnected: false }),
}))

const { default: CustomAbi } = await import('../src/views/CustomAbi.vue')

const ADDR = '0x' + '11'.repeat(20)

const ABI_JSON = JSON.stringify([
  { type: 'function', name: 'balanceOf', inputs: [{ name: 'owner', type: 'address' }], outputs: [{ name: '', type: 'uint256' }], stateMutability: 'view' },
  { type: 'function', name: 'transfer', inputs: [{ name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }], outputs: [{ name: '', type: 'bool' }], stateMutability: 'nonpayable' },
  { type: 'event', name: 'Transfer', inputs: [] },
])

const mounted: ReturnType<typeof mount>[] = []
afterEach(() => { mounted.splice(0).forEach(w => w.unmount()) })

async function render() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
  })
  await router.push('/tools/custom')
  const w = mount(CustomAbi, { global: { plugins: [router] } })
  mounted.push(w)
  return w
}

async function loadAbi(w: Awaited<ReturnType<typeof render>>, abi = ABI_JSON) {
  await w.get('textarea[aria-label="ABI JSON"]').setValue(abi)
  const btns = w.findAll('button').filter(b => b.text() === '解析 ABI')
  await btns[0]!.trigger('click')
  await flushPromises()
}

beforeEach(() => { readContract.mockReset() })

describe('ABI 解析', () => {
  it('合法 ABI → 显示函数数量与被跳过的非函数条目', async () => {
    const w = await render()
    await loadAbi(w)
    expect(w.text()).toContain('解析出 2 个函数')
    expect(w.text()).toContain('跳过 1 条非函数条目')
    // 查询与写入分区各自出现对应函数
    expect(w.text()).toContain('balanceOf')
    expect(w.text()).toContain('transfer')
  })

  it('非法 ABI → 报错且不渲染任何函数（防止对着错选择器发交易）', async () => {
    const w = await render()
    await loadAbi(w, '{not json')
    expect(w.text()).toContain('不是合法 JSON')
    expect(w.text()).not.toContain('balanceOf')
    // 「选择函数」区块整体不出现
    expect(w.text()).not.toContain('选择函数')
  })

  it('空数组 → 明确拒绝', async () => {
    const w = await render()
    await loadAbi(w, '[]')
    expect(w.text()).toContain('ABI 数组为空')
  })
})

describe('参数校验与 RPC 边界', () => {
  it('地址非法时点查询：本地拦住，不发 RPC', async () => {
    const w = await render()
    await loadAbi(w)
    await w.get('input[aria-label="合约地址"]').setValue('0x123')
    await w.findAll('button').find(b => b.text() === 'balanceOf')!.trigger('click')
    await w.findAll('button').find(b => b.text() === '查询')!.trigger('click')
    await flushPromises()
    expect(readContract).not.toHaveBeenCalled()
    expect(w.text()).toContain('合约地址格式不正确')
  })

  it('参数非法时本地拦住，不发 RPC', async () => {
    const w = await render()
    await loadAbi(w)
    await w.get('input[aria-label="合约地址"]').setValue(ADDR)
    await w.findAll('button').find(b => b.text() === 'balanceOf')!.trigger('click')
    await w.get('#arg-0').setValue('not-an-address')
    await w.findAll('button').find(b => b.text() === '查询')!.trigger('click')
    await flushPromises()
    expect(readContract).not.toHaveBeenCalled()
    expect(w.text()).toContain('地址应为 0x + 40 位十六进制')
  })

  it('全部合法才发 RPC，且带上正确的 address / functionName / args', async () => {
    readContract.mockResolvedValue(12345n)
    const w = await render()
    await loadAbi(w)
    await w.get('input[aria-label="合约地址"]').setValue(ADDR)
    await w.findAll('button').find(b => b.text() === 'balanceOf')!.trigger('click')
    await w.get('#arg-0').setValue(ADDR)
    await w.findAll('button').find(b => b.text() === '查询')!.trigger('click')
    await flushPromises()
    expect(readContract).toHaveBeenCalledTimes(1)
    const arg = readContract.mock.calls[0]![0] as { address: string; functionName: string; args: unknown[] }
    expect(arg.address).toBe(ADDR)
    expect(arg.functionName).toBe('balanceOf')
    expect(arg.args).toEqual([ADDR])
    // bigint 结果转十进制字符串展示
    expect(w.text()).toContain('12345')
  })

  it('RPC 抛错时展示原因，不吞错', async () => {
    readContract.mockRejectedValue({ shortMessage: 'execution reverted: nope' })
    const w = await render()
    await loadAbi(w)
    await w.get('input[aria-label="合约地址"]').setValue(ADDR)
    await w.findAll('button').find(b => b.text() === 'balanceOf')!.trigger('click')
    await w.get('#arg-0').setValue(ADDR)
    await w.findAll('button').find(b => b.text() === '查询')!.trigger('click')
    await flushPromises()
    expect(w.text()).toContain('execution reverted: nope')
  })
})

describe('calldata 生成', () => {
  it('生成后展示、含正确选择器，且不发 RPC', async () => {
    const w = await render()
    await loadAbi(w)
    await w.findAll('button').find(b => b.text() === 'transfer')!.trigger('click')
    await w.get('#arg-0').setValue(ADDR)
    await w.get('#arg-1').setValue('1000')
    await w.findAll('button').find(b => b.text() === '生成 calldata')!.trigger('click')
    await flushPromises()
    expect(w.text()).toContain('0xa9059cbb')
    expect(readContract).not.toHaveBeenCalled()
  })

  it('calldata 不需要合约地址就能生成（离线可用）', async () => {
    const w = await render()
    await loadAbi(w)
    await w.findAll('button').find(b => b.text() === 'transfer')!.trigger('click')
    await w.get('#arg-0').setValue(ADDR)
    await w.get('#arg-1').setValue('1')
    await w.findAll('button').find(b => b.text() === '生成 calldata')!.trigger('click')
    await flushPromises()
    // 没填地址也应生成成功，不因缺地址而报错
    expect(w.text()).toContain('calldata')
    expect(w.text()).not.toContain('请先填合约地址')
  })

  it('参数非法时不出 calldata 区块（选择器本身作为签名信息常驻，不能拿它当判据）', async () => {
    const w = await render()
    await loadAbi(w)
    await w.findAll('button').find(b => b.text() === 'transfer')!.trigger('click')
    await w.get('#arg-0').setValue('bad')
    await w.get('#arg-1').setValue('1')
    await w.findAll('button').find(b => b.text() === '生成 calldata')!.trigger('click')
    await flushPromises()
    // 选择器 0xa9059cbb 在「选择器」那一行始终显示，所以只能判 calldata 代码块有没有出现
    expect(w.find('pre.pre').exists()).toBe(false)
    expect(w.text()).toContain('地址应为 0x + 40 位十六进制')
  })
})

describe('写入函数不暴露发送入口', () => {
  it('页面上没有「发送交易」按钮（只有查询与生成 calldata）', async () => {
    const w = await render()
    await loadAbi(w)
    await w.findAll('button').find(b => b.text().startsWith('transfer'))!.trigger('click')
    await flushPromises()
    const labels = w.findAll('button').map(b => b.text())
    expect(labels.some(l => l.includes('发送交易'))).toBe(false)
    expect(labels.some(l => l.includes('生成 calldata'))).toBe(true)
  })
})
