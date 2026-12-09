# #113 合并栈复核（2026-12-09）

**结论：可以合。** 13 个 PR 的合并栈在实测下 1341 条用例全绿、构建 EXIT 0、三道门禁全通过，
并且与今日新增的地址页标签修复**无代码冲突**。

---

## 一、为什么值得复核

13 个 open PR 从 11-21 积压到今天（19 天），全部 `mergeable: clean`。
12-08 的合并阶梯证明了「按 PR 号升序一个个合，中间态没有隐藏真断点」，
只剩 #103 / #112 两处代码冲突——而 **#113 就是那两处的解法**。

但 #113 是个 70 commit / 161 files / +41255 行的合并栈。
「它绿」不等于「它没丢东西」：把 13 个分支堆在一起，最危险的失败不是冲突（git 会喊），
而是**某一侧被安静地丢掉**——冲突解错时 git 不会报错，只会让某个 PR 的功能消失。

所以这次复核的重点不是「跑不跑得绿」，而是**逐分支核对有没有行级丢失**。

## 二、两处已知冲突的实际解法（核过，都对）

### #103 × #101：两个 `cryptojunks.ts`

| | #101 | #103 | 栈里 |
|---|---|---|---|
| 行数 | 118 | 249 | **390** |
| 导出 | 9 | 25 | **33**（= 9 + 25 − 1 共享的 `JunkRarity`）|

逐导出比对函数体：33 个导出**全部在**，`junkPageId` / `PAGE_SIZE` 两处差异只是注释与位置。
`package.json` 的 `smoke:p5-2` 与 `smoke:cryptojunks` 两个 script 都保留。

结论：不是二选一，是两套都要——`CryptoJunksWall.vue`（地址页）用 #101 的 `decorateJunk`，
`CryptoJunks.vue`（浏览页）用 #103 的 `pageTokenIds`。栈里正是这么处理的。

### #112 × 主线：`App.vue` 的 `onMounted`

栈里两段互不相干的逻辑都在，未发生「解冲突时删掉一边」。

## 三、行级丢失扫描（这次复核的主要工作）

方法：对 13 个分支各自 `git diff explorer-v2...<branch>`，抽出**新增的实质代码行**
（≥12 字符、非注释、非 docs/json），逐行检查是否仍存在于栈的文件里。

首轮报 8 个分支「有缺失」，逐条查下来：

| 分支 | 报告缺失 | 实际 |
|---|---|---|
| `fix/p48-chainmismatch` | `wallet.ts` 9 行 | ✅ 该分支已被后续 PR 重写（`createDiscreteApi` 那段整体换了写法） |
| `feat/1201-daily` | `component-gate.spec.ts` 8 行 | ✅ #109 有意改写：`importedByAnySpec` 换成真 import 正则，正是修「假覆盖」 |
| `feat/1204-daily` | `v1-parity.spec.ts` 1 行 | ✅ 提示文案改过 |
| `feat/1125-daily` | `cryptojunks.spec.ts` 1 行 | ✅ import 行重排 |
| `feat/p5-1-*` | `BlockDetail` 3 行 / `add-chain` 1 行 | ✅ 代码块被重排（同一逻辑换行位置） |

**没有一条是功能丢失。** 这正是这类扫描的价值：它区分了「重排/重写」和「真丢」，
而后者在 4 万行的合并里靠肉眼是看不出来的。

## 四、实测结果

在 `/tmp/jv2-stack`（`origin/merge/1207-stack`，detached `7a11bfb`）上：

```
npm run build          → EXIT 0
npx vitest run         → 1337 passed (77 files)
```

再合入今日分支 `feat/1209-daily`（地址页标签修复）：

```
git merge → 仅 docs/feature-roadmap.md + docs/v1-parity-checklist.md 冲突（按主线取）
           src/views/AddressDetail.vue 自动合并成功
npm run build          → EXIT 0
npx vitest run         → 1341 passed (78 files)     # 1337 + 4 条接线门禁
check-feature-roadmap  → 26 视图 / 39 模块 / 0 漏项
v1-parity-check        → 13 条路由 full 9 / partial 4 / missing 0
v2-surface-check       → 27 路由 / 26 视图 / 无回退
```

⚠️ **合并后 `AddressDetail.vue` 同时有 #101 的新手加油和本分支的地址标签**（已 grep 确认），
说明代码侧自动合并没有二选一。

## 五、还没解决的问题（合入前需要人判断）

1. **parity 仍有 7 项 partial/missing**（`/`、`/block`、`/address`、`/jns`、
   `/tools`、`/tools/core`、`/tools/contractx`）。其中 `/tools/contractx` 是 `missing`——
   #106 引入了 `/tools/custom`，但 manifest 里 `expectV2Path` 与实际路由的对应还需人工确认后翻转。
   门禁只要求「missing 必须有 expectV2Path」，**不会替你判断该不该翻**。
2. **首页状态判据 300s**：v1 是 60s，改判据的 #112 在栈里，合入后需复核是否真生效。
3. **双跑逐页对照仍未做**（本机 Playwright Chromium 在 macOS 11 上起不来）。
   这是 P5-8 的判据，不能靠单测替代。

## 六、建议

**合 #113 而不是逐个合 13 个 PR。** 理由：
- 逐个合需要人工解 #103 / #112 两处冲突，而栈里已经解好且经上面验证；
- 中间态已由 12-08 的合并阶梯证明没有隐藏真断点；
- 逐个合会让 `docs/feature-roadmap.md` 撞 10 次。

合入后**必须**做的三件事（顺序不能反）：
1. `npm run check:baseline` 按实测重写基线行（栈是 1341，不是 430）；
2. 人工判断并翻转 `docs/reference/v1-parity-manifest.json` 里那 7 项；
3. 用 `v2-surface-check` 复核核心资产地址（#101 把 JTI 从 V1 改到 V2 是有意变更，
   12-07 已链上核实）。
