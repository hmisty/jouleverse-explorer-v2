import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createRouter, createMemoryHistory } from 'vue-router'

/**
 * App.vue 顶部网络徽标的视图层用例。
 *
 * 为什么需要它：`chain-label.spec.ts` 只能证明「映射函数对」，证明不了
 * 「App.vue 真的用了这个映射」。这两件事在 2026-09 的 `route-gap.spec.ts`
 * 上已经吃过一次教训——判据写对了但没接线，测试全绿，功能不存在。
 *
 * 布局：App.vue 里徽标与徽标文案同源于 `describeChain()`，这里断言渲染结果。
 */

// App.vue 会用到钱包 store（wagmi createConfig 在 import 期就会跑），
// 这里把整个 store 换成最小桩，避免测试依赖浏览器注入的 provider。
vi.mock('../src/stores/wallet', () => ({
  useWalletStore: () => ({
    isConnected: false,
    address: null,
    balance: null,
    isConnecting: false,
    connectionError: '',
    connect: vi.fn(),
    disconnect: vi.fn(),
    restoreConnection: vi.fn(),
    formatAddress: () => '',
    formatBalance: () => '0',
  }),
}))

import App from '../src/App.vue'

const router = () =>
  createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
  })

const mountApp = async () => {
  const r = router()
  await r.push('/')
  return mount(App, {
    global: {
      plugins: [r],
      stubs: {
        // naive-ui 的 provider 只是透传，桩掉避免无关渲染开销
        NConfigProvider: { template: '<div><slot /></div>' },
        NLoadingBarProvider: { template: '<div><slot /></div>' },
        NDialogProvider: { template: '<div><slot /></div>' },
        NNotificationProvider: { template: '<div><slot /></div>' },
        NMessageProvider: { template: '<div><slot /></div>' },
      },
    },
  })
}

/** 装一个假 window.ethereum，返回它以便断言监听/调用 */
function installProvider(chainId: string | null, opts: { onReject?: boolean } = {}) {
  const listeners: Record<string, Array<(...a: unknown[]) => void>> = {}
  const request = vi.fn(async ({ method }: { method: string }) => {
    if (method === 'eth_chainId') {
      if (chainId === null || opts.onReject) throw new Error('nope')
      return chainId
    }
    return null
  })
  const provider = {
    request,
    on: (event: string, handler: (...a: unknown[]) => void) => {
      (listeners[event] ??= []).push(handler)
    },
    removeListener: (event: string, handler: (...a: unknown[]) => void) => {
      listeners[event] = (listeners[event] ?? []).filter((h) => h !== handler)
    },
  }
  ;(globalThis as { ethereum?: unknown }).ethereum = provider
  return {
    provider,
    request,
    listenerCount: (event: string) => (listeners[event] ?? []).length,
    emit: (event: string, ...args: unknown[]) => (listeners[event] ?? []).forEach((h) => h(...args)),
  }
}

beforeEach(() => {
  setActivePinia(createPinia())
})

afterEach(() => {
  delete (globalThis as { ethereum?: unknown }).ethereum
  vi.restoreAllMocks()
})

describe('顶部网络徽标 — 呈现', () => {
  it('在 Jouleverse 主网时显示网络名，且不可点（网络已正确）', async () => {
    installProvider('0xe52')
    const wrapper = await mountApp()
    await flushPromises()

    const badge = wrapper.get('.chain-badge')
    expect(badge.text()).toContain('Jouleverse')
    expect(badge.classes()).toContain('chain-expected')
    expect(badge.attributes('disabled')).toBeDefined()
  })

  it('在别的已知网络（测试网）时显示该网络名，且可点当作切链入口', async () => {
    installProvider('0xf30')
    const wrapper = await mountApp()
    await flushPromises()

    const badge = wrapper.get('.chain-badge')
    expect(badge.text()).toContain('测试网')
    expect(badge.classes()).toContain('chain-other-known')
    expect(badge.attributes('disabled')).toBeUndefined()
  })

  it('在以太坊主网时显示「链 1」而不是裸 1（避免被误读成区块号/余额）', async () => {
    installProvider('0x1')
    const wrapper = await mountApp()
    await flushPromises()

    const badge = wrapper.get('.chain-badge')
    expect(badge.text()).toBe('链 1')
    expect(badge.classes()).toContain('chain-unknown')
  })

  it('钱包未注入时显示 ?，不可点（没有 provider 可切）', async () => {
    const wrapper = await mountApp()
    await flushPromises()

    const badge = wrapper.get('.chain-badge')
    expect(badge.text()).toBe('?')
    expect(badge.classes()).toContain('chain-absent')
    expect(badge.attributes('disabled')).toBeDefined()
  })

  // 探测失败不能变成「网络错误」红条：钱包锁着时 eth_chainId 会抛错。
  it('eth_chainId 抛错时退回 ?，不往页面上抛错误', async () => {
    installProvider('0xe52', { onReject: true })
    const wrapper = await mountApp()
    await flushPromises()

    expect(wrapper.get('.chain-badge').text()).toBe('?')
    expect(wrapper.find('.connection-error').exists()).toBe(false)
  })
})

describe('顶部网络徽标 — 联动', () => {
  it('挂载时监听 chainChanged，卸载时注销（避免内存泄漏与重复触发）', async () => {
    const eth = installProvider('0xe52')
    const wrapper = await mountApp()
    await flushPromises()
    expect(eth.listenerCount('chainChanged')).toBe(1)

    wrapper.unmount()
    expect(eth.listenerCount('chainChanged')).toBe(0)
  })

  it('用户在钱包里切链 → 徽标跟着变（显示旧网络比不显示更糟）', async () => {
    const eth = installProvider('0xe52')
    const wrapper = await mountApp()
    await flushPromises()
    expect(wrapper.get('.chain-badge').text()).toContain('Jouleverse')

    eth.emit('chainChanged', '0x1')
    await flushPromises()
    expect(wrapper.get('.chain-badge').text()).toBe('链 1')
    expect(wrapper.get('.chain-badge').classes()).toContain('chain-unknown')
  })

  it('chainChanged 传来无法解析的值 → 退回 ?，不会把旧网络名留在页面上', async () => {
    const eth = installProvider('0xe52')
    const wrapper = await mountApp()
    await flushPromises()

    eth.emit('chainChanged', 'garbage')
    await flushPromises()
    expect(wrapper.get('.chain-badge').text()).toBe('?')
  })

  it('网络已正确时点徽标不发任何钱包请求（disabled 不该有副作用）', async () => {
    const eth = installProvider('0xe52')
    const wrapper = await mountApp()
    await flushPromises()
    const before = eth.request.mock.calls.length

    await wrapper.get('.chain-badge').trigger('click')
    await flushPromises()
    expect(eth.request.mock.calls.length).toBe(before)
  })
})
