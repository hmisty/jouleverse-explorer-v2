import { describe, expect, it, vi, beforeEach } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'

// PinPanel 的纯逻辑已经抽到 utils/pin-panel.ts 并由 pin-panel-logic.spec.ts 覆盖
// （40 条）。本文件只测「组件编排」部分——这些是抽出后仍然留在 <script setup> 里的：
//   · 有 pins 才渲染、没有 pins 不显示空面板
//   · 加载中/加载后按钮文案与禁用
//   · cond 为真/假时显示 then/else，error 时显示错误且遮住 cond
//   · 一次 load 只发一轮 multicall（波次聚合真的聚合了）

const state = vi.hoisted(() => ({
  multicallCalls: [] as any[][],
  responses: [] as any[],
}))

vi.mock('@wagmi/core', () => ({
  getPublicClient: () => ({
    multicall: async ({ contracts }: any) => {
      state.multicallCalls.push(contracts)
      return contracts.map((_c: any, i: number) => state.responses[i] ?? { status: 'success', result: 0n })
    },
  }),
}))

vi.mock('../src/stores/wallet', () => ({ config: {} }))

import PinPanel from '../src/components/PinPanel.vue'
import type { ToolboxContract } from '../src/contracts/toolbox'

const makeContract = (pins: any[]): ToolboxContract =>
  ({
    key: 'probe',
    name: 'Probe',
    tag: 'probe',
    icon: '🧪',
    address: '0x0000000000000000000000000000000000000001',
    abi: [{ name: 'total', inputs: [], outputs: [{ type: 'uint256' }] }],
    category: 'eco',
    pins,
  }) as unknown as ToolboxContract

const render = (pins: any[]) =>
  mount(defineComponent({ setup() { return () => h(PinPanel, { contract: makeContract(pins) }) } }))

beforeEach(() => {
  state.multicallCalls = []
  state.responses = []
})

describe('PinPanel 渲染与编排', () => {
  it('无 pins 时不渲染面板，也不发任何 RPC', async () => {
    const w = render([])
    await flushPromises()
    expect(w.find('.pin-panel').exists()).toBe(false)
    expect(state.multicallCalls).toHaveLength(0)
    w.unmount()
  })

  it('pins 为空数组同样不渲染（不是只判 undefined）', async () => {
    const w = render([])
    await flushPromises()
    expect(w.find('.pin-grid').exists()).toBe(false)
    w.unmount()
  })

  it('渲染每个 pin 的 label 与 annotation', async () => {
    state.responses = [{ status: 'success', result: 7n }]
    const w = render([{ label: '总数', fn: 'total', annotation: '已创建数量', format: 'number' }])
    await flushPromises()
    expect(w.text()).toContain('总数')
    expect(w.text()).toContain('已创建数量')
    w.unmount()
  })

  it('format 生效：number 带千分位（走 fmtValue）', async () => {
    state.responses = [{ status: 'success', result: 1234567n }]
    const w = render([{ label: '总数', fn: 'total', format: 'number' }])
    await flushPromises()
    expect(w.find('.pin-value').text()).toBe('1,234,567')
    w.unmount()
  })

  it('cond 为真显示 then、为假显示 else（两个方向都测，避免只测一个分支）', async () => {
    state.responses = [{ status: 'success', result: 1n }]
    const yes = render([{ label: '状态', fn: 'total', cond: { expr: '$v == 1', then: '🟢 活跃', else: '⚪ 结束' } }])
    await flushPromises()
    expect(yes.find('.pin-value').text()).toBe('🟢 活跃')
    expect(yes.find('.pin-cond').classes()).toContain('ok')

    state.responses = [{ status: 'success', result: 0n }]
    const no = render([{ label: '状态', fn: 'total', cond: { expr: '$v == 1', then: '🟢 活跃', else: '⚪ 结束' } }])
    await flushPromises()
    expect(no.find('.pin-value').text()).toBe('⚪ 结束')
    expect(no.find('.pin-cond').classes()).toContain('no')
    yes.unmount()
    no.unmount()
  })

  it('调用失败时显示错误文本，且不显示 cond 的 then/else（失败不能伪装成状态）', async () => {
    state.responses = [{ status: 'failure', error: new Error('x') }]
    const w = render([{ label: '状态', fn: 'total', cond: { expr: '$v == 1', then: '🟢 活跃', else: '⚪ 结束' } }])
    await flushPromises()
    expect(w.find('.pin-error').exists()).toBe(true)
    expect(w.text()).not.toContain('🟢 活跃')
    expect(w.text()).not.toContain('⚪ 结束')
    w.unmount()
  })

  it('互不依赖的多个 fn pin 聚合成一次 multicall（不是每个 pin 一次）', async () => {
    state.responses = [
      { status: 'success', result: 1n },
      { status: 'success', result: 2n },
      { status: 'success', result: 3n },
    ]
    const w = render([
      { label: 'a', fn: 'total', format: 'number' },
      { label: 'b', fn: 'total', format: 'number' },
      { label: 'c', fn: 'total', format: 'number' },
    ])
    await flushPromises()
    expect(state.multicallCalls).toHaveLength(1)
    expect(state.multicallCalls[0]).toHaveLength(3)
    w.unmount()
  })

  it('有依赖的 pin 必须分波次：依赖方等被依赖方算完再发', async () => {
    // b 依赖 a：不能把 a、b 塞进同一次 multicall（b 的入参此时还不存在）
    state.responses = [
      { status: 'success', result: 5n }, // a
      { status: 'success', result: 9n }, // b
    ]
    const w = render([
      { label: 'a', fn: 'total', format: 'number' },
      { label: 'b', fn: 'total', args: ['$a + 1'], format: 'number' },
    ])
    await flushPromises()
    expect(state.multicallCalls).toHaveLength(2)
    expect(state.multicallCalls[0]).toHaveLength(1)
    expect(state.multicallCalls[1]).toHaveLength(1)
    w.unmount()
  })

  it('加载后显示更新时间，加载中按钮禁用且文案为「读取中…」', async () => {
    let release: (v?: any) => void = () => {}
    const gate = new Promise(r => { release = r })
    state.responses = [{ status: 'success', result: 1n }]

    const w = mount(defineComponent({ setup() { return () => h(PinPanel, { contract: makeContract([{ label: 'a', fn: 'total' }]) }) } }))
    // onMounted 里的 load() 已启动，此时在读
    await w.vm.$nextTick()
    const btn = w.find('.pin-refresh')
    expect(btn.attributes('disabled')).toBeDefined()
    await release()
    await gate
    await flushPromises()
    expect(w.find('.pin-refresh').attributes('disabled')).toBeUndefined()
    expect(w.find('.pin-updated').exists()).toBe(true)
    w.unmount()
  })

  it('未定义的引用导致该 pin 报错，但不影响其它 pin 渲染（一个坏表达式不拖垮整块面板）', async () => {
    state.responses = [
      { status: 'success', result: 3n },
      { status: 'success', result: 4n },
    ]
    const w = render([
      { label: '好的', fn: 'total', format: 'number' },
      { label: '坏的', expr: '$不存在 + 1' },
    ])
    await flushPromises()
    const items = w.findAll('.pin-item')
    expect(items).toHaveLength(2)
    expect(w.text()).toContain('未定义的引用')
    expect(items[0]!.text()).toContain('3')
    w.unmount()
  })
})
