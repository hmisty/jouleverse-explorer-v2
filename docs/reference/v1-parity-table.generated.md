<!-- 由 scripts/v1-parity-check.mjs --markdown 生成，请勿手改 -->

| v1 路由 | v2 对应 | 对等状态 |
|---|---|---|
| `/` | `/` | 🟡 部分（2 项缺口） |
| `/block/:blockId` | `/block/:number` | 🟡 部分（1 项缺口） |
| `/tx/:transactionId` | `/tx/:hash` | ✅ 对等 |
| `/address/:addressId` | `/address/:address` | 🟡 部分（5 项缺口） |
| `/did/:jnsId` | ❌ 无 | ❌ 缺失 |
| `/cryptojunks` | ❌ 无 | ❌ 缺失 |
| `/cryptojunks/page/:pageId` | ❌ 无 | ❌ 缺失 |
| `/cryptojunks/page/:pageId/id/:junkId` | ❌ 无 | ❌ 缺失 |
| `/redpacket` | ❌ 无 | ❌ 缺失 |
| `/redpacket/:redpacketId` | ❌ 无 | ❌ 缺失 |
| `/jns/:jnsId` | `/jns/:name` | 🟡 部分（3 项缺口） |
| `/jnsvote` | `/jnsvote` / `/jnsvote/:id` | ✅ 对等 |
| `/core/checkin` | `/core/checkin` | ✅ 对等 |

| v1 工具页 | v2 对应 | 对等状态 |
|---|---|---|
| `/tools/index.html` | `/tools` | 🟡 部分（1 项缺口） |
| `/tools/core/index.html` | `/tools/contract/:key` | 🟡 部分（2 项缺口） |
| `/tools/contractx/index.html` | ❌ 无 | ❌ 缺失（1 项缺口） |
| `/tools/airdrop/merkle-proof-generator.html` | `/tools/merkle` | ✅ 对等 |

**合计**：13 条 v1 路由（full 3 / partial 4 / missing 6）；工具页 4 个（full 1 / partial 2 / missing 1）。
**尚未切换就绪**：还有 13 项未打勾。
