// AddressDetail 转账记录查询状态的视图级用例（2026-12-25）
//
// 锁定的是 2026-12-25 修的那个真实缺陷的**用户可见后果**：
//   两个 eth_getLogs 原先各自 `.catch(() => [])`，因此
//   ① 单侧 RPC 失败 → 页面仍显示「X 笔记录」，缺了一半却看不出来；
//   ② 两侧都失败 → 落到「暂无代币转账记录」（把「查不到」说成「没有交易」）。
// 本 spec 用可控 mock 分别制造「一侧失败」与「两侧失败」，断言界面文案。
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { shallowMount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, h } from 'vue'

const state: {
  outFails: boolean
  inFails: boolean
  logs: Record<'out' | 'in', any[]>
} = {
  outFails: false,
  inFails: false,
  logs: { out: [], in: [] },
}

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useRoute: () => ({ params: {} }),
}))

vi.mock('@/config/client', () => {
  const request = vi.fn(async (args: { method: string; params?: any[] }) => {
    if (args.method !== 'eth_getLogs') return []
    const [filter] = args.params ?? []
    const isOut = filter?.topics?.[1] !== null && filter?.topics?.[2] === null
    if (isOut && state.outFails) throw new Error('rpc out timeout')
    if (!isOut && state.inFails) throw new Error('rpc in timeout')
    return state.logs[isOut ? 'out' : 'in']
  })
  const getBlock = vi.fn(async ({ blockNumber }: { blockNumber: bigint }) => ({
    number: blockNumber,
    timestamp: 1797858235n,
    hash: '0x' + 'ab'.repeat(32),
    extraData: '0x',
  }))
  return {
    publicClient: {
      getBalance: vi.fn(() => Promise.reject(new Error('mock'))),
      getBlockNumber: vi.fn(async () => 8856609n),
      getBlock,
      readContract: vi.fn(() => Promise.reject(new Error('mock'))),
      multicall: vi.fn(() => Promise.reject(new Error('mock'))),
      transport: { request },
    },
  }
})

import AddressDetail from '@/views/AddressDetail.vue'

const ADDR = '0x7fba9BB966189Db8C4fE33B7bf67Bfa24203c6AD'
const stub = (name: string) => defineComponent({ name, render: () => h('div', { class: `stub-${name}` }) })

const LOG_A = {
  transactionHash: '0x' + '11'.repeat(32),
  blockNumber: '0x800000',
  topics: [
    '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
    '0x0000000000000000000000002f3d1b3a4c5e6f708192a3b4c5d6e7f8091a2b3c',
    '0x000000000000000000000000' + ADDR.slice(2).toLowerCase(),
  ],
}

beforeEach(() => {
  setActivePinia(createPinia())
  state.outFails = false
  state.inFails = false
  state.logs = { out: [], in: [] }
})

async function mountAndSettle() {
  const wrapper = shallowMount(AddressDetail, {
    props: { address: ADDR },
    global: {
      stubs: {
        JvPageState: stub('JvPageState'),
        JvHashText: stub('JvHashText'),
        JvAmount: stub('JvAmount'),
        JvLoading: stub('JvLoading'),
        WJOperations: stub('WJOperations'),
        CoreIdSection: stub('CoreIdSection'),
        CoreAssetsPanel: stub('CoreAssetsPanel'),
        ContractSourceSection: stub('ContractSourceSection'),
        AddressWithLabel: stub('AddressWithLabel'),
      },
      mocks: { $router: { push: vi.fn(), replace: vi.fn() } },
    },
  })
  // 等到转账查询落地（loadingTxs 结束 → 计数条出现）
  for (let i = 0; i < 60; i++) {
    await wrapper.vm.$nextTick()
    await new Promise(r => setTimeout(r, 5))
    if (/笔记录|加载失败|查询中/.test(wrapper.text()) && !wrapper.text().includes('查询中')) break
  }
  return wrapper
}

describe('AddressDetail 转账记录查询状态', () => {
  it('两侧都成功且有 1 条 → 计数条正常，无「不完整」字样', async () => {
    state.logs.in = [LOG_A]
    const wrapper = await mountAndSettle()
    expect(wrapper.text()).toContain('1 笔记录（仅代币转账，不含原生 J）')
    expect(wrapper.text()).not.toContain('数据不完整')
    wrapper.unmount()
  })

  it('一侧失败 → 必须明示「数据不完整」，不得照常显示 X 笔记录', async () => {
    state.outFails = true
    state.logs.in = [LOG_A]
    const wrapper = await mountAndSettle()
    expect(wrapper.text()).toContain('至少 1 笔记录')
    expect(wrapper.text()).toContain('转出查询失败，数据不完整')
    wrapper.unmount()
  })

  it('两侧都失败 → 「加载失败」，不得渲染成「暂无代币转账记录」', async () => {
    state.outFails = true
    state.inFails = true
    const wrapper = await mountAndSettle()
    expect(wrapper.text()).toContain('加载失败')
    expect(wrapper.text()).not.toContain('暂无代币转账记录')
    wrapper.unmount()
  })

  it('两侧都成功且 0 条 → 才是「暂无代币转账记录」', async () => {
    const wrapper = await mountAndSettle()
    expect(wrapper.text()).toContain('0 笔记录')
    expect(wrapper.text()).not.toContain('加载失败')
    wrapper.unmount()
  })
})
