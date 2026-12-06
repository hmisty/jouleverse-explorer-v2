import { describe, expect, it } from 'vitest'
import {
  KNOWN_CHAINS,
  EXPECTED_CHAIN_ID,
  parseChainId,
  describeChain,
  chainBadgeTitle,
} from '../src/utils/chain-label'
import { JOULEVERSE_CHAIN_ID_DECIMAL, JOULEVERSE_ADD_CHAIN_PARAMS } from '../src/utils/add-chain'

describe('parseChainId — 三种真实返回形态', () => {
  it("EIP-1193 标准返回 '0xe52' → 3666", () => {
    expect(parseChainId('0xe52')).toBe(3666)
  })

  it("大写十六进制 '0xE52' 同样可解析（部分钱包不保证小写）", () => {
    expect(parseChainId('0xE52')).toBe(3666)
  })

  it('少数钱包直接返回数值 3666', () => {
    expect(parseChainId(3666)).toBe(3666)
  })

  it("十进制字符串 '3666' → 3666（不能按 16 进制解析）", () => {
    // 关键回归：Number.parseInt('3666', 16) === 13926，会把主网认成一条不存在的链
    expect(parseChainId('3666')).toBe(3666)
    expect(parseChainId('3666')).not.toBe(13926)
  })

  it('带空白的字符串先 trim', () => {
    expect(parseChainId('  0xe52  ')).toBe(3666)
  })

  it('null / undefined / 空串 / 非法串 → null（不猜）', () => {
    expect(parseChainId(null)).toBeNull()
    expect(parseChainId(undefined)).toBeNull()
    expect(parseChainId('')).toBeNull()
    expect(parseChainId('   ')).toBeNull()
    expect(parseChainId('0xzz')).toBeNull()
    expect(parseChainId('not-a-chain')).toBeNull()
  })

  it('0 与负数不是合法 chainId → null', () => {
    expect(parseChainId('0x0')).toBeNull()
    expect(parseChainId(0)).toBeNull()
    expect(parseChainId(-1)).toBeNull()
  })

  it('非字符串非数值（对象/数组/布尔）→ null', () => {
    expect(parseChainId({})).toBeNull()
    expect(parseChainId([])).toBeNull()
    expect(parseChainId(true)).toBeNull()
  })

  it('小数不是 chainId → null', () => {
    expect(parseChainId(3666.5)).toBeNull()
  })
})

describe('describeChain — 四种徽标形态', () => {
  it('在 Jouleverse 主网 → expected，不给切链入口', () => {
    const b = describeChain('0xe52')
    expect(b).toEqual({ kind: 'expected', label: 'Jouleverse', chainId: 3666, action: 'none' })
  })

  it('在测试网 → other-known，且给切链入口', () => {
    const b = describeChain('0xf30') // 3888
    expect(b).toEqual({ kind: 'other-known', label: 'Jouleverse 测试网', chainId: 3888, action: 'switch' })
  })

  it('在以太坊主网 → unknown，显示「链 1」而不是裸数字 1', () => {
    const b = describeChain('0x1')
    expect(b).toEqual({ kind: 'unknown', label: '链 1', chainId: 1, action: 'switch' })
  })

  it('拿不到 chainId → absent，显示 ? 且不给切链', () => {
    const b = describeChain(null)
    expect(b).toEqual({ kind: 'absent', label: '?', chainId: null, action: 'none' })
  })

  it('只有 expected 状态的 action 是 none（避免「已对了还让人点切链」）', () => {
    expect(describeChain('0xe52').action).toBe('none')
    for (const raw of ['0x1', '0xf30', '0x89', 137]) {
      expect(describeChain(raw).action).toBe('switch')
    }
  })
})

describe('chainBadgeTitle — 悬浮提示要说清「为什么」', () => {
  it('正常状态说明当前网络与 chainId', () => {
    const t = chainBadgeTitle(describeChain('0xe52'))
    expect(t).toContain('Jouleverse')
    expect(t).toContain('3666')
  })

  it('错误网络给出实际 chainId 与目标 chainId（用户能据此自查）', () => {
    const t = chainBadgeTitle(describeChain('0x89')) // 137 Polygon
    expect(t).toContain('137')
    expect(t).toContain('3666')
    expect(t).toContain('切换')
  })

  it('absent 时指向网络参数，而不是说「未知错误」', () => {
    const t = chainBadgeTitle(describeChain(null))
    expect(t).toContain('网络参数')
  })
})

describe('与 add-chain / 部署清单的一致性', () => {
  it('EXPECTED_CHAIN_ID 与 add-chain 的 chainId 同源', () => {
    expect(EXPECTED_CHAIN_ID).toBe(JOULEVERSE_CHAIN_ID_DECIMAL)
    expect(EXPECTED_CHAIN_ID).toBe(3666)
  })

  // PR #98 把 addEthereumChain 的 chainName 定死为「Jouleverse」。徽标显示名若不同，
  // 用户会以为钱包里那条网络和这里显示的不是同一张网。
  it('主网显示名与 wallet_addEthereumChain 的 chainName 完全一致', () => {
    expect(KNOWN_CHAINS[3666]).toBe(JOULEVERSE_ADD_CHAIN_PARAMS.chainName)
  })

  it('已知网络表里没有重复的展示名（两个 chainId 显示成同一个名字会误导）', () => {
    const labels = Object.values(KNOWN_CHAINS)
    expect(new Set(labels).size).toBe(labels.length)
  })
})
