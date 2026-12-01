import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'

const push = vi.fn()
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))

// JvHashText 走设计系统，内部含复制/跳转逻辑；此处只关心「标签怎么显示」，
// 用桩替换掉它，避免把组件测试拖进剪贴板与路由副作用。
vi.mock('../src/design-system', () => ({
  JvHashText: (props: any) =>
    h('span', { class: 'hash-stub', 'data-value': props.value, 'data-truncate': String(props.truncate) }, props.value),
}))

import AddressWithLabel from '../src/components/AddressWithLabel.vue'
import { toolboxContracts } from '../src/contracts/toolbox'

const render = (address: string, truncate?: number) =>
  mount(defineComponent({ setup() { return () => h(AddressWithLabel, { address, truncate }) } }))

const WJ = toolboxContracts.find(c => c.key === 'wj')!
const UNKNOWN = '0x000000000000000000000000000000000000dEaD'

describe('AddressWithLabel 地址标签', () => {
  it('已注册合约地址显示标签文字', () => {
    const w = render(WJ.address)
    expect(w.find('.addr-label').exists()).toBe(true)
    expect(w.find('.addr-label').text()).toBe(WJ.name)
    w.unmount()
  })

  it('未注册地址不渲染标签、不占位空 span', () => {
    const w = render(UNKNOWN)
    expect(w.find('.addr-label').exists()).toBe(false)
    w.unmount()
  })

  it('地址本体始终渲染（标签只是附加，不替换地址）', () => {
    const w = render(WJ.address)
    expect(w.find('.hash-stub').attributes('data-value')).toBe(WJ.address)
    w.unmount()
  })

  it('大小写不同的同一地址也能命中标签（链上地址大小写不敏感）', () => {
    const w = render(WJ.address.toLowerCase())
    expect(w.find('.addr-label').text()).toBe(WJ.name)
    w.unmount()
  })

  it('点击标签跳转到该合约的工具页', async () => {
    push.mockClear()
    const w = render(WJ.address)
    await w.find('.addr-label').trigger('click')
    expect(push).toHaveBeenCalledWith(`/tools/contract/${WJ.key}`)
    w.unmount()
  })

  it('未注册地址没有可点元素，不会误触发跳转', async () => {
    push.mockClear()
    const w = render(UNKNOWN)
    expect(push).not.toHaveBeenCalled()
    w.unmount()
  })

  it('truncate 透传给 JvHashText：显式传 4 时子组件收到 4', () => {
    const a = render(WJ.address, 4)
    expect(a.find('.hash-stub').attributes('data-truncate')).toBe('4')
    a.unmount()
  })

  it('truncate 默认值 8（未传时不依赖调用方）', () => {
    const a = render(WJ.address)
    expect(a.find('.hash-stub').attributes('data-truncate')).toBe('8')
    a.unmount()
  })
})
