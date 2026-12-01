import { describe, expect, it, vi, beforeEach } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'

const state = vi.hoisted(() => ({
  result: undefined as any,
  throwError: false,
  calls: 0,
  resolveDelay: 0,
}))

vi.mock('../src/contracts/deployment-verification', async () => {
  const actual = await vi.importActual<any>('../src/contracts/deployment-verification')
  return {
    ...actual,
    verifyDeployment: async () => {
      state.calls++
      if (state.resolveDelay) await new Promise(r => setTimeout(r, state.resolveDelay))
      if (state.throwError) throw new Error('rpc down')
      return state.result
    },
  }
})

// naive-ui 的 NButton 在 jsdom 里渲染 loading/disabled 正常，但为了拿到原始属性直接桩掉。
vi.mock('naive-ui', () => ({
  NButton: (props: any, ctx: any) =>
    h('button', { class: 'nbtn', 'data-loading': String(!!props.loading), 'data-disabled': String(!!props.disabled), onClick: props.onClick }, ctx.slots.default?.()),
}))

import ContractDeployment from '../src/components/ContractDeployment.vue'
import { baselineBlock } from '../src/contracts/deployment-verification'

const ADDR = '0x7fba9BB966189Db8C4fE33B7bf67Bfa24203c6AD' as const

const render = () => mount(defineComponent({ setup() { return () => h(ContractDeployment, { address: ADDR }) } }))
const click = async (w: any) => { await w.find('.nbtn').trigger('click'); await flushPromises() }

beforeEach(() => {
  state.result = undefined
  state.throwError = false
  state.calls = 0
  state.resolveDelay = 0
})

describe('ContractDeployment 部署档案面板', () => {
  it('默认折叠，不主动发起核验（未点按钮则零 RPC）', () => {
    const w = render()
    expect(w.find('details').exists()).toBe(true)
    expect(state.calls).toBe(0)
    w.unmount()
  })

  it('展示基线区块号与哈希，供人工复核', () => {
    const w = render()
    const text = w.text()
    expect(text).toContain(baselineBlock.number.toString())
    expect(text).toContain(baselineBlock.hash)
    w.unmount()
  })

  it('未核验项不得显示成「已核实」——源码版本/权限必须标未核实', () => {
    const w = render()
    const text = w.text()
    expect(text).toContain('源码版本与部署交易')
    expect(text).toContain('未核实')
    expect(text).not.toContain('已核实')
    w.unmount()
  })

  it('match 状态给出「与观测基线一致」', async () => {
    state.result = { status: 'match', blockNumber: 100n, codeHash: '0xabc' }
    const w = render()
    await click(w)
    const status = w.find('[role="status"]')
    expect(status.text()).toContain('与观测基线一致')
    expect(status.text()).toContain('100')
    expect(status.text()).toContain('0xabc')
    w.unmount()
  })

  it('mismatch 状态给出复核提示（不得说成通过）', async () => {
    state.result = { status: 'mismatch', blockNumber: 1n, codeHash: '0xdef' }
    const w = render()
    await click(w)
    const t = w.find('[role="status"]').text()
    expect(t).toContain('不一致')
    expect(t).toContain('复核')
    w.unmount()
  })

  it('每种失败状态都有独立文案，不落到笼统的「查询失败」', async () => {
    const cases: [string, string][] = [
      ['no-code', '没有合约代码'],
      ['wrong-chain', '网络编号'],
      ['baseline-mismatch', '基线区块哈希不一致'],
      ['error', '查询失败'],
      ['unverified', '暂无比对基线'],
    ]
    for (const [status, expected] of cases) {
      state.result = { status }
      const w = render()
      await click(w)
      expect(w.find('[role="status"]').text()).toContain(expected)
      w.unmount()
    }
  })

  it('失败状态不渲染区块号/代码摘要（字段不存在时不能显示 undefined）', async () => {
    state.result = { status: 'error' }
    const w = render()
    await click(w)
    const t = w.find('[role="status"]').text()
    expect(t).not.toContain('undefined')
    expect(t).not.toContain('代码摘要')
    w.unmount()
  })

  it('查询抛异常时折成 error 状态：既要有提示，也不能逃逸成未处理错误', async () => {
    state.throwError = true
    const escaped: unknown[] = []
    const w = mount(defineComponent({ setup() { return () => h(ContractDeployment, { address: ADDR }) } }), {
      global: { config: { errorHandler: (e) => { escaped.push(e) } } },
    })
    await click(w)
    // 光断言「组件还在」是假覆盖：没有 catch 时控件照样在，异常只是变成游离的错误。
    // 真正的判据是 result 被填上 —— 否则用户点完按钮什么都没有。
    const status = w.find('[role="status"]')
    expect(status.exists()).toBe(true)
    expect(status.text()).toContain('查询失败')
    expect(escaped).toHaveLength(0)
    w.unmount()
  })

  it('请求进行中按钮禁用，重复点击不叠加请求', async () => {
    state.result = { status: 'match', blockNumber: 1n, codeHash: '0x1' }
    state.resolveDelay = 30
    const w = render()
    const btn = w.find('.nbtn')
    await btn.trigger('click')
    await w.vm.$nextTick()
    expect(w.find('.nbtn').attributes('data-loading')).toBe('true')
    await w.find('.nbtn').trigger('click')
    // resolveDelay=30 是真实定时器，flushPromises 不会等它；等到真正返回后再断言。
    await new Promise(r => setTimeout(r, 80))
    await flushPromises()
    expect(state.calls).toBe(1)
    expect(w.find('.nbtn').attributes('data-loading')).toBe('false')
    w.unmount()
  })

  it('能力边界声明存在：不证明源码对应关系/安全性', () => {
    const w = render()
    expect(w.text()).toContain('不证明源码对应关系')
    w.unmount()
  })
})
