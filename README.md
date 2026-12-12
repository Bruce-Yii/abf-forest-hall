# ABF 森林展厅 · 小岛认领

> 北京 ABF 青年社区 · 第四期 AI 向善提案挑战赛 · 颁奖礼互动
> **颁奖礼：2026-12-13 20:00（线上腾讯会议，500-600 人）**

---

## 这是什么

颁奖礼当晚，79 个参赛作品的选手扫码进入「小岛」（社区森林），输入邀请函上的 12 位暗号，认领属于自己的那棵树。

**业务目标只有一个**：13 号晚上，让到场的人把树认领掉，当场成为社区会员。衡量指标是认领成功数。

---

## 现在跑起来

```bash
npm install
node server.cjs        # 8788
# 打开 http://127.0.0.1:8788/
```

**需要**：Node 18+、PostgreSQL 14+、数据库 `abf_forest`。

**环境变量**：

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | `8788` | 服务端口 |
| `DATABASE_URL` | `postgresql://postgres:123456@127.0.0.1:5432/abf_forest` | 数据库 |
| `ADMIN_KEY` | 随机生成（每次重启都变） | 运营后台 key，**现场前必须固定** |
| `CORS_ORIGIN` | `*` | 部署后设成正式域名 |
| `PG_POOL_MAX` | `20` | 连接池 |

---

## 目录

```
server.cjs              Node 后端：13 个 API + 静态兜底 + brotli + 限流 + 安全头
admin.html              运营补录后台
hall/
  index.local.html      主页面（唯一的入口，1 MB 单文件）
  index.html            15 号溯源组的线上原样（参考用，不对外暴露）
  forest_works_79.json  79 棵树的数据（静态只读，267 KB）
  claim_code_hashes.json 188 条暗号哈希（只存 SHA-256，不存明文）
  models/*.glb          5 个树种模型
  img/                  封面 66 / 截图 298 / 小程序码 3 / 老海报 37
  vendor/three/         three.js r160（本地，不走 CDN）
works_79.json           评审基准表原始数据（22 列）
build79v2.cjs           从台账生成 forest_works_79.json 的脚本
extract-images.cjs      从 base64 抽图的脚本
extract-glb.cjs         把内联 GLB 抽成文件的脚本
```

---

## 认领链路

```
① 扫码  ?code=P6W9-UFQC-49JF
② 载入 79 棵树 + 188 条哈希 + 认领记录
③ 哈希查表 → 定位到树
④ 镜头推到那棵树
⑤ 暗号预填进认领框，地址栏擦码（防截图转发）
⑥ 打名字 → 认领
⑦ 首次认领选树种（5 选 1）
⑧ POST /api/claim（服务端 UNIQUE(code_hash) 去重）
⑨ 认领演出（转圈 + 发光）
⑩ 成功弹窗（社区群二维码 + 恢复码）
⑪ 签发 256-bit token + 6 个恢复码（HttpOnly cookie）
```

**四态**：待认领 / 已认领 / 码无效 / 观众。观众态**没有认领入口**（PRD：「没有认证码的人不出现认领入口，避免现场反复解释」）。

---

## 暗号规则

| 项 | 值 |
|---|---|
| 长度 | 12 位 |
| 字符集 | `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`（无 0/O/1/I） |
| 显示 | `XXXX-XXXX-XXXX` |
| 规范化 | trim → 去 `-` 和空白 → 大写 |
| 哈希 | `sha256('abf-island-claim-v1:' + 规范化后的码)` |

**验证向量**：`abcd-2345-efgh` → `7f4710dc0b544a3fa838c990715673103ca1bd6583630a9fbc52c9cb5b8f7f18`

**188 条覆盖 79 棵树**：1 条→28 棵、2 条→20、3 条→13、4 条→9、5 条→9。0 孤儿 0 遗漏。

---

## API

### 读

| 接口 | 说明 |
|---|---|
| `GET /api/health` | 健康检查 + 连接池状态 |
| `GET /api/trees` | 79 棵树（基线 + 编辑覆盖层 merge） |
| `GET /api/claims` | 全部认领记录 |
| `GET /api/events?limit=N` | 互动记录（limit 1~1000，非法值 400） |
| `GET /api/stats` | pv / uv / 峰值 / 失败率 / 时间线 |

### 写

| 接口 | 说明 |
|---|---|
| `POST /api/claim` | 认领。成功返回 token + 6 个恢复码 |
| `POST /api/event` | 投票 / 留言 / 年轮刻写 |
| `POST /api/track` | 埋点（**不限流**） |

### 编辑（有树的人改自己的作品）

| 接口 | 说明 |
|---|---|
| `GET /api/me` | 我能编辑的树 + 覆盖层 + 恢复码剩余 |
| `PATCH /api/tree/:key` | 改字段。乐观锁，冲突 409 + 当前值 |
| `DELETE /api/tree/:key/edit` | 撤销某字段，回到台账基线 |
| `POST /api/tree/:key/upload` | 上传图片（multipart，5 MB/张，15 MB/树） |
| `POST /api/tree/:key/recovery` | 重新生成 6 个恢复码 |
| `POST /api/recover` | 恢复码换设备 |
| `POST /api/me/revoke` | 退出这台设备 |
| `GET /api/upload/:id` | 读上传的图片 |

### 运营后台（`?key=<ADMIN_KEY>`）

| 接口 | 说明 |
|---|---|
| `GET /api/admin/stats` | 已认领 / 未认领 / 失败码 / 峰值 |
| `GET /api/admin/claims` | 全部记录（分页 + 筛选） |
| `POST /api/admin/claim` | 手动补录（绕过暗号） |
| `DELETE /api/admin/claim/:id` | 撤销一条（释放暗号） |
| `GET /api/admin/export` | 导出 CSV |

---

## 安全

| 项 | 做法 |
|---|---|
| 暗号 | 只存 SHA-256，不存明文；地址栏擦码 |
| 编辑凭证 | 256-bit opaque token，库里只存 SHA-256，HttpOnly + SameSite=Lax + 30 天 |
| 恢复码 | 6 个一次性码，库里只存 SHA-256，绑 `claim_id`（不互踢队友） |
| 字段白名单 | 服务端强校验。`work_no` / 队名 / 赛道 / 机构 / 题目 **不可改** |
| 乐观锁 | 单条 SQL `UPDATE ... WHERE revision=$client RETURNING`，0 行 = 409 |
| 上传配额 | 事务里 `FOR UPDATE` 锁树，5 MB/张、15 MB/树 |
| XSS | 4 条注入路径全堵，66 处 `esc()` |
| 限流 | 写接口 300 次/分/（IP+UA）。**读接口和埋点不限流**（500 人同时逛是正常流量） |
| 安全头 | `X-Content-Type-Options` / `X-Frame-Options` / `Referrer-Policy` / CSP |
| 越权 | 改别人的树 → 401（不区分「不存在」和「已撤销」） |

---

## 性能

| 项 | 数值 |
|---|---|
| 首屏传输 | 1.82 MB（brotli，从 4.38 MB 降 58%） |
| loading 退场 | 679 ms（分帧建树，每帧 6 棵） |
| 500 并发混合读 | 500/500，p99 136 ms |
| Soak 60 秒 100 并发 | 22,742 请求 0 失败 |
| 50 抢同一暗号 | 1 成功 + 49 拒绝 |

---

## 已知的结构性缺陷

| 缺陷 | 说明 | 缓解 |
|---|---|---|
| 无账号体系 | 「本人」靠 cookie，清缓存能再认领一棵 | 运营盯后台 |
| 投票防刷靠 localStorage | 清缓存能绕过 | 明晚不严格防刷 |
| 恢复码丢了永久失权 | 只能运营补录 | 后台手动处理 |
| `DELETE /api/event/:id` 无鉴权 | 任何人可删留言 | 年轮刻写未启用 |

---

## 文档

| 文档 | 内容 |
|---|---|
| [docs/需求与验收-1213.md](docs/需求与验收-1213.md) | **唯一口径**，验收标准 A1-A10 / B1-B7 |
| [docs/产品设计-小岛认领.md](docs/产品设计-小岛认领.md) | 用户旅程、四态、暗号、ABF 绑定、后续规划 |
| [docs/开发方案-1213.md](docs/开发方案-1213.md) | 选型、压测、部署 |
| [docs/调研-原版功能与我的页-1213.md](docs/调研-原版功能与我的页-1213.md) | 原版功能清单 + 长期凭证方案 |
| [docs/文档梳理-增量-1213.md](docs/文档梳理-增量-1213.md) | 51 条冲突 + 增量内容 + 15 条待确认 |
| [docs/极端旅程-完整版-1213.md](docs/极端旅程-完整版-1213.md) | 极端场景 + 已知缺口 |
| [docs/生产验收报告-1213.md](docs/生产验收报告-1213.md) | 压测 / 安全 / 无障碍 / 兼容性 |
