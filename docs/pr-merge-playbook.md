# 11 个 open PR 的合并手册（#99 ~ #110）

**文档日期**：2026-12-05
**维护人**：大白（💎）
**适用对象**：要 review / 合入这批 PR 的人（首选教链）
**依据**：全部结论来自 2026-12-05 在 `/tmp/jv2-land` 临时 worktree 上的**实际合并演练**，不是推演。

---

## 一、为什么需要这份文档

`#99 ~ #110` 共 **11 个 PR、50 个 commit、约 3.8 万行新增**，全部 `base: explorer-v2`，
已经积压了 2 周（最早 #99 是 11-21）。它们**不是互相独立的**——
后一个 PR 的分支是从前一个的基础上切出来的，所以：

- 单独 review 任何一个都看不出整体是否自洽；
- **合并顺序错了会白做**（后面的分支「已经包含」前面的改动，git 会当成空 merge 或重复冲突）；
- 每个 PR 都改了 `docs/feature-roadmap.md` 的同一张表，**逐个人工 merge 会撞 11 次**。

所以需要一份「按什么顺序合、哪里会撞、撞了怎么解」的手册。

---

## 二、全部合并只撞 1 处真实代码冲突

按创建时间顺序合并（99 → 110），实测结果：

| 顺序 | PR | 分支 | 冲突 |
|---|---|---|---|
| 1 | #99 | `feat/block-by-hash` | ✅ 无 |
| 2 | #100 | `feat/recipient-jns-and-wj-limits` | ✅ 无 |
| 3 | #101 | `feat/p5-2-address-assets` | ✅ 无 |
| 4 | #102 | `feat/1124-daily` | ✅ 无 |
| 5 | #103 | `feat/1125-daily` | ❌ **`src/utils/cryptojunks.ts` add/add**<br>❌ `tests/cryptojunks.spec.ts` add/add<br>❌ `package.json` content |
| 6 | #104 | `fix/1127-stale-account-4100` | ✅ 无 |
| 7 | #105 | `feat/1128-daily` | ✅ 无 |
| 8 | #106 | `feat/1129-daily` | ✅ 无 |
| 9 | #107 | `feat/1130-daily` | ✅ 无 |
| 10 | #109 | `feat/1201-daily` | ✅ 无 |
| 11 | #110 | `feat/1204-daily` | ✅ 无 |

**除 #103 外全部干净合并。** 这是个好消息，也说明「积压 11 个 PR 所以不敢合」的担心被高估了。

> 上表可用一条命令复现（2026-12-05 新增，已实测输出与上表一致）：
> ```bash
> node scripts/merge-rehearsal.mjs
> ```
> 它只输出三态，**不替你解冲突**——「#101 与 #103 两套都要留」是读代码得出的结论，
> 脚本推不出来。另见 §九。

> 注：`docs/feature-roadmap.md` 与 `docs/v1-parity-checklist.md` 每个 PR 都改，
> 但**它们不是这次合并的障碍**——见 §四，处理方式是「以主线为准 + 合完全量重算」。

---

## 三、唯一的真冲突：#101 与 #103 各自造了一个 `cryptojunks.ts`

### 根因

两个 PR 都在做 CryptoJunks，但做的事不同、**没有互相看到对方**：

| | #101 `feat/p5-2-address-assets` | #103 `feat/1125-daily` |
|---|---|---|
| 目的 | 地址页的 CryptoJunks **墙**（缩略图 + 金标/稀有度角标） | CryptoJunks **全量浏览页**（P5-4，三条路由） |
| 数据来源 | 运行时 `fetch('/reference/punks/golden_idx.json')` | 编译期常量 `src/data/crypto-junks-golden.ts`（由脚本从同一份 JSON 生成） |
| 导出 | `decorateJunk` / `parseJunkReference` / `RARITY_EMOJI` / `RARITY_LABEL` / `junkPageId` / `JUNK_TOTAL_SUPPLY` | `pageKind` / `rarityOf` / `isGolden` / `pageTokenIds` / `buildPageNav` / `junkStats` / `parseJunkMetadata` / `pagePath` / `sealedLabel` … |
| 行数 | 118 | 249 |
| 用例 | 18 条 | 42 条（含 65 条合并后） |

**导出交集只有 1 个：`JunkRarity`（同名同义的类型别名）。**

### 结论：两套都要，不是二选一

它们服务**两个不同的视图**，函数不重叠：

- `CryptoJunksWall.vue`（地址页）→ 用 #101 的 `decorateJunk(...)`
- `CryptoJunks.vue`（浏览页 / P5-4）→ 用 #103 的 `pageTokenIds(...)`

删掉任何一边都会让对应视图编译不过。

### 解法（已实施并验证）

把两个文件**拼成一个**，只删重复的 `JunkRarity` 声明（保留 #103 那份，因为它在文件靠前、
且 #101 的用法是纯结构性使用，不依赖声明位置）。文件头写清合并来历。

合并后：
- `src/utils/cryptojunks.ts` 383 行
- `tests/cryptojunks.spec.ts` 510 行 / **65 条用例全绿**
- `package.json`：`smoke:p5-2` 与 `smoke:cryptojunks` 两个 script **都保留**（各自指向自己的脚本）

### 一个必须先知道的取舍

合并后同一份数据存在**两种加载方式**（运行时 JSON / 编译期常量）。
这不算 bug，但**后续应收敛**——建议让地址页也改用编译期常量版，
可省掉一次 `/reference/punks/golden_idx.json` 请求，且与浏览页行为一致。

⚠️ **不要把这个收敛混进合并里做**。合并的目标是「让两个 PR 都能进去且都能跑」，
收敛是独立改动，混在一起会让 review 无法分辨「这是合并解冲突还是新功能」。

---

## 四、文档冲突：不要逐个人工解，按主线为准重算

11 个 PR 都往 `docs/feature-roadmap.md` 的 §一 状态总览表追加行，
每个 PR 的表格编号都基于「自己切分支时」的主线状态。逐个 merge 会冲突 10 次，
而且**解错会静默丢行**。

### 实际做法

1. 合并时 `docs/feature-roadmap.md` / `docs/v1-parity-checklist.md` **一律取主线版本**
   （合并演练中用的 `merge=ours` 驱动，仅为演练效率，**不要提交到仓库**）。
2. 全部合完后，**一次性重算并补登记**：
   ```bash
   ls src/views/*.vue | wc -l          # 实际视图数
   for f in src/views/*.vue; do        # 找漏登记
     b=$(basename $f); grep -q "\`$b\`" docs/feature-roadmap.md || echo "MISSING $b"
   done
   npm run check:roadmap               # 门禁会精确报出漏项
   ```
3. 演练中实测：合完 11 个后只有 **1 个视图漏登记**（`CryptoJunks.vue`），
   其余 22 个条目主线本来就有。补 1 行 + 把自检数字 22/35 改成 23/36 即可。

> 这个「只漏 1 个」的结果值得记：**文档冲突看着吓人，实际信息量很小**。
> 真正需要人判断的只有 #103 那处代码冲突。

---

## 五、演练结果（可作为「合完后应该是什么样」的验收基线）

在 `/tmp/jv2-land` 从 `explorer-v2`（`c216a60`）出发，按 §二 顺序合并 11 个 PR：

```
合并后 commit 数：9（#102/#103/#105/#106/#107/#109/#110 各带多个始 commit，其余单 commit）

npm run build          → EXIT 0
npx vitest run         → 588 passed (39 files)
node --test tests/jvaddress.test.ts → 3 passed
合计                    → 591 条
npm run check:roadmap  → 23 个视图 / 36 个模块 / 0 漏项
```

⚠️ **591 不等于「基线 430 + 各 PR 新增之和」**：
- 11 个 PR 各自都把 `docs/feature-roadmap.md` 的「当前基线」行往自己的数字上改，
  合并后这行必然错，**必须按实测重写**（`check:baseline` 会强制拦截）。
- #103 的 `cryptojunks.spec.ts` 从 42 条变 65 条（合并了 #101 的 18 条，
  另有 5 条重复覆盖被保留），所以不能简单相加。

**验收口径**：合完后以 `npm run check:baseline` 的实际输出为准，写回文档，而不是拿本文件的 591 当标准答案。

---

## 六、建议的合并方式

### 方案 A（推荐）：按顺序逐个合入，只有 #103 需要手工解冲突

```bash
git checkout explorer-v2 && git pull
for pr in 99 100 101 102; do
  gh pr merge $pr --merge        # 或网页点 Merge
done
# 到 #103 时：手工解 cryptojunks 冲突（见 §三），或让作者 rebase 后重推
```

### 方案 B：#103 的作者先 rebase

让 #103 的作者自己 `git rebase origin/explorer-v2`（此时 #101 已合入），
在自己分支上解掉 `cryptojunks` 冲突再推。#103 就会变成干净可合的 PR。

**建议 B**：冲突的语义判断（两套要不要都留）应该由写代码的人做，不该由合并者猜。
本文档 §三 的结论可以直接给作者当依据。

### 不建议：一次全并成一个大 PR

11 个 PR 覆盖 P5-1 ~ P5-8，一次全并会让「出问题定位到哪个功能」变得不可行，
而且违背每个批次独立可验收的立项原则。

---

## 七、合并前后必须做的事

### 合并前

- [ ] 确认 `#107`（合约验证）带进来的 `public/contracts/*.sol` 共 **18 个文件、21705 行**
      是否**应该进仓库**。#107 的 additions 是 **24271 行**，绝大部分是这些 sol 源码。
      ✅ 已扫过一遍：`private key` / `mnemonic` / `secret` / `password` / 64 位 hex 的命中
      只有 6 处，全部是字节码注释里的 `0x00:0x1f | size of b | 0x000…020` 这类说明文字，
      **无私钥、无助记词、无 API key**。可以随 PR 进仓库。
- [ ] `#107` 还改了 `.gitignore`，确认没有把该提交的东西忽略掉。

### 合并后

- [ ] `npm run build` EXIT 0
- [ ] `npx vitest run` 全绿
- [ ] `npm run check:roadmap`（补登记后）
- [ ] `npm run check:baseline` → **按实测数字重写** `docs/feature-roadmap.md` 的基线行
- [ ] `npm run check:parity` / `npm run check:surface`（#110 带的两个门禁）
- [ ] **翻转 parity manifest 状态**：这 11 个 PR 合入后，
      `docs/reference/v1-parity-manifest.json` 里 6 个 `missing` / 4 个 `partial`
      **必须按实际情况翻转**。#110 的门禁设计就是这样：路由一出现，`missing` 会立刻报错
      （见 #110 的「missing 就是连页面都没有」语义收死）。
      **漏翻会红，这是好事**。

---

## 八、这份手册没解决的问题

- **双跑逐页对照仍未做**。合完 11 个 PR 之后才是做这件事的时机（现在做要对着
  一份还没合入的主线，白做）。本机 Playwright 的 Chromium 在 macOS 11 上
  缺 `LocalAuthenticationEmbeddedUI` 无法启动（已实测），需要人工或换机器。
- **`ContractTool.vue` / `CoreAssetsPanel.vue` 仍在 ALLOWLIST**，11 个 PR 里
  #106 又改了 `ContractTool.vue`（加事件面板），合入后要重新看行数是否还超限。

---

## 九、配套工具

`scripts/merge-rehearsal.mjs`（本分支新增）：

```bash
node scripts/merge-rehearsal.mjs                  # 试合全部 open PR（走 GitHub API，无需 gh CLI）
node scripts/merge-rehearsal.mjs --branches a b   # 只试指定分支
node scripts/merge-rehearsal.mjs --json           # 机器可读
node scripts/merge-rehearsal.mjs --keep           # 保留 worktree 供人工继续解
```

三态语义：

| 状态 | 含义 | 该怎么办 |
|---|---|---|
| `OK` | 干净合并 | 直接合 |
| `DOCS_RESOLVED` | 只有 `docs/*.md` 类冲突，已按主线版本自动解决**并继续累积** | 合完后一次性重算路线图（§四） |
| `CONFLICT` | 有代码（含 `package.json`）冲突，已 abort | 必须人读代码决定（§三） |

⚠️ 它**只报告、不判断**。`package.json` 被刻意归为「代码」而不是文档：
它的冲突是两个 script 条目互斥，合错会静默少一个命令。

⚠️ 按序累积是关键：脚本必须让「仅文档冲突」的分支继续进入累积状态，
否则后面依赖它的分支会看不到真实冲突（第一版就栽在这里，输出「0 个代码冲突」）。

---

*最后更新：2026-12-05（大白 💎）—— 首版。全部结论来自 `/tmp/jv2-land` 实际合并演练，
合并后 build/vitest/roadmap 三项门禁实跑记录见 §五。同日补 §九 配套工具
`scripts/merge-rehearsal.mjs`，一条命令可复现 §二 的表格。*
