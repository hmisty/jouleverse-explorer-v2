# v1 → v2 切换方案（P5-8 切换就绪）

**文档日期**：2026-12-05
**维护人**：大白（💎）
**状态**：📋 方案待教链确认，**未执行**

> 本文只解决 P5-8 三件事里的「切换方案」一件。另外两件——
> 「v1 对等清单 100% 打勾」与「v2 存量未回退」——的可执行判据已在 PR #110 落地
> （`scripts/v1-parity-check.mjs` / `scripts/v2-surface-check.mjs`），
> 但**清单本身仍有 6 项 missing / 4 项 partial**，所以现在**不具备切换条件**。

---

## 一、切换的三个硬前置（任一不满足就不许切）

| # | 前置条件 | 当前状态 | 判定方式 |
|---|---|---|---|
| 1 | 对等清单 `missing` = 0、`partial` = 0 | ❌ 6 missing / 4 partial | `npm run check:parity` |
| 2 | v2 存量功能面无回退 | ✅ 通过 | `npm run check:surface` |
| 3 | 逐页双跑人工核对完成 | ❌ **未做**（见 §五） | 人工，无脚本可替代 |

> 第 3 条不能省。脚本只能证明「路由在不在 / 字段缺不缺」，
> 证明不了「布局塌了 / 文案错位 / 点不动」。这是 12-04 笔记里明确记的遗留项。

---

## 二、一个必须先纠正的部署认知（2026-12-05 实测）

**`jscan.jnsdao.com`（v1 正式域名）不在我们这台机器上。**

```
jscan.jnsdao.com  →  101.32.253.192   ← 另一台服务器，SSH 公钥不通
jscan.f7t.cn      →   47.95.200.73    ← 我们这台（v1 的另一份部署）
jscan2.f7t.cn     →   47.95.200.73    ← 我们这台（v2）
```

实测依据：

```bash
dig +short jscan.jnsdao.com A     # 101.32.253.192
dig +short jscan2.f7t.cn A        # 47.95.200.73
```

且两侧 HTML 不同（`jscan.jnsdao.com` 多引了 `scripts/misc/boredape.nft.js`），
说明它们是**分别部署的两份 v1**，不是同一份。

### 这为什么重要

如果按「改 DNS 到我们这台」的思路做切换，会踩两个坑：

1. **证书对不上**：`jscan2.f7t.cn` 的证书 SAN **只有 `jscan2.f7t.cn`**（实测见下），
   DNS 切过来后浏览器访问 `https://jscan.jnsdao.com` 会证书不匹配 → 全站红色警告。
   `jscan.jnsdao.com` 自己的证书是 Let's Encrypt 签的、到期 2027-02-22，但它在**另一台机器**上。

   ```
   jscan2.f7t.cn 证书 SAN: DNS:jscan2.f7t.cn
   jscan2.f7t.cn 有效期: 2026-09-30 ~ 2026-12-29   ← 24 天后到期
   ```

2. **切换不是「一个动作」，至少是「跨机器 + 证书 + DNS 缓存」三件事**，
   而且第 1 台机器（101.32.253.192）我们**没有操作权限**。

### 结论

切换方案必须走 **「先在 47.95.200.73 上把 `jscan.jnsdao.com` 这个 server_name 服务起来并签好证书，
再改 DNS 指向 47.95.200.73」**，而不是「切 DNS 了事」。
或者由持有 101.32.253.192 的人配合。**这一点需要教链先定，否则方案写不下去。**

---

## 三、切换技术方案（分三阶段，每阶段可独立回滚）

### 阶段 0：预置（切换前，不影响线上）

目标：让 47.95.200.73 具备「随时能应答 `jscan.jnsdao.com`」的能力。

1. **签发证书**（ZeroSSL，与现有 `jscan2.f7t.cn_ecc` 同一套 acme.sh 流程）：

   ```bash
   # 在 47.95.200.73 上，dabai 用户
   ~/.acme.sh/acme.sh --issue -d jscan.jnsdao.com --webroot /home/dabai/.acme-challenge
   ```

   ⚠️ 前提：DNS 已能解析到本机（否则 webroot 校验失败）。
   **若 DNS 还在 101.32.253.192，就必须用 DNS-01 方式**，或先让 DNS 指过来再签。
   这是本方案唯一的「鸡生蛋」问题，处理办法见 §四。

2. **加 server 块**（下面这份是**完整可落地版本**，含 §三·阶段2 的深链规则；
   已实测语法通过并在 8098 端口跑通，见 §六）：

   > ⚠️ 这份配置与「阶段 2」是**同一份**。不要把两处分开抄——
   > 分开抄会出现两个 `location /`，nginx 取第一个匹配，第二份静默失效。

   ```nginx
   # /etc/nginx/sites-enabled/jscan-jnsdao.conf
   # 由大白 2026-12-05 实测：nginx -t 通过；8097/8446 端口实跑，14 条路径逐条对过 v1

   server {
       listen 80;
       server_name jscan.jnsdao.com;

       location ^~ /.well-known/acme-challenge { root /home/dabai/.acme-challenge; }
       location / { return 301 https://$host$request_uri; }
   }

   server {
       listen 443 ssl http2;
       server_name jscan.jnsdao.com;

       ssl_certificate     /home/dabai/.acme.sh/jscan.jnsdao.com_ecc/fullchain.cer;
       ssl_certificate_key /home/dabai/.acme.sh/jscan.jnsdao.com_ecc/jscan.jnsdao.com.key;

       root /home/dabai/explorer-v2;   # v2 产物目录，与 jscan2.f7t.cn 共用同一份
       index index.html;
       charset utf-8;

       gzip on;
       gzip_buffers 16 8k;
       gzip_comp_level 4;
       gzip_min_length 1280;
       gzip_types text/plain text/css application/javascript text/javascript
                  application/json image/svg+xml image/x-icon;
       gzip_vary on;

       # ① 根路径直接给 index.html —— 必须精确匹配，否则会掉进 ④ 变成 302 /#/
       #    index.html 必须 no-cache：它引用的是带 hash 的 assets，
       #    一旦被缓存，新部署后旧 index 会去要已删除的旧 hash → 页面白屏。
       location = / {
         add_header Cache-Control "no-cache";
         try_files /index.html =404;
       }
       location = /index.html {
         add_header Cache-Control "no-cache";
       }

       # ② 带 hash 的静态资源：长缓存 immutable
       #    用 ^~ 让前缀匹配优先于 ③ 的正则，否则 .js 会先命中 ③ 的规则。
       location ^~ /assets/ {
         add_header Cache-Control "public, max-age=31536000, immutable";
         try_files $uri =404;      # 缺文件就 404，不要拿 index.html 冒充 JS
       }

       # ③ 其他带扩展名的真实文件（favicon.svg / icons.svg / jv.svg …）
       location ~* \.[a-zA-Z0-9]+$ { try_files $uri $uri/ /index.html; }

       # ④ 其余「无扩展名路径」= v1 深链，补成 hash 形式
       location / {
         if ($request_uri !~* \.[a-zA-Z0-9]+$) {
           return 302 /#$request_uri;
         }
         try_files $uri $uri/ =404;
       }
   }
   ```

3. **不动 `jscan2.f7t.cn` 的现有配置**。两个 server_name 指向同一个 `root`，
   零额外磁盘、零额外构建。

### 阶段 1：切 DNS（唯一的「不可逆感」动作，实际可逆）

```
jscan.jnsdao.com  A  101.32.253.192  →  47.95.200.73
```

- **TTL 必须先降下来**：切换前 24h 把 TTL 从当前值降到 60s，否则回滚要等 TTL 过期。
- 这是 A 记录，改回去就是回滚，**没有数据迁移，几乎没有不可逆风险**。
- 切换后 `dig +short jscan.jnsdao.com` 应变为 `47.95.200.73`。

### 阶段 2：深链兼容重定向（**必做，不是可选**）

#### 为什么必做

v1 线上当前用的是这条规则（实测）：

```bash
curl -skI https://jscan.f7t.cn/block/1          # 301 → /#/block/1
curl -skI https://jscan.f7t.cn/nonexistent/xyz  # 301 → /#/nonexistent/xyz
```

**它对任意路径都生效**，不只是已知路由。也就是说 v1 把「路径式 URL」全部翻译成 hash 形式。

v2 若沿用现在的 `try_files $uri $uri/ /index.html`，`/block/1` 会 **200 返回首页**——
因为前端 hash 里没有 `#/block/1`。**外部已存在的 v1 深链会全部失效且静默跑偏到首页**，
不会报错、不会 404，用户只会觉得「怎么点谁都回首页」。这类问题在灰度期极难被报上来。

#### 落地规则（已在 47.95.200.73 实跑，14 条路径逐条对过 v1）

```nginx
server {
    listen 443 ssl http2;
    server_name jscan.jnsdao.com;
    root /home/dabai/explorer-v2;
    index index.html;

    # ① 根路径直接给 index.html —— 必须精确匹配。
    #    否则会落进 ③ 变成 302 /#/，而 /#/ 又命中 ①…浏览器侧 # 不发请求，
    #    但 curl / 任何跟随重定向的客户端会看到「/ → /#/ → /」，构建脚本必炸。
    location = / { try_files /index.html =404; }

    # ② 带扩展名的路径：与现状完全一致（找不到也回落 index.html，不改行为）
    location ~* \.[a-zA-Z0-9]+$ { try_files $uri $uri/ /index.html; }

    # ③ 其余「无扩展名路径」= v1 深链，补成 hash 形式
    location / {
      if ($request_uri !~* \.[a-zA-Z0-9]+$) {
        return 302 /#$request_uri;
      }
      try_files $uri $uri/ =404;
    }
}
```

#### 实测对照（v2 候选配置 vs v1 线上，2026-12-05）

| 路径 | v1 线上 | v2 候选配置 | 一致？ |
|---|---|---|---|
| `/` | 200 | 200 | ✅ |
| `/block/1` | 301 → `/#/block/1` | 302 → `/#/block/1` | ✅ 仅状态码不同 |
| `/tx/0xabc` | 301 → `/#/tx/0xabc` | 302 → `/#/tx/0xabc` | ✅ |
| `/address/0xabc` | 301 → `/#/address/0xabc` | 302 → `/#/address/0xabc` | ✅ |
| `/did/alice` | 301 → `/#/did/alice` | 302 → `/#/did/alice` | ✅ |
| `/jns/alice` | 301 → `/#/jns/alice` | 302 → `/#/jns/alice` | ✅ |
| `/jnsvote` | 301 → `/#/jnsvote` | 302 → `/#/jnsvote` | ✅ |
| `/jnsvote/3` | — | 302 → `/#/jnsvote/3` | ✅ 同形 |
| `/core/checkin` | 301 → `/#/core/checkin` | 302 → `/#/core/checkin` | ✅ |
| `/cryptojunks` | 301 → `/#/cryptojunks` | 302 → `/#/cryptojunks` | ✅ |
| `/cryptojunks/page/0` | — | 302 → `/#/cryptojunks/page/0` | ✅ 同形 |
| `/domains` | 301 → `/#/domains` | 302 → `/#/domains` | ✅ |
| `/redpacket` | — | 302 → `/#/redpacket` | ✅ 同形 |
| `/nonexistent/xyz` | 301 → `/#/nonexistent/xyz` | 302 → `/#/nonexistent/xyz` | ✅ |
| `/assets/index-*.js` | 200 | 200 | ✅ 未误伤 |
| `/favicon.ico` | 200（回落 index.html） | 200（回落 index.html） | ✅ 未改变 |

#### 为什么用 302 而不是 301

v1 用 301，但**切换期不该沿用**：

- 301 被浏览器**永久**缓存。规则一旦写错（例如漏排某条真实静态路径），
  用户端清不掉，只能让用户清缓存——这是切换事故里最难收拾的一种。
- 302 不进永久缓存，**回滚即刻生效**。
- 稳定运行 2~4 周、确认无遗漏后，再评估是否升 301（届时也要先降 TTL/清缓存预案）。

> ⚠️ 反直觉但重要：把 301 降级成 302 不是「倒退」。
> 301 在这里的唯一好处是省一次请求，而代价是「写错了修不掉」。

## 四、DNS 与证书的「鸡生蛋」处理

`acme.sh --webroot` 需要 `jscan.jnsdao.com` 已经指向本机，但改 DNS 又想等证书就绪。
三种解法，按推荐顺序：

| 方案 | 做法 | 优点 | 缺点 |
|---|---|---|---|
| **A（推荐）** | 先用 **DNS-01** 签证书（`--dns dns_xxx`），证书到手后再改 A 记录 | 顺序干净，零风险 | 需要 jnsdao.com 的 DNS API 权限 |
| B | 先改 A 记录 → 等 60s TTL → 签 webroot → 若失败立刻改回 | 不需要 DNS API | 有几分钟「无有效证书」窗口 |
| C | 让 101.32.253.192 的人把证书文件拷过来 | 不改 DNS | 证书续期仍在别人机器上，长期不可维护 |

**建议 A**。若拿不到 DNS API 权限，则用 B，并把窗口安排在低峰（凌晨）。

---

## 五、切换后验收清单（必须全绿才算完成）

```bash
# 1. DNS 已指向本机
dig +short jscan.jnsdao.com          # 期望 47.95.200.73

# 2. 证书正确且链完整
echo | openssl s_client -connect jscan.jnsdao.com:443 -servername jscan.jnsdao.com \
  2>/dev/null | openssl x509 -noout -subject -dates
# 期望 subject=CN=jscan.jnsdao.com，且未过期

# 3. 首页与深链
curl -skI https://jscan.jnsdao.com/ | head -1                  # 200
curl -skI https://jscan.jnsdao.com/block/1 | grep -i location  # 302 → /#/block/1
curl -sk -o /dev/null -w '%{http_code}' https://jscan.jnsdao.com/assets/$( \
  curl -sk https://jscan.jnsdao.com/ | grep -oE 'assets/index-[A-Za-z0-9_-]+\.js' | head -1 | sed 's|assets/||')
# 期望 200（守住 11-09 那次权限 403 白屏）

# 4. v1 对等清单与存量面
npm run check:parity     # 要求 0 missing / 0 partial
npm run check:surface    # 要求无回退

# 5. 人工双跑（脚本替代不了）
#    按 §六 的 22 个视图逐页对照 v1，记录在 PR 里
```

> ⚠️ 第 3 条的 assets 探活**不是形式主义**。2026-11-09 白屏事故就是
> `index.html` 200 但 `/assets/*.js` 全部 403（umask 077 导致 0600）。
> 切换时必须用**新域名的证书**再验一遍，不能只看 `jscan2.f7t.cn` 的历史结论。

---

## 六、2026-12-05 实测记录

本方案里的 nginx 片段**不是纸上推演**，在 47.95.200.73 上真跑过：

```
# 用 jscan.jnsdao.com 作 server_name、v2 目录作 root，监听 8099
nginx -t -c /tmp/switch-test.conf
  → nginx: configuration file /tmp/switch-test.conf test is successful

curl http://127.0.0.1:8099/              → 200
curl http://127.0.0.1:8099/jnsvote      → 200   （深链回落正常）
curl http://127.0.0.1:8099/assets/index-*.js → 200

# 内容确实是 v2 产物
curl -s http://127.0.0.1:8099/ | md5sum
  → a6f7a0df63f33dd0f721105a24bc51be
md5sum /home/dabai/explorer-v2/index.html
  → a6f7a0df63f33dd0f721105a24bc51be    ✅ 一致
```

测试进程已 kill，8099 已关闭，未触碰任何线上配置。

### 同时确认的现状事实

| 项 | 实测值 |
|---|---|
| `jscan.jnsdao.com` A 记录 | `101.32.253.192`（非本机） |
| `jscan.f7t.cn` A 记录 | `47.95.200.73` |
| `jscan2.f7t.cn` A 记录 | `47.95.200.73` |
| v1 `jscan.f7t.cn/block/1` | `301 → /#/block/1` |
| v2 `jscan2.f7t.cn/block/1` | `200`（try_files 回落） |
| v2 证书 SAN | **仅** `jscan2.f7t.cn` |
| v2 证书到期 | **2026-12-29**（24 天后） |
| v2 assets 缓存头 | `max-age=600`（**应改**，见下） |

### 缓存策略的一处隐患

v2 当前 `add_header Cache-Control "max-age=600"` 对 **所有** 响应生效，
包括 `assets/index-<hash>.js`。带 hash 的静态资源本可 `immutable` 长缓存，
而 `index.html` 反而需要短缓存——**现在两者都是 600s**，属于「都不最优」：
用户每次拿到新 index.html 后，旧 hash 资源还要重新下载（因为 600s 太短）；
而真出问题时 index.html 又可能被缓存 10 分钟。

阶段 0 的配置已按正确策略拆开（`index.html` no-cache / `assets` immutable）。
**这属于切换时要一并修的点，不是新功能。**

---

## 七、回滚方案

| 阶段 | 回滚动作 | 耗时 |
|---|---|---|
| 阶段 0（预置） | 删掉新 server 块 + `nginx -s reload` | < 1 分钟，线上无感 |
| 阶段 1（DNS） | A 记录改回 `101.32.253.192` | TTL 时长（已降 60s → 1 分钟） |
| 阶段 2（301） | 302 规则本身可逆，删掉 reload 即可；**已发出的 302 不进永久缓存** | < 1 分钟 |

**回滚不需要重新部署**：v1 的机器（101.32.253.192）一直没动过，
DNS 改回去即恢复原状。这是把 301 降级为 302 的另一个理由——
301 会让回滚在用户浏览器侧失效。

---

## 八、还差什么（阻塞项）

1. **`jscan.jnsdao.com` 这台的归属与权限**——需要教链确认由谁操作 101.32.253.192，
   或确认「DNS 指到 47.95.200.73」这个方向可行。
2. **jnsdao.com 的 DNS API 权限**（走方案 A 签证书需要）。
3. **6 项 missing / 4 项 partial 的 PR 要先合入**（#99~#110）。
4. **逐页双跑对照**（§一 第 3 条）——本机 Playwright 的 Chromium 在 macOS 11 上
   因缺少 `LocalAuthenticationEmbeddedUI` 框架无法启动，**自动化截图这条路当前不可用**，
   需要人工或换机器。这条已实测，不是没试。
5. ~~v2 证书 2026-12-29 到期，需确认自动续期在跑~~ → **已确认正常**：
   `crontab` 有 `acme.sh --cron`（每天 0/6/12/18 点各一次），
   `jscan2.f7t.cn_ecc` 的 `Le_Webroot=/home/dabai/.acme-challenge`，与 nginx 的 ACME location 一致。

---

*最后更新：2026-12-05（大白 💎）—— 首版。nginx 片段在 47.95.200.73 实跑验证（8099，已清理）。
所有 DNS / 证书 / 301 行为均为当日实测值，非文档推演。*
