#!/usr/bin/env node
// scripts/v2-surface-check.mjs
// ─────────────────────────────────────────────────────────────
// v2 存量功能「未回退」门禁（P5-8 切换就绪的第 2 块基石）
//
// P5-8 的验收口径是**两组回归都要过**：
//   ① v1 对等清单 100% 打勾   → scripts/v1-parity-check.mjs（另一份文件）
//   ② v2 存量功能未回退       → 本文件
//
// 缺了 ② 会怎样：切换前为了对齐 v1 使劲加功能，顺手删掉/改坏 v2 独有的东西
// （历史上 #26 就是 v2 重构时把 v1 有的手续费总额弄丢了，且两组都没覆盖到）。
// 「未回退」若没有基线，「没回退」就是一句主观判断。
//
// 做法：把 v2 对外暴露的「功能面」抽成一份可核对的基线快照
//   · 路由 path 全集
//   · src/views 视图文件清单
//   · 核心资产目录（key + 合约地址 + kind）
//   · 合约工具箱注册表（key + 地址 + 分类）
//   · design-system 组件清单
// 然后逐项比对当前仓库：**只许增，不许减/改**。
//
// 为什么「只许增不许减」而不是完全等同：
//   加路由 / 加资产 / 加合约工具是正常的正向演进，不该红；
//   而少一条路由、少一个视图、合约地址被改、组件被删，都是「回退」，必须红。
//   改地址属于高危操作（连错链），单独报，且必须显式更新基线并在 PR 里说明。
//
// 用法：
//   node scripts/v2-surface-check.mjs                  # 校验
//   node scripts/v2-surface-check.mjs --update         # 有意变更后重写基线（需在 PR 说明）
//   node scripts/v2-surface-check.mjs --json           # 输出当前实际面（供查看）
//
// 退出码：0 = 无回退；1 = 有回退
// ─────────────────────────────────────────────────────────────

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
export const ROOT = join(__dirname, '..')
export const BASELINE_FILE = 'docs/reference/v2-surface.baseline.json'

// ── 抽取「功能面」 ─────────────────────────────────────────────

export function parseRoutePaths(source) {
  return [...source.matchAll(/(?:^|[{,])\s*path:\s*'([^']+)'/gm)].map(match => match[1]).sort()
}

export function listViews(root = ROOT) {
  const dir = resolve(root, 'src/views')
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.vue'))
    .map(entry => entry.name)
    .sort()
}

export function listDesignSystem(root = ROOT) {
  const dir = resolve(root, 'src/design-system/components')
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.vue'))
    .map(entry => entry.name)
    .sort()
}

/** 核心资产：key / kind / address 三元组。address 为 native 时为 null。 */
export function parseCoreAssets(source) {
  const assets = []
  // 以 `key: 'xxx'` 为锚，向后截取到下一个 key 或数组结束。
  // 兼容两种写法：真仓里的多行（key 在行首）与测试里的单行（`{ key: 'a', ... }`）。
  const anchors = [...source.matchAll(/(?:^|[{,])\s*key:\s*'([^']+)'/gm)]
  for (let i = 0; i < anchors.length; i += 1) {
    const start = anchors[i].index
    const end = anchors[i + 1]?.index ?? source.length
    const block = source.slice(start, end)
    const kind = /kind:\s*'([^']+)'/.exec(block)?.[1]
    const address = /address:\s*'(0x[0-9a-fA-F]{40})'/.exec(block)?.[1] ?? null
    assets.push({ key: anchors[i][1], kind: kind ?? null, address })
  }
  return assets.sort((a, b) => a.key.localeCompare(b.key))
}

/**
 * 合约工具箱注册表：key / address / category 三元组。
 *
 * 有意做「完整性对账」：先用 key 数量当分母，解析不出地址/category 的条目
 * 直接抛错，而不是静默跳过。2026-12-04 实测踩过：把一个地址改成 39 位十六进制后，
 * 正则匹配不上 → 该条被丢弃 → 门禁报的是「合约工具少了 jns」（像是有人删了配置），
 * 而真实原因是「地址写错了」。报错信息指错方向比不报错更费时间。
 */
export function parseToolboxContracts(source) {
  const blocks = source.split(/\{\s*key:\s*'/).slice(1)
  return blocks.map(block => {
    const key = block.slice(0, block.indexOf("'"))
    const address = /address:\s*'(0x[0-9a-fA-F]*)/.exec(block)?.[1]
    const category = /category:\s*'([^']+)'/.exec(block)?.[1]
    if (!address) throw new Error(`合约 ${key} 解析不出 address：请检查地址是否为 0x + 40 位十六进制`)
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
      throw new Error(`合约 ${key} 的 address 长度/格式非法：${address}（应为 0x + 40 位十六进制）`)
    }
    if (!category) throw new Error(`合约 ${key} 解析不出 category`)
    return { key, address, category }
  }).sort((a, b) => a.key.localeCompare(b.key))
}

/** 采集当前仓库的功能面。 */
export function collectSurface(root = ROOT) {
  const read = path => readFileSync(resolve(root, path), 'utf8')
  return {
    routes: parseRoutePaths(read('src/router/index.ts')),
    views: listViews(root),
    designSystem: listDesignSystem(root),
    coreAssets: parseCoreAssets(read('src/config/core-assets.ts')),
    toolboxContracts: parseToolboxContracts(read('src/contracts/toolbox.ts')),
  }
}

// ── 比对 ───────────────────────────────────────────────────────

/**
 * 比对基线 vs 当前。
 * 返回 { regressions, additions, mutations }：
 *   regressions = 基线有、现在没了（必须失败）
 *   additions   = 现在多了（允许，正常演进）
 *   mutations   = 同 key 的地址/kind 被改（必须失败，高危）
 */
export function diffSurface(baseline, current) {
  const regressions = []
  const additions = []
  const mutations = []

  const diffStringList = (name, base, now) => {
    for (const item of base) if (!now.includes(item)) regressions.push(`${name} 少了：${item}`)
    for (const item of now) if (!base.includes(item)) additions.push(`${name} 新增：${item}`)
  }

  diffStringList('路由', baseline.routes, current.routes)
  diffStringList('视图', baseline.views, current.views)
  diffStringList('design-system 组件', baseline.designSystem, current.designSystem)

  // 核心资产：按 key 对齐，比 kind/address
  const baseAssets = new Map(baseline.coreAssets.map(asset => [asset.key, asset]))
  const nowAssets = new Map(current.coreAssets.map(asset => [asset.key, asset]))
  for (const [key, asset] of baseAssets) {
    const now = nowAssets.get(key)
    if (!now) { regressions.push(`核心资产少了：${key}`); continue }
    if (now.address !== asset.address) {
      mutations.push(`核心资产 ${key} 地址被改：${asset.address} → ${now.address}`)
    }
    if (now.kind !== asset.kind) {
      mutations.push(`核心资产 ${key} kind 被改：${asset.kind} → ${now.kind}`)
    }
  }
  for (const key of nowAssets.keys()) {
    if (!baseAssets.has(key)) additions.push(`核心资产新增：${key}`)
  }

  // 合约工具：按 key 对齐，比 address
  const baseContracts = new Map(baseline.toolboxContracts.map(item => [item.key, item]))
  const nowContracts = new Map(current.toolboxContracts.map(item => [item.key, item]))
  for (const [key, item] of baseContracts) {
    const now = nowContracts.get(key)
    if (!now) { regressions.push(`合约工具少了：${key}`); continue }
    if (now.address !== item.address) {
      mutations.push(`合约工具 ${key} 地址被改：${item.address} → ${now.address}`)
    }
  }
  for (const key of nowContracts.keys()) {
    if (!baseContracts.has(key)) additions.push(`合约工具新增：${key}`)
  }

  return { regressions, additions, mutations }
}

// ── 摘要 ───────────────────────────────────────────────────────

export function summarize(surface) {
  return {
    routes: surface.routes.length,
    views: surface.views.length,
    designSystem: surface.designSystem.length,
    coreAssets: surface.coreAssets.length,
    toolboxContracts: surface.toolboxContracts.length,
  }
}

// ── CLI ────────────────────────────────────────────────────────

function main() {
  const args = process.argv.slice(2)
  const baselinePath = resolve(ROOT, BASELINE_FILE)
  const current = collectSurface(ROOT)

  if (args.includes('--json')) {
    console.log(JSON.stringify({ summary: summarize(current), surface: current }, null, 2))
    return
  }

  if (args.includes('--update')) {
    const payload = {
      $comment: [
        'v2 存量功能面基线（P5-8「v2 存量功能未回退」的判据载体）。',
        '由 scripts/v2-surface-check.mjs --update 生成，请勿手改。',
        '只许增不许减：少了路由/视图/资产/合约工具，或地址被改，门禁会红。',
        '确属有意变更（如合约迁移），必须 --update 并在 PR 描述里写明原因。',
      ],
      updatedAt: new Date().toISOString().slice(0, 10),
      summary: summarize(current),
      ...current,
    }
    writeFileSync(baselinePath, `${JSON.stringify(payload, null, 2)}\n`)
    console.log(`✅ 已重写基线 ${BASELINE_FILE}：${JSON.stringify(payload.summary)}`)
    return
  }

  if (!existsSync(baselinePath)) {
    console.error(`❌ 缺少基线 ${BASELINE_FILE}（先跑 --update）`)
    process.exit(1)
  }

  const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'))
  const { regressions, additions, mutations } = diffSurface(baseline, current)

  for (const item of additions) console.log(`➕ ${item}`)
  if (additions.length) console.log('   （新增允许；确认后跑 --update 把基线抬上去，避免下次重复刷屏）')

  if (regressions.length || mutations.length) {
    console.error(`\n❌ v2 存量功能回退（${regressions.length + mutations.length} 项）：`)
    for (const item of regressions) console.error(`   · 回退 ${item}`)
    for (const item of mutations) console.error(`   · 高风险变更 ${item}`)
    process.exit(1)
  }

  console.log(`✅ v2 存量功能面无回退：${JSON.stringify(summarize(current))}`)
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main()
}
