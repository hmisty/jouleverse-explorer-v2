// 给 tests/ 用的类型声明（scripts/ 是 .mjs，TS 默认会报 TS7016）。
// 与 scripts/v1-parity-check.mjs 的实际导出一一对应，改导出时请同步这里。
export interface V1Route { path: string; templateUrl: string; controller: string | null }
export interface ParityEntry {
  v1Path: string
  v1Template?: string
  v2Paths: string[]
  status: 'full' | 'partial' | 'missing'
  gaps?: string[]
  expectV2Path?: string
}
export interface ParityManifest {
  routes: ParityEntry[]
  staticTools: ParityEntry[]
  summary: Record<string, number>
  summaryStaticTools: Record<string, number>
}
export interface EntryError extends Error { }
export function parseV1Routes(source: string): V1Route[]
export function normalizeV1Path(path: string): string
export function parseV2Routes(source: string): string[]
export function diffRouteSets(a: Array<{ path: string }>, b: Array<{ path: string }>): string[]
export function checkEntry(entry: Partial<ParityEntry> & { v1Path: string, status: string }, v2Routes: string[]): string[]
export function checkManifest(
  manifest: { routes: Array<Partial<ParityEntry> & { v1Path: string, status: string }>, staticTools?: Array<Partial<ParityEntry> & { v1Path: string, status: string }>, summary?: Record<string, number>, summaryStaticTools?: Record<string, number> },
  v1RoutePaths: string[],
  v2RoutePaths: string[],
): {
  errors: string[]
  staleHints: string[]
  actual: Record<string, number>
  actualStatic: Record<string, number>
  switchReady: { ready: boolean, pending: Array<ParityEntry & { group: string }> }
}
export function isSwitchReady(manifest: ParityManifest): { ready: boolean, pending: Array<ParityEntry & { group: string }> }
export function countByStatus(entries: Array<{ status: string }>): Record<string, number>
export function guessV2Path(v1Path: string): string | null
export function renderMarkdownTable(manifest: ParityManifest): string
