import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createRouter, createMemoryHistory } from 'vue-router'

/**
 * Home.vue 网络状态指示器的视图层用例。
 *
 * 为什么必须有这一层：`network-status.spec.ts` 只证明判据函数对，
 * 证明不了 Home.vue 真的在用它。实测把 Home.vue 里的判据改回
 * `diff < 300 ? 'online' : 'offline'`，17 条纯函数用例**全部照绿**——
 * 因为那 17 条根本不 import Home.vue。这正是本仓库反复踩过的
 * 「判据对了但没接线」陷阱（见 route-gap.spec.ts 的教训）。
 */

const mocks = vi.hoisted(() => ({
  getBlockNumber: vi.fn(),
  getBlock: vi.fn(),
  multicall: vi.fn(),
}))

// wsPublicClient 必须一起桩掉：Home.vue 在 onMounted 里就 watchBlocks(wsPublicClient)，
// 真连 wss:// 会让用例卡住/超时。这里给一个「永远不开流」的桩，让 WS 保持未连接，
// 于是判据走「轮询」分支（30s）——这正是本文件要断言的那一档。
vi.mock('../src/config/client', () => ({
  publicClient: mocks,
  wsPublicClient: { transport: { type: 'webSocket' } },
}))
vi.mock('viem/actions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('viem/actions')>()
  return { ...actual, watchBlocks: () => () => {} }
})

import Home from '../src/views/Home.vue'

const router = () =>
  createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
  })

/** 造一个「最新区块是 ageSeconds 秒前」的场景 */
function mockChain(ageSeconds: number) {
  const nowSec = Math.floor(Date.now() / 1000)
  const ts = nowSec - ageSeconds
  mocks.getBlockNumber.mockResolvedValue(80_000_000n)
  mocks.getBlock.mockImplementation(async ({ blockNumber }: { blockNumber: bigint }) => ({
    number: blockNumber,
    hash: `0x${'ab'.repeat(32)}`,
    timestamp: BigInt(ts - Number(80_000_000n - blockNumber) * 15),
    transactions: [],
    gasUsed: 1000n,
    size: 1000n,
  }))
  // multicall 的返回值会被解构成 5 个 timelock 字段，空数组会让 formatEnergy(undefined)
  // 在渲染期抛错（用例里表现为难以定位的 unhandled rejection）。
  mocks.multicall.mockResolvedValue(timelockResults())
}

/**
 * timelock multicall 的返回值必须解构成 5 个字段。
 * 传空数组会让 formatEnergy(undefined) 在渲染期抛错，表现为难以定位的 unhandled rejection。
 */
const timelockResults = () =>
  [1n, 2n, 3n, 4n, 5n].map((result) => ({ status: 'success' as const, result }))

const mountHome = async () => {
  const r = router()
  await r.push('/')
  return mount(Home, {
    global: {
      plugins: [r],
      stubs: {
        RouterLink: { template: '<a><slot /></a>' },
      },
    },
  })
}

/** 取状态 pill 的文本（第一个 status-pill） */
const statusText = (wrapper: ReturnType<typeof mount>) =>
  wrapper.get('.status-pill').text().replace(/\s+/g, ' ').trim()

beforeEach(() => {
  setActivePinia(createPinia())
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('网络状态指示器 — 判据真的接到视图上了', () => {
  // 核心回归：v2 原来写死 300s。这个用例锁住「160 秒前出块必须显示离线」。
  // 若有人把 Home.vue 的判据改回 300s，这条会立刻变红——纯函数用例做不到这点。
  it('160 秒前的块 → 显示「网络离线」（v2 原来的 300s 判据会错判成在线）', async () => {
    mockChain(160)
    const wrapper = await mountHome()
    await flushPromises()

    expect(statusText(wrapper)).toContain('网络离线')
    expect(wrapper.get('.status-pill').classes()).toContain('offline')
  })

  it('刚刚出块（5 秒前）→ 显示「网络在线」', async () => {
    mockChain(5)
    const wrapper = await mountHome()
    await flushPromises()

    expect(statusText(wrapper)).toContain('网络在线')
    expect(wrapper.get('.status-pill').classes()).toContain('online')
  })

  it('取块失败 → 显示「网络离线」，且不抛错到页面上', async () => {
    mocks.getBlockNumber.mockRejectedValue(new Error('rpc down'))
    mocks.getBlock.mockRejectedValue(new Error('rpc down'))
    mocks.multicall.mockResolvedValue(timelockResults())
    const wrapper = await mountHome()
    await flushPromises()

    expect(statusText(wrapper)).toContain('网络离线')
  })

  it('未取到数据时不显示「离线」（没数据 ≠ 链挂了）', async () => {
    // getBlock 永远不 resolve，卡在检测中
    mocks.getBlockNumber.mockReturnValue(new Promise(() => {}))
    mocks.multicall.mockResolvedValue(timelockResults())
    const wrapper = await mountHome()
    await flushPromises()

    expect(statusText(wrapper)).toContain('检测中')
    expect(statusText(wrapper)).not.toContain('离线')
  })
})

describe('网络状态指示器 — 判据说明挂在 title 上', () => {
  it('在线时 title 写出阈值秒数与折算块数（用户能自己复核判据）', async () => {
    mockChain(5)
    const wrapper = await mountHome()
    await flushPromises()

    const title = wrapper.get('.status-pill').attributes('title') ?? ''
    expect(title).toContain('30')   // 无 WS 推送时用 2 个出块周期
    expect(title).toContain('2 个块')
  })

  it('离线时 title 说明「多久没有新块」而不是只说失败了', async () => {
    mockChain(160)
    const wrapper = await mountHome()
    await flushPromises()

    const title = wrapper.get('.status-pill').attributes('title') ?? ''
    expect(title).toContain('没有新块')
    expect(title).toContain('离线')
  })
})
