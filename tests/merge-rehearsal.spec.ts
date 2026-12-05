// @vitest-environment node
// merge-rehearsal 的纯函数用例。
//
// 为什么要测这三个函数：这个脚本的**整个价值**在于「报出来的冲突是真是假」。
// 第一版在「仅文档冲突」时直接 abort，导致后面的代码冲突看不见，
// 输出「0 个代码冲突」——和手工演练结论相反。假绿比报错危险得多。
//
// 这三个函数就是把「真假」拆开来判断的地方，必须锁住：
//   parseConflicts    抽文件清单
//   classifyConflicts 分「文档 / 代码」——分错就把代码冲突报成文档冲突
//   isAlreadyMerged   判已合入——判错会把已合入分支当成可合，或反之

import { describe, expect, it } from 'vitest'
import {
  classifyConflicts,
  isAlreadyMerged,
  parseConflicts,
  parseRemoteBranches,
} from '../scripts/merge-rehearsal.mjs'

describe('parseConflicts — 从 git merge 输出抽冲突文件', () => {
  it('content 与 add/add 两种都要认', () => {
    const out = [
      'Auto-merging docs/feature-roadmap.md',
      'CONFLICT (content): Merge conflict in docs/feature-roadmap.md',
      'CONFLICT (add/add): Merge conflict in src/utils/cryptojunks.ts',
      'Automatic merge failed; fix conflicts and then commit the result.',
    ].join('\n')
    expect(parseConflicts(out)).toEqual(['docs/feature-roadmap.md', 'src/utils/cryptojunks.ts'])
  })

  it('同一文件多次报冲突只算一次', () => {
    const out = [
      'CONFLICT (content): Merge conflict in a.ts',
      'CONFLICT (content): Merge conflict in a.ts',
    ].join('\n')
    expect(parseConflicts(out)).toEqual(['a.ts'])
  })

  it('修饰类型（delete/modify 等）也要认，不能只匹配 content', () => {
    const out = 'CONFLICT (modify/delete): Merge conflict in src/x.ts'
    expect(parseConflicts(out)).toEqual(['src/x.ts'])
  })

  it('无冲突输出返回空数组（不能抛错）', () => {
    expect(parseConflicts('')).toEqual([])
    expect(parseConflicts('Merge made by the \'ort\' strategy.')).toEqual([])
  })

  it('🔴 只有 "CONFLICT" 字样但不是 git 的格式，不得误判', () => {
    // 提交信息里出现 CONFLICT 是常见的，不能把它当成冲突
    expect(parseConflicts('rehearsal: CONFLICT (content) in docs/x.md')).toEqual([])
  })
})

describe('classifyConflicts — 文档 vs 代码', () => {
  it('docs/ 下的与 *.md / *.txt 是文档', () => {
    const { docs, code } = classifyConflicts(['docs/feature-roadmap.md', 'README.md', 'NOTES.txt'])
    expect(docs).toHaveLength(3)
    expect(code).toHaveLength(0)
  })

  it('源码与测试是代码', () => {
    const { docs, code } = classifyConflicts(['src/utils/a.ts', 'tests/b.spec.ts'])
    expect(docs).toHaveLength(0)
    expect(code).toEqual(['src/utils/a.ts', 'tests/b.spec.ts'])
  })

  it('🔴 package.json 必须算代码，不能因为它是 .json 就算文档', () => {
    // 它的冲突是 script 条目互斥，合错会静默少一个命令，跟「两边各追加一行表格」完全不同
    const { docs, code } = classifyConflicts(['package.json'])
    expect(code).toEqual(['package.json'])
    expect(docs).toHaveLength(0)
  })

  it('docs/ 下的 .json 算文档（如 parity manifest）', () => {
    const { docs } = classifyConflicts(['docs/reference/v1-parity-manifest.json'])
    expect(docs).toHaveLength(1)
  })

  it('混合输入分离干净，且不丢文件', () => {
    const input = ['docs/a.md', 'package.json', 'src/x.ts', 'tests/y.spec.ts', 'docs/b.json']
    const { docs, code } = classifyConflicts(input)
    expect([...docs, ...code].sort()).toEqual([...input].sort())
    expect(code).toEqual(['package.json', 'src/x.ts', 'tests/y.spec.ts'])
  })

  it('空输入不抛错', () => {
    expect(classifyConflicts([])).toEqual({ docs: [], code: [] })
  })
})

describe('isAlreadyMerged — 判定已合入', () => {
  it('ahead=0 behind=0 是已合入', () => {
    expect(isAlreadyMerged('0\t0')).toBe(true)
    expect(isAlreadyMerged('0 0')).toBe(true)
  })

  it('🔴 只有 behind>0 不是已合入（分支落后主线，但仍带独有改动）', () => {
    // 这是最容易搞反的一条：behind>0 只说明分支旧，不代表它的改动已进主线
    expect(isAlreadyMerged('0\t5')).toBe(false)
  })

  it('ahead>0 一定不是已合入', () => {
    expect(isAlreadyMerged('3\t0')).toBe(false)
    expect(isAlreadyMerged('3\t5')).toBe(false)
  })
})

describe('parseRemoteBranches — ls-remote 输出解析', () => {
  it('去掉 refs/heads/ 前缀，保留分支名里的斜杠', () => {
    const raw = [
      'aaa\trefs/heads/explorer-v2',
      'bbb\trefs/heads/feat/1125-daily',
      'ccc\trefs/heads/fix/a/b',
    ].join('\n')
    expect(parseRemoteBranches(raw)).toEqual(['explorer-v2', 'feat/1125-daily', 'fix/a/b'])
  })

  it('空行与尾随换行不产生空分支名', () => {
    expect(parseRemoteBranches('aaa\trefs/heads/x\n\n')).toEqual(['x'])
  })

  it('空输出返回空数组', () => {
    expect(parseRemoteBranches('')).toEqual([])
  })
})
