// @vitest-environment node
// v1 对等清单门禁（P5-8 切换就绪的判据载体）
//
// 为什么这个 spec 值得写：本仓库的手写清单已经腐烂过四次
// （视图漏 8 个 / 测试基线落后 231、238、4 条 / 状态与路由矛盾 / §2.1 表把
// v1 的死代码当成功能）。切换判据是「清单 100% 打勾」，那这份清单本身
// 必须由会失败的检查守住，否则「100%」只是把手写错误当发布依据。
//
// 反向验证要点（2026-12-04 实操记录）：
//   ① 解析器失效返回空集合时，必须报错而不是「0 条路由轻松通过」——
//      第一版就是这么错的（`.when(` 正则漏了 `$routeProvider.` 后的换行）。
//   ② 状态诚实性必须双向：声明 full 但路由不存在要红；声明 missing 但路由已存在也要提示。
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  checkEntry,
  checkManifest,
  countByStatus,
  diffRouteSets,
  guessV2Path,
  isSwitchReady,
  normalizeV1Path,
  parseV1Routes,
  parseV2Routes,
  renderMarkdownTable,
} from '../scripts/v1-parity-check.mjs'

const ROOT = process.cwd()

type EntryStatus = 'full' | 'partial' | 'missing'
interface TestEntry {
  v1Path: string
  v2Paths: string[]
  status: EntryStatus
  gaps?: string[]
  expectV2Path?: string
}

const entry = (over: Partial<TestEntry> = {}): TestEntry => ({
  v1Path: '/x',
  v2Paths: ['/x'],
  status: 'full',
  gaps: [],
  ...over,
})

const manifestOf = (routes: TestEntry[], staticTools: TestEntry[] = []) => ({
  routes,
  staticTools,
  summary: countByStatus(routes),
  summaryStaticTools: countByStatus(staticTools),
})

describe('parseV1Routes — v1 ngRoute 表解析', () => {
  it('解析真实 v1 源码片段（含 $routeProvider. 后的换行）', () => {
    // 这段是 v1 app.js 的真实形态：`.when(` 被换行拆开
    const source = `
        $routeProvider.
            when('/block/:blockId', {
                templateUrl: 'views/blockInfos.html',
                controller: 'blockInfosCtrl'
            }).
            when('/jnsvote/', {
                templateUrl: 'views/jnsVoteInfo.html',
                controller: 'jnsVoteInfoCtrl'
            }).
            otherwise({ redirectTo: '/' });
    `
    const routes = parseV1Routes(source)
    expect(routes).toEqual([
      { path: '/block/:blockId', templateUrl: 'views/blockInfos.html', controller: 'blockInfosCtrl' },
      { path: '/jnsvote', templateUrl: 'views/jnsVoteInfo.html', controller: 'jnsVoteInfoCtrl' },
    ])
  })

  it('尾斜杠归一化：/jnsvote/ 与 /jnsvote 视为同一路由', () => {
    expect(normalizeV1Path('/jnsvote/')).toBe('/jnsvote')
    expect(normalizeV1Path('/core/checkin/')).toBe('/core/checkin')
    expect(normalizeV1Path('/')).toBe('/')
  })

  it('无 templateUrl 的 when(...)（如 redirectTo）不算路由', () => {
    const routes = parseV1Routes(`.when('/x', { redirectTo: '/' })`)
    expect(routes).toEqual([])
  })

  it('v1 路由已被改成别的写法时必须返回空（由 main 的空集合守卫拦下）', () => {
    // 若 v1 改成 `$routeProvider.when("/x", {...})`（双引号），本解析器不认。
    // 这是刻意的：宁可报「未解析出任何路由」，也不要用宽松正则猜出一个更小的集合。
    expect(parseV1Routes(`.when("/x", { templateUrl: 'a.html' })`)).toEqual([])
  })
})

describe('parseV2Routes — v2 路由表解析', () => {
  it('提取 path 字面量（含动态导入的惰性路由）', () => {
    const source = `
      const routes = [
        { path: '/', name: 'home', component: Home },
        { path: '/tools/receipt', name: 'receiptVerifier', component: () => import('../views/ReceiptVerifier.vue') },
        { path: '/jnsvote/:id', name: 'jnsvoteProposalDetail', component: JNSVoteProposalDetail },
      ]
    `
    expect(parseV2Routes(source)).toEqual(['/', '/tools/receipt', '/jnsvote/:id'])
  })

  it('不会把 props 函数里出现的字符串当路由', () => {
    const source = `{ path: '/a', props: () => ({ x: 'y' }) }`
    expect(parseV2Routes(source)).toEqual(['/a'])
  })
})

describe('diffRouteSets — 与活 v1 仓库的双向比对', () => {
  it('完全一致时无错误', () => {
    const a = [{ path: '/a' }, { path: '/b' }]
    expect(diffRouteSets(a, [{ path: '/b' }, { path: '/a' }])).toEqual([])
  })

  it('v1 新增路由未进快照 → 报错（防止 v1 悄悄加页而 v2 清单不知道）', () => {
    const errors = diffRouteSets([{ path: '/a' }], [{ path: '/a' }, { path: '/new' }])
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('/new')
  })

  it('快照里有 v1 已删除的路由 → 报错（防止清单留下幽灵条目）', () => {
    const errors = diffRouteSets([{ path: '/a' }, { path: '/gone' }], [{ path: '/a' }])
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('/gone')
  })
})

describe('checkEntry — 单条目状态诚实性', () => {
  const v2 = ['/x', '/other']

  it('full 且路由存在、gaps 为空 → 通过', () => {
    expect(checkEntry(entry(), v2)).toEqual([])
  })

  it('full 但还列着 gaps → 报错（否则「full」名不副实）', () => {
    const errors = checkEntry(entry({ gaps: ['还没做完'] }), v2)
    expect(errors.join()).toContain('标记 full 却还列着缺口')
  })

  it('partial 但没写 gaps → 报错（缺口必须可数才能判何时打勾）', () => {
    const errors = checkEntry(entry({ status: 'partial', gaps: [] }), v2)
    expect(errors.join()).toContain('却没写缺口')
  })

  it('声明 full 但 v2 路由不存在 → 报错（这是「合入前就宣布完成」的防线）', () => {
    const errors = checkEntry(entry({ v2Paths: ['/nope'] }), v2)
    expect(errors.join()).toContain('/nope')
    expect(errors.join()).toContain('没有这条路由')
  })

  it('missing 却登记了 v2Paths → 报错（自相矛盾）', () => {
    const errors = checkEntry(entry({ status: 'missing', v2Paths: ['/x'] }), v2)
    expect(errors.join()).toContain('标记 missing 却登记了 v2Paths')
  })

  it('missing 且 v2Paths 为空 → 通过', () => {
    expect(checkEntry({ v1Path: '/gone', v2Paths: [], status: 'missing' }, v2)).toEqual([])
  })

  it('非法状态值 → 报错并短路（不继续做无意义的路径检查）', () => {
    // 故意传非法状态：这里绕过类型检查，因为运行时才该被拦下
    const errors = checkEntry(entry({ status: 'done' as never }), v2)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('状态非法')
  })

  it('v2Paths 不是数组 → 报错', () => {
    const errors = checkEntry(entry({ v2Paths: '/x' as never }), v2)
    expect(errors.join()).toContain('必须是数组')
  })
})

describe('checkManifest — 完备性 / 摘要自洽 / stale 提示', () => {
  const v1 = ['/a', '/b']

  it('完备且自洽 → 无错误', () => {
    const { errors } = checkManifest(manifestOf([
      entry({ v1Path: '/a', v2Paths: ['/a'] }),
      entry({ v1Path: '/b', v2Paths: ['/b'] }),
    ]), v1, ['/a', '/b'])
    expect(errors).toEqual([])
  })

  it('v1 有路由但清单没登记 → 报错（漏项）', () => {
    const { errors } = checkManifest(manifestOf([
      entry({ v1Path: '/a', v2Paths: ['/a'] }),
    ]), v1, ['/a', '/b'])
    expect(errors.join()).toContain('未登记到清单：/b')
  })

  it('清单登记了 v1 不存在的路由 → 报错（幽灵条目）', () => {
    const { errors } = checkManifest(manifestOf([
      entry({ v1Path: '/a', v2Paths: ['/a'] }),
      entry({ v1Path: '/b', v2Paths: ['/b'] }),
      entry({ v1Path: '/ghost', v2Paths: ['/ghost'] }),
    ]), v1, ['/a', '/b', '/ghost'])
    expect(errors.join()).toContain('清单登记了 v1 不存在的路由：/ghost')
  })

  it('重复登记同一 v1 路由 → 报错', () => {
    const { errors } = checkManifest(manifestOf([
      entry({ v1Path: '/a', v2Paths: ['/a'] }),
      entry({ v1Path: '/a', v2Paths: ['/a'] }),
      entry({ v1Path: '/b', v2Paths: ['/b'] }),
    ]), v1, ['/a', '/b'])
    expect(errors.join()).toContain('重复登记：/a')
  })

  it('summary 计数与逐条统计不符 → 报错（防手改摘要骗门禁）', () => {
    const manifest = manifestOf([
      entry({ v1Path: '/a', v2Paths: ['/a'] }),
      entry({ v1Path: '/b', v2Paths: ['/b'], status: 'partial', gaps: ['x'] }),
    ])
    manifest.summary.full = 5
    const { errors } = checkManifest(manifest, v1, ['/a', '/b'])
    expect(errors.join()).toContain('summary.full 写的是 5，实际 1')
  })

  it('staticTools 组同样受状态诚实性约束（不是只管 routes）', () => {
    const { errors } = checkManifest(
      manifestOf([entry({ v1Path: '/a', v2Paths: ['/a'] })], [
        entry({ v1Path: '/tools/x.html', v2Paths: ['/nope'], status: 'partial', gaps: ['x'] }),
      ]),
      ['/a'], ['/a'],
    )
    expect(errors.join()).toContain('/tools/x.html')
  })

  it('summaryStaticTools 写错也会被拦', () => {
    const manifest = manifestOf([entry({ v1Path: '/a', v2Paths: ['/a'] })], [
      entry({ v1Path: '/tools/x.html', v2Paths: ['/a'] }),
    ])
    manifest.summaryStaticTools.full = 9
    const { errors } = checkManifest(manifest, ['/a'], ['/a'])
    expect(errors.join()).toContain('summaryStaticTools.full 写的是 9，实际 1')
  })

  // 反向用例（2026-12-04 实测出来的真实缺陷）：
  // 第一版给了 `whyStillMissing` 自由文本豁免，于是「PR 未合入」这种理由在 PR 合入后
  // 变成假话，而门禁照样放行 —— 豁免等于永久免死金牌。
  // 现在按语义硬判：missing = 连页面都没有，路由一出现就必须翻状态。
  it('stale-missing 必须判失败：声明 missing 但 v2 路由已存在 → 强制翻状态', () => {
    const { staleHints, errors } = checkManifest(
      manifestOf([entry({ v1Path: '/redpacket', v2Paths: [], status: 'missing' })]),
      ['/redpacket'],
      ['/redpacket'],
    )
    expect(errors.join()).toContain('必须翻为 partial/full')
    expect(staleHints.join()).toContain('/redpacket')
  })

  it('不能靠自由文本理由绕过 stale-missing（whyStillMissing 豁免已删除）', () => {
    const { errors } = checkManifest(
      manifestOf([entry({
        v1Path: '/did/:jnsId', v2Paths: [], status: 'missing',
        expectV2Path: '/did/:name',
      })]),
      ['/did/:jnsId'],
      ['/did/:name'],
    )
    expect(errors.join()).toContain('必须翻为 partial/full')
  })

  it('missing 且路由确实不存在 → 通过，不误报 stale', () => {
    const { errors, staleHints } = checkManifest(
      manifestOf([entry({ v1Path: '/did/:jnsId', v2Paths: [], status: 'missing', expectV2Path: '/did/:name' })]),
      ['/did/:jnsId'],
      [],
    )
    expect(errors).toEqual([])
    expect(staleHints).toEqual([])
  })

  it('「页面在但功能没做完」必须用 partial 而非 missing', () => {
    // 这正是上一版清单的错法：/tools/core 页面已存在，却因为功能不全记为 missing。
    const errors = checkEntry(
      { v1Path: '/tools/core/index.html', v2Paths: ['/tools/contract/:key'], status: 'missing' } as never,
      ['/tools/contract/:key'],
    )
    expect(errors.join()).toContain('标记 missing 却登记了 v2Paths')
  })
})

describe('isSwitchReady — P5-8 判据', () => {
  it('全部 full → ready', () => {
    const result = isSwitchReady(manifestOf(
      [entry({ v1Path: '/a', v2Paths: ['/a'] })],
      [entry({ v1Path: '/tools/x.html', v2Paths: ['/a'] })],
    ))
    expect(result.ready).toBe(true)
    expect(result.pending).toEqual([])
  })

  it('有 partial / missing → 未就绪，且列出全部未打勾项（含 staticTools 组）', () => {
    const result = isSwitchReady(manifestOf(
      [
        entry({ v1Path: '/a', v2Paths: ['/a'] }),
        entry({ v1Path: '/b', v2Paths: ['/b'], status: 'partial', gaps: ['x'] }),
      ],
      [entry({ v1Path: '/tools/y.html', v2Paths: [], status: 'missing' })],
    ))
    expect(result.ready).toBe(false)
    expect(result.pending.map(item => item.v1Path)).toEqual(['/b', '/tools/y.html'])
    expect(result.pending.map(item => item.group)).toEqual(['routes', 'staticTools'])
  })
})

describe('仓库真实数据 — 不许静默降级', () => {
  it('真实快照必须解析出 v1 路由（空集合 = 解析器失效，必须报错）', () => {
    const snapshot = JSON.parse(readFileSync(resolve(ROOT, 'docs/reference/v1-routes.snapshot.json'), 'utf8'))
    expect(snapshot.routes.length).toBeGreaterThanOrEqual(13)
    expect(snapshot.staticToolPages.length).toBeGreaterThanOrEqual(4)
  })

  it('真实清单必须与真实 v2 路由表自洽', () => {
    const snapshot = JSON.parse(readFileSync(resolve(ROOT, 'docs/reference/v1-routes.snapshot.json'), 'utf8'))
    const manifest = JSON.parse(readFileSync(resolve(ROOT, 'docs/reference/v1-parity-manifest.json'), 'utf8'))
    const v2Routes = parseV2Routes(readFileSync(resolve(ROOT, 'src/router/index.ts'), 'utf8'))
    const { errors } = checkManifest(manifest, snapshot.routes.map((route: { path: string }) => route.path), v2Routes)
    expect(errors, errors.join('\n')).toEqual([])
  })

  it('真实清单的摘要与逐条统计一致（防手改数字）', () => {
    const manifest = JSON.parse(readFileSync(resolve(ROOT, 'docs/reference/v1-parity-manifest.json'), 'utf8'))
    expect(manifest.summary).toEqual(countByStatus(manifest.routes))
    expect(manifest.summaryStaticTools).toEqual(countByStatus(manifest.staticTools))
  })
})

describe('guessV2Path — 仅用于 stale 提示的启发式', () => {
  it('按前缀猜同名 v2 路由', () => {
    expect(guessV2Path('/')).toBe('/')
    expect(guessV2Path('/cryptojunks/page/:pageId')).toBe('/cryptojunks')
    expect(guessV2Path('/redpacket/:redpacketId')).toBe('/redpacket')
    expect(guessV2Path('/did/:jnsId')).toBe('/did/:name')
  })

  it('猜不到时返回 null（不瞎猜，避免假 stale 噪音）', () => {
    expect(guessV2Path('/block/:blockId')).toBeNull()
  })
})

describe('renderMarkdownTable — 文档与清单同源', () => {
  it('三态图标与缺口数都渲染出来', () => {
    const table = renderMarkdownTable(manifestOf([
      entry({ v1Path: '/a', v2Paths: ['/a'], status: 'full' }),
      entry({ v1Path: '/b', v2Paths: ['/b'], status: 'partial', gaps: ['x', 'y'] }),
      entry({ v1Path: '/c', v2Paths: [], status: 'missing' }),
    ], [entry({ v1Path: '/tools/t.html', v2Paths: [], status: 'missing' })]))
    expect(table).toContain('✅ 对等')
    expect(table).toContain('🟡 部分（2 项缺口）')
    expect(table).toContain('| `/c` | ❌ 无 | ❌ 缺失 |')
    expect(table).toContain('| v1 工具页 |')
    expect(table).toContain('/tools/t.html')
  })

  it('missing 条目不显示缺口数（v2 都没有页面，谈缺口数没意义）', () => {
    const table = renderMarkdownTable(manifestOf([entry({ v1Path: '/gone', v2Paths: [], status: 'missing' })]))
    expect(table).toContain('| `/gone` | ❌ 无 | ❌ 缺失 |')
    expect(table).not.toContain('/gone` | ❌ 无 | ❌ 缺失（')
  })
})

describe('回归：checkManifest 不得返回叫 ready 的裸对象', () => {
  // 2026-12-04 实测踩到：字段名若叫 `ready`，调用方写
  // `const { ready } = checkManifest(...)` 会拿到 { ready, pending } 对象，
  // 它恒为 truthy → 直接输出「切换就绪」。故字段改名 switchReady。
  it('返回值用 switchReady 承载 { ready, pending }，且 ready 是布尔', () => {
    const result = checkManifest(manifestOf([
      entry({ v1Path: '/a', v2Paths: ['/a'] }),
    ]), ['/a'], ['/a'])
    expect(result).not.toHaveProperty('ready')
    expect(typeof result.switchReady.ready).toBe('boolean')
    expect(result.switchReady.ready).toBe(true)
  })

  it('有未打勾项时 switchReady.ready 必须是 false（不能被对象真值骗）', () => {
    const result = checkManifest(manifestOf([
      entry({ v1Path: '/a', v2Paths: ['/a'], status: 'partial', gaps: ['x'] }),
    ]), ['/a'], ['/a'])
    expect(result.switchReady.ready).toBe(false)
    expect(result.switchReady.pending).toHaveLength(1)
  })
})

describe('生成的对照表不得与清单漂移', () => {
  it('docs/reference/v1-parity-table.generated.md 必须等于当前清单的渲染结果', () => {
    const manifest = JSON.parse(readFileSync(resolve(ROOT, 'docs/reference/v1-parity-manifest.json'), 'utf8'))
    const generated = readFileSync(resolve(ROOT, 'docs/reference/v1-parity-table.generated.md'), 'utf8')
    const expected = renderMarkdownTable(manifest)
    // 只比表格主体：文件里还有生成标记与合计行，那些由脚本输出、单独断言
    expect(generated, '对照表已漂移，请跑 npm run check:parity -- --markdown > docs/reference/v1-parity-table.generated.md')
      .toContain(expected)
  })

  it('生成文件必须带「请勿手改」标记（防止有人以为手改它是对的做法）', () => {
    const generated = readFileSync(resolve(ROOT, 'docs/reference/v1-parity-table.generated.md'), 'utf8')
    expect(generated.split('\n')[0]).toContain('请勿手改')
  })
})
