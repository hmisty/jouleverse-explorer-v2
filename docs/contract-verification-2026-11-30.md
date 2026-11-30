# 合约验证实测报告（2026-11-30）

> 对象：Jouleverse 主网（chainId 3666）已登记的 19 个合约
> 方法：按部署清单的 `solcVersion / evmVersion / optimizer` 编译 `public/contracts/*.sol`，
> 与 `eth_getCode` 逐字节比对
> 复现：`node scripts/verify-contracts-reproduce.mjs`（需先下载 soljson，见脚本头部）

## 一、总体结论

**18 / 18 个可编译的合约都能从源码复现出链上运行时代码。**
第 19 个（`genesis`，创世金库）用 solc 0.4.18，没有可用的 soljson，按预期跳过。

| 结论 | 数量 | 含义 |
|---|---|---|
| `exact` | 1 | 连 CBOR 元数据都一致 —— 部署后源码一字未改 |
| `immutable-only` | 1 | 本体一致，只有 immutable 槽位不同（部署时写入） |
| `metadata-only` | 16 | 去掉元数据后本体逐字节相同 |
| `skip` | 1 | 编译器不可用（`genesis` / 0.4.18） |

唯一 `exact` 的是 **`node_staking`**（节点 PoS 质押多签）。

## 二、`immutable` 是这次最大的坑

只有 **WJ**（`0x7fba9BB9…`，Wrapped Joule）用了 `immutable`：9 个槽位。

```
2626  290  PERMIT_TYPEHASH     链上 0x6e71edae12b1b97f4d1f60370fef10105fa2faae0126114a169c64845d6126c9
2670  292  deploymentChainId   链上 0x…0e52（= 3666）
2723  294  _DOMAIN_SEPARATOR   链上 0x12139475a1e74ed70829a871f4508a326f104b…
3582  285  CALLBACK_SUCCESS    链上 0x439148f0bbc682ca079e46d6e2c2f0c1e3b820f1a291b069d8882abf8cf18dd9
（以上 4 类各出现 1~3 次，共 9 处，均 32 字节）
```

编译产物里这些位置**全是 0**，真实值由构造函数在部署时 patch 进去。

**如果不处理这一点**：WJ 会显示「验证失败，相似度约…%」，而这个结论是**错的**。
用户看到的会是「这个合约的代码和源码不一样」——比不实现验证功能更糟。

正确做法：用 solc 输出的 `evm.deployedBytecode.immutableReferences`
（`{ AST id: [{start, length}] }`）把这些区间从比对中剔除，
并在 UI 上单独说明「这几处是部署时写入的，无法从源码得出」。

⚠️ 不要用「去掉最后 106 个字符」这种土办法：那是 CBOR 元数据的长度，
跟 immutable 是两件不同的事。`node_staking` 的元数据尾巴是 104 字符，
说明这个长度本来就因编译器版本而异。

## 三、`solc@0.8.7` 这个 npm 包是坏的

```
$ npm install solc@0.8.7 && node -e "console.log(require('solc').version())"
0.7.5+commit.eb77ed08.Emscripten.clang     # ← 装的明明是 0.8.7
```

`package.json` 里写的是 `"version": "0.8.7"`，但 `soljson.js` 里是 0.7.5。

后果：用它编译 `pragma solidity ^0.8.0` 的源码会直接报
`ParserError: Source file requires different compiler version`；
如果源码 pragma 恰好兼容 0.7.5，则会**静默编出错误字节码**，然后得出「验证失败」。

**解法**：从 `binaries.soliditylang.org` 下载官方 `soljson-*.js`，
用 emscripten 自带的 `cwrap('solidity_compile', …)` 调用，不经过 npm 的 solc 包。

```js
const factory = new Function('module', 'exports', 'require', '__dirname', src)
factory(sandbox, sandbox.exports, () => {}, cacheDir)
const compile = sandbox.exports.cwrap('solidity_compile', 'string', ['string', 'number'])
const output = JSON.parse(compile(JSON.stringify(input), 0))
```

## 四、部署清单必须来自源码，不能凭印象写

第一版清单的构造参数是「按常见模板猜的」，19 条里错了 7 条：

| 合约 | 猜错的点 |
|---|---|
| `jnsvote` | 少写 2 个字符串参数（`'JNS Vote'`, `'JNSVote'`） |
| `jti2` | 4 个参数顺序全错（前两个是名字，后两个才是地址） |
| `planet` | 猜成 3 个地址，实际是 `['Planet','Planet',<address>]` |
| `jvcore` | 3 个 uint 值全错（实际 `2592000 / 86400`，不是 `15552000 / 3600`） |
| `popbadge` | 猜成 2 个地址，实际是 `['POPBadge','POP']` |
| `timelock_eco` | 管理员地址抄成了 core 的（其实相同），但 `delay` 抄错了（604800 vs 172800） |
| `vote_staking` | 地址自己「推」了一个出来，结果是个不存在的地址 |

**代价**：清单错 → 编译字节码不同 → 所有合约显示「验证失败」→ 用户以为是链上被改过。
这类错误不会崩、不会报，只会给出一致的错误结论。

对策：`tests/deployment-manifest.spec.ts` 把 v1 的真实值逐键硬编码进去做对照断言。
连测试里都不许走捷径——曾经用 `'0xDb11…'.replace('Db','B1')` 去「生成」地址，
当场被断言抓出一个不存在的地址。

## 五、三处与 v1 的有意差异

| v1 行为 | 问题 | v2 做法 |
|---|---|---|
| `removeMetadataByCBOR` 只看最后 2 字节就无条件截断 | 不带元数据的合约会被砍掉真实代码，两侧都砍后可能「验真」 | 要求截断点落在 CBOR map 首字节（`0xa1~0xa7`），否则不截 |
| 相似度按 hex 字符逐位统计，长度差重复扣分 | 整体错位后后半段碰巧相同会虚高到 90%+ | 按字节 + 最长公共前缀，单调可解释 |
| 仅一侧带元数据时也报「仅元数据哈希不同」 | 措辞与实际不符 | 新增 `asymmetricMetadata` 标记 |

## 六、未完成

- **UI 尚未接入**：本文的结论目前只体现在 `src/utils/` + 脚本层，
  `/contracts` 页面还没有「验证」按钮与结果面板。下一步接。
- **`genesis`（0.4.18）仍未解决**：solc-bin 有该版本，但 v1 的 Worker 白名单里
  注释掉了（"暂时无法支持"）。要支持需要单独验证 `multisig-wallet.sol` 在 0.4.18 下的
  编译可行性与字节码一致性。
- 未验证「源码与链上不一致」的真实样本（目前 19 个全是可复现的），
  所以「mismatch」分支只有单元测试覆盖，没有真实链实证。
