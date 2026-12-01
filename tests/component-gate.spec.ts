// @vitest-environment node
// 组件层门禁（2026-12-01 新增）
//
// 背景：src/components/ 整体长期无门禁——三道闸都只扫 src/views/：
//   · check-feature-roadmap.ts 只遍历 src/views 的 .vue
//   · route-gap.spec.ts 的可达性 BFS 从 src/main.ts + src/router 出发，
//     views 是终点，components 只作为中途节点被顺带读到，从不校验
//   · 没有任何 spec 强制「新组件必须有测试」
// 于是新增一个组件、不写测试、不登记路线图，三道闸照样全绿。
// 11-28 / 11-29 / 11-30 连记了三次，2026-11-17 的 ContractTool revert 解码
// 线上 bug 就是这个洞放进去的（673 行组件、10 行纯函数、无一条测试）。
//
// 本门禁的判据（刻意宽松，先挡住「零成本就能做」的部分）：
//   1) 凡被 src/views 或 src/components 里**别的文件**引用的组件，
//      必须至少有一个 tests/*.spec.ts 直接 import 它。
//   2) 纯逻辑组件（<script setup> 里没有 defineProps 的展示型除外）不做例外：
//      确实测不了的，用 ALLOWLIST 显式登记原因，登记项必须真实存在，
//      且一旦补上测试就必须从 allowlist 移除（反向断言，防止清单腐烂）。
//
// 为什么不用「组件必须有 spec」一刀切：ContractTool.vue 这类 648 行、
// 深度绑定钱包与 RPC 的交互组件，硬测只能测到模板渲染，反而制造假覆盖。
// 正确的做法是**把纯逻辑抽出去**（pin-panel / revert / abi-decode 都是这么做的），
// 所以本门禁的核心不是逼人写组件测试，而是把「哪些组件还没被任何测试触达」变成可见数字。

import { expect, it } from 'vitest'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(__dirname, '..')
const COMPONENTS_DIR = join(ROOT, 'src/components')
const TESTS_DIR = join(ROOT, 'tests')

/** 明确豁免的组件：写明为什么现在测不了、以及替代覆盖点在哪 */
const ALLOWLIST: Record<string, string> = {
  'ContractTool.vue':
    '648 行，钱包签名 + 事件订阅 + multicall 全在这里；纯逻辑已抽到 utils/revert.ts（14 条用例）与 utils/abi-decode.ts（14 条用例）。组件层本体待拆分后补测。',
  'CoreAssetsPanel.vue':
    '434 行资产面板，6 类资产各自依赖不同合约读取；纯逻辑部分在 utils/jns-holdings.ts 与 utils/amount-dual.ts 有覆盖。组件本体待按资产类型拆分。',
}

const listSpecs = () => readdirSync(TESTS_DIR).filter(n => n.endsWith('.spec.ts') || n.endsWith('.test.ts'))

/** 某组件是否被任何 spec 直接 import */
function importedByAnySpec(component: string): boolean {
  const needles = [
    `components/${component}`,
    `components/${component.replace(/\.vue$/, '')}`,
  ]
  for (const spec of listSpecs()) {
    const text = readFileSync(join(TESTS_DIR, spec), 'utf8')
    if (needles.some(n => text.includes(n))) return true
  }
  return false
}

/** 某组件是否被 src 下其它文件引用（即真的在用，不是死文件） */
function usedInSrc(component: string): boolean {
  const name = component.replace(/\.vue$/, '')
  const scan = (dir: string): boolean => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (scan(p)) return true
        continue
      }
      if (!/\.(vue|ts)$/.test(entry.name)) continue
      if (p.endsWith(`components/${component}`)) continue
      const text = readFileSync(p, 'utf8')
      if (text.includes(`components/${component}`) || new RegExp(`\\b${name}\\b`).test(text)) return true
    }
    return false
  }
  return scan(join(ROOT, 'src'))
}

it('src/components 下被使用的组件必须至少有一个 spec 直接引用它，或显式登记盲区', () => {
  const components = readdirSync(COMPONENTS_DIR).filter(n => n.endsWith('.vue'))
  expect(components.length).toBeGreaterThan(0) // 空目录不得假绿

  const uncovered: string[] = []
  for (const c of components) {
    if (!usedInSrc(c)) continue // 死文件交给别的门禁，不在这里重复管
    if (importedByAnySpec(c)) continue
    if (c in ALLOWLIST) continue
    uncovered.push(c)
  }

  expect(
    uncovered,
    uncovered.length
      ? `以下组件既没有被任何 spec 引用，也没有登记盲区原因：\n  ${uncovered.join('\n  ')}\n` +
        `请补一条 tests/xxx.spec.ts 直接 import 该组件，或把纯逻辑抽到 src/utils/ 再测；\n` +
        `确实测不了的，在 tests/component-gate.spec.ts 的 ALLOWLIST 里写明原因与替代覆盖点。`
      : undefined,
  ).toEqual([])
})

it('ALLOWLIST 里登记的组件必须真实存在（防止清单腐烂成幽灵条目）', () => {
  for (const name of Object.keys(ALLOWLIST)) {
    expect(existsSync(join(COMPONENTS_DIR, name)), `ALLOWLIST 里的 ${name} 在 src/components 下不存在`).toBe(true)
  }
})

it('已补上测试的组件必须从 ALLOWLIST 移除（否则清单会掩盖真实覆盖）', () => {
  const stale = Object.keys(ALLOWLIST).filter(c => importedByAnySpec(c))
  expect(
    stale,
    stale.length
      ? `${stale.join(', ')} 已有 spec 引用，请从 ALLOWLIST 中删除——残留条目会让「尚未覆盖」的数字长期失真。`
      : undefined,
  ).toEqual([])
})

it('ALLOWLIST 每条都写了原因（不得留空占位）', () => {
  for (const [name, reason] of Object.entries(ALLOWLIST)) {
    expect(reason.trim().length, `${name} 的豁免原因不能为空`).toBeGreaterThan(10)
    // 要求指明替代覆盖点：要么提到 tests/ 里的某个 spec，要么提到 utils/ 里的某个模块
    expect(/tests\/|utils\//.test(reason), `${name} 的豁免原因需指明替代覆盖点（tests/ 或 utils/）`).toBe(true)
  }
})

it('门禁自身有效性：删掉任一 spec 的引用应让 uncovered 变非空（用假组件验证判据）', () => {
  // 直接验证判据函数，而不是伪造整个目录：造一个必然没被引用的名字
  const fake = 'ThisComponentHasNoSpec.vue'
  expect(importedByAnySpec(fake)).toBe(false)
  // 反过来：真实被引用的组件必须为 true（否则判据恒假，门禁形同虚设）
  expect(importedByAnySpec('AddressWithLabel.vue')).toBe(true)
  expect(importedByAnySpec('JNSVoteGuide.vue')).toBe(true)
})
