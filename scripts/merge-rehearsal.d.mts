// 给 tests/ 用的类型声明（scripts/ 是 .mjs，TS 默认会报 TS7016 —— 2026-12-05 build EXIT 2 抓到的）。
// 与 scripts/merge-rehearsal.mjs 的实际导出一一对应，改导出时请同步这里。

export type MergeStatus =
  | 'OK'            // 干净合并
  | 'DOCS_RESOLVED' // 仅文档冲突，已按主线解决并继续累积
  | 'CONFLICT'      // 有代码冲突，已 abort，累积状态未变
  | 'ALREADY'       // 相对主线已合入（ahead=0 且 behind=0）
  | 'MISSING'       // 远程不存在该分支

export interface RehearsalResult {
  /** 有 PR 号时为 `#110 feat/xxxx`，否则为分支名 */
  branch: string
  status: MergeStatus
  /** 全部冲突文件 */
  conflicts: string[]
  /** 代码类冲突文件 */
  codeConflicts?: string[]
  /** 文档类冲突文件 */
  docConflicts?: string[]
  note?: string
}

export interface ConflictClasses {
  docs: string[]
  code: string[]
}

export function parseConflicts(output: string): string[]
export function classifyConflicts(files: readonly string[]): ConflictClasses
export function isAlreadyMerged(counts: string): boolean
export function parseRemoteBranches(raw: string): string[]
