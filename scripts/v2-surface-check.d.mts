// 给 tests/ 用的类型声明（scripts/ 是 .mjs）。
export interface CoreAsset { key: string, kind: string | null, address: string | null }
export interface ToolboxContract { key: string, address: string, category: string }
export interface Surface {
  routes: string[]
  views: string[]
  designSystem: string[]
  coreAssets: CoreAsset[]
  toolboxContracts: ToolboxContract[]
}
export function parseRoutePaths(source: string): string[]
export function listViews(root?: string): string[]
export function listDesignSystem(root?: string): string[]
export function parseCoreAssets(source: string): CoreAsset[]
export function parseToolboxContracts(source: string): ToolboxContract[]
export function collectSurface(root?: string): Surface
export function diffSurface(
  baseline: Surface,
  current: Surface,
): { regressions: string[], additions: string[], mutations: string[] }
export function summarize(surface: Surface): Record<string, number>
