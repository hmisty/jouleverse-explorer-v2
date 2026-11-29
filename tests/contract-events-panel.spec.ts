import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

/**
 * 事件面板视图用例。
 *
 * 关键约束：**面板必须按块号区间查询，不得扫全链**。
 * 所以这里不是「mock 一下 RPC 看有没有渲染」，而是拿 RPC 入参当断言对象——
 * 若谁把 fromBlock 改成 0n 或去掉上限，用例立刻红。
 */

const getBlockNumber = vi.fn()
const getLogs = vi.fn()

vi.mock('../src/config/client', () => ({
  publicClient: {
    getBlockNumber: (...a: unknown[]) => getBlockNumber(...a),
    getLogs: (...a: unknown[]) => getLogs(...a),
  },
  wsPublicClient: {},
}))

const watchContractEvent = vi.fn()
vi.mock('viem/actions', () => ({
  watchContractEvent: (...a: unknown[]) => watchContractEvent(...a),
}))

const { default: ContractEventsPanel } = await import('../src/components/ContractEventsPanel.vue')
const { makeContract, transferLog } = await import('./fixtures/event-fixtures')

const mounted: ReturnType<typeof mount>[] = []
afterEach(() => {
  mounted.splice(0).forEach(w => w.unmount())
  getBlockNumber.mockReset()
  getLogs.mockReset()
  watchContractEvent.mockReset()
})

function render() {
  const w = mount(ContractEventsPanel, { props: { contract: makeContract() } })
  mounted.push(w)
  return w
}

describe('事件面板 — 查询范围', () => {
  beforeEach(() => {
    getBlockNumber.mockResolvedValue(1000n)
    getLogs.mockResolvedValue([])
  })

  it('缺省「最近 50 块」→ getLogs 收到 951..1000，非法全链扫描', async () => {
    const w = render()
    await w.get('button.primary').trigger('click')
    await flushPromises()
    expect(getLogs).toHaveBeenCalledTimes(1)
    const arg = getLogs.mock.calls[0]![0] as { fromBlock: bigint; toBlock: bigint; address: string }
    expect(arg.fromBlock).toBe(951n)
    expect(arg.toBlock).toBe(1000n)
    expect(arg.address).toBe(makeContract().address)
  })

  it('超过单次上限直接在本地拒绝，根本不发 RPC', async () => {
    const w = render()
    await w.get('input[aria-label="块数或起始块号"]').setValue('999999')
    await w.get('button.primary').trigger('click')
    await flushPromises()
    expect(getLogs).not.toHaveBeenCalled()
    expect(w.text()).toContain('单次最多查')
  })

  it('起始块号高于最新高度 → 本地拒绝，不发 RPC（不是查了返回空）', async () => {
    const w = render()
    await w.get('select[aria-label="查询范围口径"]').setValue('from-block')
    await w.get('input[aria-label="块数或起始块号"]').setValue('2000')
    await w.get('button.primary').trigger('click')
    await flushPromises()
    expect(getLogs).not.toHaveBeenCalled()
    expect(w.text()).toContain('高于最新高度')
  })

  it('读最新块高失败时不发 getLogs，给出可读提示', async () => {
    getBlockNumber.mockRejectedValue(new Error('boom'))
    const w = render()
    await w.get('button.primary').trigger('click')
    await flushPromises()
    expect(getLogs).not.toHaveBeenCalled()
    expect(w.text()).toContain('读取最新块高失败')
  })
})

describe('事件面板 — 结果呈现', () => {
  beforeEach(() => { getBlockNumber.mockResolvedValue(1000n) })

  it('解出的事件按新→旧渲染，并给出事件计数', async () => {
    getLogs.mockResolvedValue([
      transferLog(998n, '0x1111111111111111111111111111111111111111', '0x2222222222222222222222222222222222222222', 1n),
      transferLog(1000n, '0x3333333333333333333333333333333333333333', '0x4444444444444444444444444444444444444444', 2n),
    ])
    const w = render()
    await w.get('button.primary').trigger('click')
    await flushPromises()
    const items = w.findAll('.ev-item')
    expect(items).toHaveLength(2)
    expect(items[0]!.text()).toContain('#1000')
    expect(items[1]!.text()).toContain('#998')
    expect(w.text()).toContain('共 2 条')
    expect(w.get('.ev-chip').text()).toContain('Transfer')
  })

  it('解不出的事件保留原始 data，不隐藏、不假装解出', async () => {
    const log = transferLog(999n, '0x1111111111111111111111111111111111111111', '0x2222222222222222222222222222222222222222', 5n)
    getLogs.mockResolvedValue([{ ...log, data: '0x1234' }])
    const w = render()
    await w.get('button.primary').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('未知事件')
    expect(w.text()).toContain('原始数据')
    expect(w.text()).toContain('0x1234')
  })

  it('区间内无事件时说明「不是出错，是没命中」', async () => {
    getLogs.mockResolvedValue([])
    const w = render()
    await w.get('button.primary').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('该区间内没有事件')
    expect(w.findAll('.ev-item')).toHaveLength(0)
  })

  it('getLogs 抛错时显示失败原因，不吞错', async () => {
    getLogs.mockRejectedValue({ shortMessage: 'requested block range too large' })
    const w = render()
    await w.get('button.primary').trigger('click')
    await flushPromises()
    expect(w.text()).toContain('requested block range too large')
  })
})

describe('事件面板 — 实时订阅', () => {
  beforeEach(() => { getBlockNumber.mockResolvedValue(1000n) })

  it('点订阅才建立 WS 监听，且传的是当前合约地址与 ABI', async () => {
    watchContractEvent.mockReturnValue(() => {})
    const w = render()
    expect(watchContractEvent).not.toHaveBeenCalled()
    await w.get('button:not(.primary)').trigger('click')
    expect(watchContractEvent).toHaveBeenCalledTimes(1)
    const arg = watchContractEvent.mock.calls[0]![1] as { address: string }
    expect(arg.address).toBe(makeContract().address)
  })

  it('订阅推来的事件插到列表最前；同一条日志重复推送不重复计数', async () => {
    let onLogs: ((logs: unknown[]) => void) | null = null
    watchContractEvent.mockImplementation((_c: unknown, opts: { onLogs: typeof onLogs }) => {
      onLogs = opts.onLogs
      return () => {}
    })
    getLogs.mockResolvedValue([])
    const w = render()
    await w.get('button:not(.primary)').trigger('click')
    const log = transferLog(1001n, '0x1111111111111111111111111111111111111111', '0x2222222222222222222222222222222222222222', 7n)
    onLogs!([log])
    await flushPromises()
    expect(w.findAll('.ev-item')).toHaveLength(1)
    // 重组/重连导致的同一日志重复推送
    onLogs!([log])
    await flushPromises()
    expect(w.findAll('.ev-item')).toHaveLength(1)
  })

  it('再次点击停止订阅并调用取消函数', async () => {
    const stop = vi.fn()
    watchContractEvent.mockReturnValue(stop)
    const w = render()
    const btn = w.get('button:not(.primary)')
    await btn.trigger('click')
    expect(w.text()).toContain('停止实时')
    await w.get('button:not(.primary)').trigger('click')
    expect(stop).toHaveBeenCalled()
    expect(w.text()).toContain('已停止')
  })

  it('组件卸载时自动退订（否则路由切走后 WS 还在收日志）', async () => {
    const stop = vi.fn()
    watchContractEvent.mockReturnValue(stop)
    const w = render()
    await w.get('button:not(.primary)').trigger('click')
    w.unmount()
    mounted.splice(0).forEach(x => x.unmount())
    expect(stop).toHaveBeenCalled()
  })
})
