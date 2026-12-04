// @vitest-environment node
// v2 存量功能「未回退」门禁（P5-8 的第二组回归）
//
// P5-8 要求两组回归都过：① v1 对等清单打勾（tests/v1-parity.spec.ts）
// ② v2 存量功能未回退（本文件）。缺 ② 的后果是历史 #26：v2 重构时把
// v1 有的手续费总额弄丢，而当时两组都没覆盖到。
//
// 「未回退」必须有基线才可判定，所以这里是「只许增不许减」的比对：
//   · 少路由 / 少视图 / 少资产 / 少合约工具 → 失败（回退）
//   · 同 key 的合约地址或 kind 被改 → 失败（高危，连错链）
//   · 新增 → 通过，但会提示更新基线
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  collectSurface,
  diffSurface,
  parseCoreAssets,
  parseRoutePaths,
  parseToolboxContracts,
  summarize,
} from '../scripts/v2-surface-check.mjs'

const ROOT = process.cwd()

const blankBaseline = () => ({
  routes: [], views: [], designSystem: [], coreAssets: [], toolboxContracts: [],
})

describe('parseRoutePaths — 路由抽取', () => {
  it('行首与单行两种写法都能抽到', () => {
    const source = `
      const routes = [
        { path: '/a', name: 'a' },
        {
          path: '/b',
          name: 'b',
        },
      ]
    `
    expect(parseRoutePaths(source)).toEqual(['/a', '/b'])
  })

  it('不会把 props 里的普通字符串当路由', () => {
    const source = `{ path: '/a', props: () => ({ x: 'not-a-path' }) }`
    expect(parseRoutePaths(source)).toEqual(['/a'])
  })
})

describe('parseCoreAssets — 资产三元组', () => {
  it('抽出 key / kind / address，native 无地址时为 null', () => {
    const source = `
      export const CORE_ASSETS = [
        {
          key: 'j',
          name: 'Joule',
          kind: 'native',
          address: null,
        },
        {
          key: 'wj',
          kind: 'erc20',
          address: '0x7fba9BB966189Db8C4fE33B7bf67Bfa24203c6AD',
        },
      ]
    `
    expect(parseCoreAssets(source)).toEqual([
      { key: 'j', kind: 'native', address: null },
      { key: 'wj', kind: 'erc20', address: '0x7fba9BB966189Db8C4fE33B7bf67Bfa24203c6AD' },
    ])
  })

  it('资产块的 address 不会串到下一个资产（按 key 锚切片）', () => {
    const source = `
      { key: 'a', kind: 'erc20', address: '0x1111111111111111111111111111111111111111' },
      { key: 'b', kind: 'erc20', address: '0x2222222222222222222222222222222222222222' },
    `
    const assets = parseCoreAssets(source)
    expect(assets.find(asset => asset.key === 'a')?.address).toBe('0x1111111111111111111111111111111111111111')
    expect(assets.find(asset => asset.key === 'b')?.address).toBe('0x2222222222222222222222222222222222222222')
  })
})

describe('parseToolboxContracts — 合约注册表', () => {
  it('地址长度写错时必须抛错，不许静默丢弃该条（实测踩过的坑）', () => {
    // 39 位十六进制：正则 `[0-9a-fA-F]{40}` 匹配不上，旧实现会把整条丢掉，
    // 于是报「合约工具少了 xxx」——把「地址写错」误报成「有人删了配置」。
    const source = `
  { key: 'bad', name: 'x', address: '0x8d214415b9c5F5E4Cf4CbCfb4a5DEd47fb51639', abi: abi, category: 'core' },
`
    expect(() => parseToolboxContracts(source)).toThrow(/address 长度\/格式非法|解析不出 address/)
  })

  it('抽出 key / address / category', () => {
    const source = `
  { key: 'jvcore', name: 'x', address: '0x8d214415b9c5F5E4Cf4CbCfb4a5DEd47fb516392', abi: abi_jvcore, category: 'core' },
  { key: 'jns', name: 'y', address: '0xf8AbF36Bb2dc525b1E566d6B42F6Fd1BB2035b89', abi: abi_jns, category: 'eco' },
`
    expect(parseToolboxContracts(source)).toEqual([
      { key: 'jns', address: '0xf8AbF36Bb2dc525b1E566d6B42F6Fd1BB2035b89', category: 'eco' },
      { key: 'jvcore', address: '0x8d214415b9c5F5E4Cf4CbCfb4a5DEd47fb516392', category: 'core' },
    ])
  })
})

describe('diffSurface — 回退判定', () => {
  it('完全一致 → 无回退无变更', () => {
    const surface = {
      routes: ['/a'], views: ['A.vue'],
      designSystem: ['B.vue'],
      coreAssets: [{ key: 'j', kind: 'native', address: null }],
      toolboxContracts: [{ key: 'k', address: '0xabc', category: 'core' }],
    }
    const result = diffSurface(surface, surface)
    expect(result).toEqual({ regressions: [], additions: [], mutations: [] })
  })

  it('少一条路由 → 回退（这是最容易在重构中悄悄发生的）', () => {
    const base = { ...blankBaseline(), routes: ['/a', '/b'] }
    const { regressions } = diffSurface(base, { ...blankBaseline(), routes: ['/a'] })
    expect(regressions.join()).toContain('路由 少了：/b')
  })

  it('少一个视图 / 组件 → 都算回退', () => {
    const base = { ...blankBaseline(), views: ['A.vue'], designSystem: ['B.vue'] }
    const { regressions } = diffSurface(base, { ...blankBaseline(), views: [], designSystem: [] })
    expect(regressions.join()).toContain('视图 少了：A.vue')
    expect(regressions.join()).toContain('design-system 组件 少了：B.vue')
  })

  it('新增路由/资产/合约 → 只记 additions，不算回退', () => {
    const base = { ...blankBaseline(), routes: ['/a'] }
    const result = diffSurface(base, { ...blankBaseline(), routes: ['/a', '/new'], coreAssets: [{ key: 'x', kind: 'erc20', address: null }] })
    expect(result.regressions).toEqual([])
    expect(result.mutations).toEqual([])
    expect(result.additions.join()).toContain('/new')
    expect(result.additions.join()).toContain('核心资产新增：x')
  })

  it('同 key 合约地址被改 → 高危变更（连错链是灾难性的）', () => {
    const base = { ...blankBaseline(), toolboxContracts: [{ key: 'jns', address: '0x111', category: 'eco' }] }
    const { mutations } = diffSurface(base, { ...blankBaseline(), toolboxContracts: [{ key: 'jns', address: '0x222', category: 'eco' }] })
    expect(mutations.join()).toContain('合约工具 jns 地址被改')
  })

  it('核心资产 kind 被改也算高危（erc721↔erc20 语义完全不同）', () => {
    const base = { ...blankBaseline(), coreAssets: [{ key: 'jns', kind: 'erc721', address: '0x1' }] }
    const { mutations } = diffSurface(base, { ...blankBaseline(), coreAssets: [{ key: 'jns', kind: 'erc20', address: '0x1' }] })
    expect(mutations.join()).toContain('kind 被改')
  })

  it('核心资产整条消失 → 回退（不只是地址比对）', () => {
    const base = { ...blankBaseline(), coreAssets: [{ key: 'planet', kind: 'erc721', address: '0x1' }] }
    const { regressions } = diffSurface(base, blankBaseline())
    expect(regressions.join()).toContain('核心资产少了：planet')
  })

  it('合约工具整条消失 → 回退', () => {
    const base = { ...blankBaseline(), toolboxContracts: [{ key: 'timelock', address: '0x1', category: 'core' }] }
    const { regressions } = diffSurface(base, blankBaseline())
    expect(regressions.join()).toContain('合约工具少了：timelock')
  })
})

describe('仓库真实数据 — 基线必须与当前一致（防回退）', () => {
  const baseline = JSON.parse(readFileSync(resolve(ROOT, 'docs/reference/v2-surface.baseline.json'), 'utf8'))
  const current = collectSurface(ROOT)

  it('真实仓库不得有任何回退或高危地址变更', () => {
    const { regressions, mutations } = diffSurface(baseline, current)
    expect([...regressions, ...mutations], [...regressions, ...mutations].join('\n')).toEqual([])
  })

  it('基线摘要与逐项统计一致（防手改数字骗门禁）', () => {
    expect(baseline.summary).toEqual(summarize(current))
  })

  it('基线不得为空（空基线会让比对空转变绿）', () => {
    for (const [name, count] of Object.entries(baseline.summary)) {
      expect(count, `${name} 基线为 0，等于没守护`).toBeGreaterThan(0)
    }
  })

  it('当前仓库的功能面规模合理（22 视图 / 20 路由 / 12 合约工具 / 7 核心资产）', () => {
    // 数字变小一定是回退；变大是正常演进，故用 >=
    expect(current.views.length).toBeGreaterThanOrEqual(22)
    expect(current.routes.length).toBeGreaterThanOrEqual(20)
    expect(current.toolboxContracts.length).toBeGreaterThanOrEqual(12)
    expect(current.coreAssets.length).toBeGreaterThanOrEqual(7)
  })
})
