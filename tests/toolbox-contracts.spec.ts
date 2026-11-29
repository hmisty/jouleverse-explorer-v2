import { describe, expect, it } from 'vitest'
import { toolboxContracts, getToolboxContract } from '../src/contracts/toolbox'
import { lookupAddressLabel } from '../src/utils/address-label'

/**
 * P5-6 第一项：补齐 v1 已启用但 v2 缺失的 5 个合约注册。
 *
 * 这 5 个地址来自 v1 `app/tools/core/index.html` / `app/tools/contractx/index.html` /
 * `app/scripts/misc/deployments.js`，2026-11-29 逐个 `eth_getCode` 核对链上有代码。
 * 断言用真值表而非「数量等于 N」——数量会随 toolbox 增长，写死就必然腐烂。
 */
const EXPECTED = [
  { key: 'node-pos', address: '0xDb11694Ed05Db4a6230BDFd0914094FE7CE73646', name: '节点 PoS 质押', category: 'core' },
  { key: 'vote-pos', address: '0xB17b6812f3Ed0eb0Df6e9F1D308C975B5daa8dC3', name: '投票权 PoS 质押', category: 'core' },
  { key: 'jnsdao-multisig', address: '0x4eF599b6E39D950D6Ddbd830fF5f95e06770C1B3', name: 'JNSDAO 多签', category: 'eco' },
  { key: 'ecofund1', address: '0x50fe8f7cf122CFa689A634510C1b869E790f9760', name: '生态基金 1 号', category: 'eco' },
  { key: 'jti2config', address: '0x77136ef358f55E20E7d51259fa47D3D68C9324db', name: 'JTI2 配置', category: 'eco' },
] as const

describe('P5-6 补齐的 5 个合约注册', () => {
  for (const want of EXPECTED) {
    it(`${want.key} 已登记且地址/名称/分类正确`, () => {
      const c = getToolboxContract(want.key)
      expect(c, `${want.key} 应能在 toolbox 中查到`).toBeDefined()
      expect(c!.address).toBe(want.address)
      expect(c!.name).toBe(want.name)
      expect(c!.category).toBe(want.category)
    })

    it(`${want.key} 的地址能被地址标签识别（交易/区块详情页显示可读名字）`, () => {
      const label = lookupAddressLabel(want.address)
      expect(label).not.toBeNull()
      expect(label!.key).toBe(want.key)
      expect(label!.name).toBe(want.name)
    })
  }

  it('ABI 与 v1 一致：4 个多签用 abi_multisig，JTI2Config 用自身 ABI', () => {
    const multisig = getToolboxContract('multisig')!.abi
    for (const key of ['node-pos', 'vote-pos', 'jnsdao-multisig', 'ecofund1']) {
      // 与创世金库同一套 Gnosis MultiSigWallet ABI —— v1 里就是这么登记的
      expect(getToolboxContract(key)!.abi).toBe(multisig)
    }
    const jti2config = getToolboxContract('jti2config')!.abi
    const names = jti2config.filter(i => i.type === 'function').map(i => 'name' in i ? i.name : '')
    // 只挑几个能证明「这是 JTI2Config 而不是别的合约」的函数
    expect(names).toContain('planetName')
    expect(names).toContain('planetColor')
    expect(names).toContain('setIdentityAuditor')
    expect(names).toContain('changePlanetAdmin')
  })

  it('注册表 key 全局唯一（新增 5 条不得与既有 key 撞车）', () => {
    const keys = toolboxContracts.map(c => c.key)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('地址全局唯一（同一地址登记两次会让 /contracts 出现重复卡片）', () => {
    const addrs = toolboxContracts.map(c => c.address.toLowerCase())
    expect(new Set(addrs).size).toBe(addrs.length)
  })

  it('每个合约都有 name / tag / icon / 非空 ABI（防止只加半条记录）', () => {
    for (const c of toolboxContracts) {
      expect(c.name, `${c.key} 缺 name`).toBeTruthy()
      expect(c.tag, `${c.key} 缺 tag`).toBeTruthy()
      expect(c.icon, `${c.key} 缺 icon`).toBeTruthy()
      expect(c.abi.length, `${c.key} 的 ABI 为空`).toBeGreaterThan(0)
      expect(c.address, `${c.key} 地址格式错`).toMatch(/^0x[0-9a-fA-F]{40}$/)
    }
  })
})
