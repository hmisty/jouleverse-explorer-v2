#!/usr/bin/env node
/**
 * 合并演练器：在临时 worktree 里按顺序试合一批分支，报告每一处冲突。
 *
 * 为什么需要它：
 *   2026-12-05 手工演练了 11 个 open PR 的合并，#99~#110 共 3.8 万行。
 *   结论「只有 1 处真冲突」是靠一遍遍手工 merge / abort 试出来的，一小时只能做一次。
 *   下次 PR 攒到 5 个以上又要重来，而且**上一个人踩到的冲突点不会留在任何地方**。
 *
 *   本脚本把那次的动作固化：不进主仓库、不动当前分支、结果可复现。
 *
 * 用法：
 *   node scripts/merge-rehearsal.mjs                     # 试合所有 base 为 explorer-v2 的 open PR
 *   node scripts/merge-rehearsal.mjs --branches a b c    # 试合指定分支
 *   node scripts/merge-rehearsal.mjs --keep              # 保留 worktree 供人工继续
 *   node scripts/merge-rehearsal.mjs --json              # 机器可读输出
 *
 * 输出：每个分支 tri-state —— OK / CONFLICT（附文件清单）/ SKIP（已在主线里）
 *
 * ⚠️ 它**不会**告诉你冲突怎么解。语义判断必须由人做：
 *    #101 与 #103 都造了 cryptojunks.ts，脚本只会说「add/add 冲突」，
 *    「两套都要留」是读代码得出的结论，不是脚本能推的。
 */

import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const BASE = 'explorer-v2'

function git(args, opts = {}) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts })
}

function gitOrNull(args) {
  try {
    return git(args)
  } catch {
    return null
  }
}

/**
 * 列出 **open PR** 的分支名。
 *
 * 为什么不用 `git ls-remote --heads`：那会把这套 fork 里 37 个历史分支全捞出来，
 * 其中大部分已经合入（2026-12-05 实测：37 个里 16 干净 + 18 仅文档 + 2 冲突，
 * 噪声把真正的 open PR 淹掉了）。
 *
 * 用 GitHub REST API 取 `state=open`，无需 gh CLI（这台机器没装）。
 * 无网络时退回全部分支并明确警告——**宁可有噪声，也不要假装没有 PR**。
 */
async function listOpenPrBranches() {
  const url = 'https://api.github.com/repos/hmisty/jouleverse-explorer-v2/pulls?state=open&per_page=100'
  try {
    const res = await fetch(url, { headers: { accept: 'application/vnd.github+json' } })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const prs = await res.json()
    const mine = prs.filter((p) => p.base?.ref === BASE)
    return mine.map((p) => ({ branch: p.head.ref, pr: p.number })).reverse() // 旧的先合
  } catch (e) {
    console.error(`⚠️ GitHub API 不可用（${e.message}），退回本地全部 origin 分支——会有已合入分支的噪声`)
    const raw = gitOrNull(['ls-remote', '--heads', 'origin'])
    if (!raw) throw new Error('无法读取 origin 分支列表')
    return parseRemoteBranches(raw).filter((b) => !b.startsWith('fs/')).map((branch) => ({ branch, pr: null }))
  }
}

/** 纯函数：从 `git ls-remote --heads` 输出解析分支名（可单测，不碰网络） */
export function parseRemoteBranches(raw) {
  return raw
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [, ref] = line.split('\t')
      return ref?.replace('refs/heads/', '') ?? ''
    })
    .filter(Boolean)
}

/** 纯函数：从 git merge 的 stderr/stdout 里抽出冲突文件（可单测） */
export function parseConflicts(output) {
  const files = new Set()
  for (const line of output.split('\n')) {
    const m = /^CONFLICT \([^)]+\): (?:Merge|Add\/add) conflict in (.+)$/.exec(line.trim())
    if (m) files.add(m[1].trim())
  }
  return [...files].sort()
}

/**
 * 纯函数：把冲突文件分成「文档」与「代码」两类。
 *
 * 为什么必须分：
 *   11 个 PR 每个都往 docs/feature-roadmap.md 追加行，逐个 merge 会撞 10 次。
 *   如果只报「11 个里 11 个冲突」，结论就是「不敢合」；
 *   分开之后是「10 个只有文档冲突，1 个有代码冲突」——
 *   前者合完全量重算一次即可（见 docs/pr-merge-playbook.md §四），
 *   后者才需要人读代码做语义判断。这两类的工作量差一个数量级。
 *
 * 判据只看扩展名，不看路径深度，避免漏判新增的 .md / .json 清单。
 */
export function classifyConflicts(files) {
  // ⚠️ package.json 必须算「代码」：它的冲突是 script 条目互斥，
  //    和文档那种「两边都追加了一行表格」不是一回事，合错会静默少一个命令。
  const isDoc = (f) => f !== 'package.json' && (/\.(md|txt)$/i.test(f) || f.startsWith('docs/'))
  return {
    docs: files.filter(isDoc),
    code: files.filter((f) => !isDoc(f)),
  }
}

/**
 * 纯函数：判断一个分支相对主线是否「已合入」。
 * ahead+behind 都为 0 → 已合入（或因分支就是主线）。
 */
export function isAlreadyMerged(counts) {
  const [ahead, behind] = counts.split(/\s+/).map(Number)
  return ahead === 0 && behind === 0
}

async function main() {
  const argv = process.argv.slice(2)
  const keep = argv.includes('--keep')
  const asJson = argv.includes('--json')
  const bIdx = argv.indexOf('--branches')
  let items
  if (bIdx >= 0) {
    items = argv.slice(bIdx + 1).filter((a) => !a.startsWith('--')).map((branch) => ({ branch, pr: null }))
  } else {
    items = await listOpenPrBranches()
  }
  const branches = items.map((i) => i.branch)

  if (branches.length === 0) {
    console.error('没有待试合的分支')
    process.exit(1)
  }

  const wt = mkdtempSync(join(tmpdir(), 'jv2-rehearsal-'))
  const results = []
  let cleanedUp = false

  const cleanup = () => {
    if (cleanedUp) return
    cleanedUp = true
    gitOrNull(['worktree', 'remove', '--force', wt])
    rmSync(wt, { recursive: true, force: true })
  }
  process.on('exit', cleanup)
  process.on('SIGINT', () => {
    cleanup()
    process.exit(130)
  })

  try {
    git(['worktree', 'add', '--detach', wt, BASE])
    const run = (args, opts) => execFileSync('git', args, { cwd: wt, encoding: 'utf8', ...opts })

    for (const { branch, pr } of items) {
      const label = pr ? `#${pr} ${branch}` : branch
      const ref = `origin/${branch}`
      if (!gitOrNull(['rev-parse', '--verify', ref])) {
        results.push({ branch: label, status: 'MISSING', conflicts: [] })
        continue
      }

      const counts = git(['rev-list', '--left-right', '--count', `${BASE}...${ref}`]).trim()
      if (isAlreadyMerged(counts)) {
        results.push({ branch: label, status: 'ALREADY', conflicts: [] })
        continue
      }

      let output = ''
      let ok = true
      try {
        run(['merge', '--no-ff', '-m', `rehearsal: ${branch}`, ref], { stdio: ['ignore', 'pipe', 'pipe'] })
      } catch (e) {
        ok = false
        output = `${e.stdout ?? ''}${e.stderr ?? ''}`
      }

      if (ok) {
        results.push({ branch: label, status: 'OK', conflicts: [] })
      } else {
        const files = parseConflicts(output)
        const { docs, code } = classifyConflicts(files)

        if (code.length > 0) {
          // 代码冲突：abort，累积状态保持不变。后续分支会继续基于「不含本分支」的状态试合，
          // 这是刻意的——代码冲突需要人先解，不能假装它已经进去了。
          results.push({ branch: label, status: 'CONFLICT', conflicts: files, codeConflicts: code, docConflicts: docs })
          run(['merge', '--abort'], { stdio: 'ignore' })
        } else {
          // 仅有文档冲突：**必须继续累积**，否则会和手工演练得出相反结论。
          //
          // 2026-12-05 的教训：第一版脚本在这里 abort，于是 #100 的代码没进去，
          // #103 试合时看不到 cryptojunks 冲突，脚本报「0 个代码冲突」——
          // 而真实按序合并会撞。**假绿比报错危险得多。**
          //
          // 处理方式与 docs/pr-merge-playbook.md §四 一致：文档取主线（--ours），
          // 标记 DOCS_RESOLVED，让代码继续累积。
          for (const f of docs) {
            run(['checkout', '--ours', '--', f], { stdio: 'ignore' })
            run(['add', '--', f], { stdio: 'ignore' })
          }
          run(['commit', '--no-edit'], { stdio: 'ignore' })
          results.push({
            branch: label,
            status: 'DOCS_RESOLVED',
            conflicts: files,
            codeConflicts: [],
            docConflicts: docs,
            note: '文档冲突已按主线版本自动解决并继续累积，合完后需一次性重算',
          })
        }
      }
    }
  } finally {
    if (keep) console.error(`\nworktree 保留在：${wt}（--keep）`)
    else cleanup()
  }

  if (asJson) {
    console.log(JSON.stringify(results, null, 2))
  } else {
    const bad = results.filter((r) => r.status === 'CONFLICT')
    const docsOnly = results.filter((r) => r.status === 'DOCS_RESOLVED')
    for (const r of results) {
      const mark = { OK: '✅', ALREADY: '⏭️ ', MISSING: '❓', DOCS_RESOLVED: '📄', CONFLICT: '❌' }[r.status] ?? '?'
      console.log(`${mark} ${r.branch}  ${r.status}`)
      for (const f of r.codeConflicts ?? []) console.log(`     ↳ 代码 ${f}`)
      if (r.status === 'DOCS_RESOLVED') console.log(`     ↳ 仅文档（已按主线解决并继续）：${(r.docConflicts ?? []).join(', ')}`)
    }
    const ok = results.filter((r) => r.status === 'OK').length
    console.log(`\n合计 ${results.length} 个分支：${ok} 干净合并 / ${docsOnly.length} 仅文档冲突 / ${bad.length} 有代码冲突`)
    if (bad.length > 0) {
      console.log('\n⚠️ 代码冲突的语义解法脚本给不了，必须读代码判断。见 docs/pr-merge-playbook.md。')
      process.exitCode = 2
    } else if (docsOnly.length > 0) {
      console.log('\nℹ️ 文档冲突按「以主线为准 + 合完一次性重算」处理，见 docs/pr-merge-playbook.md §四。')
    }
  }
}

const invokedDirectly = process.argv[1] && process.argv[1].endsWith('merge-rehearsal.mjs')
if (invokedDirectly) main()
