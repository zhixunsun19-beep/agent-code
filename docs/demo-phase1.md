# Phase 1 端到端演示脚本（对应 PROJECT.md §55）

> 对应 `docs/PROJECT.md` 第 **55** 节现场 Demo。  
> 现行产品（C12e / C13）把原文的「下单 → 商家看见」拆成两步：顾客先点 **「确认下单」**（`confirmed`，厨房/admin **看不见**），再点 **「提交给厨房」**（`submitted`，admin 约 **5 秒内**看见）。  
> **不要改** `PROJECT.md` §55 原文；本文件是可照着念的操作脚本。

---

## 1. 演示目标

证明这条链路成立：

```text
种子码 / 下载 QR（可选）
        ↓
扫码或打开 URL
        ↓
Resolve（店名 + 桌号）
        ↓
Context + Session
        ↓
Chat → Recommend → Draft
        ↓
Confirm（确认下单）
        ↓
Submit（提交给厨房）
        ↓
Admin 看见订单
```

| §55 步骤 | 现行产品怎么对应 |
|---|---|
| ① 扫码 | 无痕打开 `http://localhost:3000/a/AC-T00003`（与扫码等价；真机扫码见下文「手机扫码」） |
| ② 知道店/桌 | 页顶显示「川味小馆」「3 号桌」，与 `GET /api/codes/AC-T00003` 一致 |
| ③ 原话需求 | 「三个人，预算300，不吃辣，第一次来。」→ 工具推荐，服务端算价 |
| ④ 推荐 | 草稿卡：菜名 / 份数 / 单价 / 小计 / 合计清楚；不超预算、无辣 |
| ⑤ 改忌口 | 「一个人不吃香菜。」→ 相关菜备注「不要香菜」或等价 |
| ⑥ 方案更新 | 卡片与⑤一致 |
| ⑦「下单」 | 说「下单」后点 **确认下单** → `confirmed`；**admin 仍看不到** |
| ⑧ 创建订单 | 点 **提交给厨房** → `submitted`；顾客页进入已交列表 |
| ⑨ 商家看见 | `http://localhost:3001/` 约 5 秒内出现该单（桌号、末 6 位、菜、合计） |

演示码固定用种子启用码 **`AC-T00003`**（3 号桌 · 川味小馆）。

---

## 2. 冷启动（本机）

本机若已有可用的 `.env`（尤其已接 DeepSeek），**不要覆盖、不要提交**。没有再复制：

```bash
cp -n .env.example .env
```

核对（真模型验收时改成你的 DeepSeek 配置；不要把 key 发到群里）：

| 变量 | 演示常用值 |
|---|---|
| `DATABASE_URL` | `postgres://agentcode:agentcode@localhost:5432/agentcode` |
| `ADMIN_TOKEN` | 填你 `.env` 里的值；模板默认是 `change-me-to-a-long-random-string`。**打进页面，不要发到群里** |
| `WEB_BASE_URL` | `http://localhost:3000` |
| `API_BASE_URL` | `http://localhost:4000` |
| `MODEL_PROVIDER` | 本机 DeepSeek 验收用真模型；CI / 云端冒烟用 `fake` |

```bash
pnpm install --frozen-lockfile
docker compose up -d
pnpm db:migrate
pnpm db:seed
pnpm dev
```

### 端口

| 服务 | 地址 | 用途 |
|---|---|---|
| web | http://localhost:3000 | 顾客端 |
| admin | http://localhost:3001 | 商家厨房订单板 |
| api | http://localhost:4000 | Fastify；`GET /health` → `{ "ok": true }` |
| postgres | localhost:5432 | 用户/库/密码均为 `agentcode` |

### 常用真实入口（与代码一致）

| 用途 | 方法 / URL |
|---|---|
| 顾客落地 | `http://localhost:3000/a/AC-T00003` |
| 解析码 | `GET /api/codes/:codeId`（公开） |
| 建会话 | `POST /api/sessions` body `{ "codeId": "AC-T00003" }` |
| 对话 | `POST /api/sessions/:sessionId/messages` |
| 草稿 | `GET /api/sessions/:sessionId/draft-order`（含 `draft_order` + `submitted_orders`） |
| 确认 | `POST /api/sessions/:sessionId/orders/:orderId/confirm` body `{}` |
| 提交 | `POST /api/sessions/:sessionId/orders/:orderId/submit` body `{}` |
| 厨房列表 | `GET /api/admin/orders`，头 `Authorization: Bearer <ADMIN_TOKEN>` |
| 单码二维码 | `GET /api/admin/codes/:codeId/qr.png`（需 admin token） |
| 批量 ZIP | `GET /api/admin/qr/batch.zip`（需 admin token） |

### 失败常见原因

| 现象 | 先查 |
|---|---|
| 页面打不开 / 解析失败 | Postgres 没起；未 `db:migrate` / `db:seed`；`pnpm dev` 没起齐 |
| 后台 401 /「口令错误」 | 输入框里的口令与 `.env` 的 `ADMIN_TOKEN` 不一致；无痕窗 sessionStorage 被清掉需重输 |
| 确认后商家「看不见」 | **正常**：只 `confirmed` 时厨房 API 不含该单；必须再点「提交给厨房」 |
| 提交后仍看不见 | 等满约 5 秒轮询；或确认是否真的点了提交；错 token |
| 对话不像真人推荐 | `MODEL_PROVIDER=fake` 是冒烟用；本机现场演示请用 DeepSeek |
| 旧会话/旧草稿干扰 | **关掉所有无痕窗口**再新开；或换一张桌码 |

---

## 3. 角色与窗口

准备两个浏览器窗口：

1. **商家（普通窗口）**：打开 `http://localhost:3001/`  
   - 在「管理员口令」输入框填入你 `.env` 的 `ADMIN_TOKEN`（模板默认 `change-me-to-a-long-random-string`）  
   - 点「保存并查看」→ 应看到厨房订单页（可先空，或只有旧单）  
   - **截一张商家起始列表**，便于对照第⑨步新单出现。

2. **顾客（无痕窗口）**：  
   - 先**关掉所有无痕窗口**，再新开一个无痕  
   - 打开 `http://localhost:3000/a/AC-T00003`

不要把口令贴到群里；口令存在 admin 页的 `sessionStorage`，关标签即丢。

---

## 4. 逐步操作 ①–⑨

### 总览表

| 步 | 你做什么 | 预期 |
|---|---|---|
| ① | 无痕打开顾客 URL（或扫码） | 进入对话落地页 |
| ② | 看页顶 | 「川味小馆」+「3 号桌」+「营业中」 |
| ③ | 发送原话 | 出推荐/工具调用；不超 300 元、无辣 |
| ④ | 看草稿卡 | 菜名份数单价小计合计清楚，有「确认下单」按钮 |
| ⑤ | 发送「一个人不吃香菜。」 | 改单；相关菜出现备注 |
| ⑥ | 看卡片 | 与⑤一致 |
| ⑦ | 说「下单」并点「确认下单」 | 状态「已确认（还可改）」；商家页**仍无此单** |
| ⑧ | 点「提交给厨房」 | 进入已交列表；显示订单号末 6 位 |
| ⑨ | 看商家页 | 约 5 秒内出现：桌号、末 6 位、菜、合计 |

---

### ① 打开 / 扫码进落地页

**你说什么：** 无（操作）。

**点什么：** 无痕地址栏打开：

```text
http://localhost:3000/a/AC-T00003
```

**看哪里：** 顾客页顶栏 + 欢迎语气泡。

**预期：** 进入对话 UI；欢迎语类似「你好，我是 3 号桌的点餐助手」。

**失败排查：** 404 / `code_not_found` → 重跑 `pnpm db:seed`；连不上 → 确认 `pnpm dev` 与 Postgres。

**验收口径：** 无痕打开该 URL **即算第①步通过**。真机扫码是可选加分（见第 5 节）。

---

### ② 能看出店名与桌号

**你说什么：** 无。

**点什么：** 无。

**看哪里：** 页顶 `h1` 与副标题。

**预期：**

- 店名：**川味小馆**
- 桌号：**3 号桌**
- 状态：**营业中**

可与公开接口对照（应一致）：

```bash
curl -s http://localhost:4000/api/codes/AC-T00003 | jq .
```

期望字段含 `restaurant.name = "川味小馆"`、`table.label = "3"`。

---

### ③ 原话：「三个人，预算300，不吃辣，第一次来。」

**你说什么（原话照念）：**

```text
三个人，预算300，不吃辣，第一次来。
```

**点什么：** 发送。

**看哪里：** 助手回复 + 随后出现的推荐/草稿卡。

**预期：**

- 模型走推荐工具；单价/合计由**服务端**按菜单库计算  
- 总价 ≤ 300 元（30000 分）  
- 不含辣菜（`spicyLevel > 0` 的菜不应入选）  
- 人数语境为 3 人

**失败排查：** 假模型不会自然语言理解——本机请用 DeepSeek。若真模型偶发超预算/含辣，可再说一次「不要辣，总价别超过 300」，或取消草稿后重来。

---

### ④ 推荐 / 草稿卡清楚

**你说什么：** 无（核对 UI）。

**点什么：** 无。

**看哪里：** 草稿卡片表格。

**预期：** 表头为「菜名 / 份数 / 单价 / 小计」；底部「合计：X 元」；底部有黑色按钮 **「确认下单」**。价格与助手文案中的账目一致（服务端 `bill_text`）。

---

### ⑤ 「一个人不吃香菜。」

**你说什么（原话照念）：**

```text
一个人不吃香菜。
```

**点什么：** 发送。

**看哪里：** 助手是否调用改单；草稿卡菜品下的「备注：…」。

**预期：** 相关菜出现「不要香菜」或等价备注；或换掉含香菜菜品。备注不改变价格规则，只传给后厨。

**说明：** 云端假模型冒烟**不**依赖这句自然语言；本机 DeepSeek 现场演示必须说这句。

---

### ⑥ 卡片与⑤一致

**你说什么：** 无。

**点什么：** 无。

**看哪里：** 同一张草稿卡。

**预期：** 备注/菜品变更已反映在卡上；合计仍合理；仍显示「确认下单」（若仍是 `draft`）。

---

### ⑦ 「下单」+ 点「确认下单」→ `confirmed`；admin 仍看不到

**你说什么：**

```text
下单
```

**点什么：** 等助手回复后，在草稿卡上点 **「确认下单」**。

**看哪里：**

- 顾客卡：应变为「已确认（还可改）」，并可能显示「大约还可改 N 秒」；按钮变为 **「提交给厨房」**  
- 商家普通窗：列表**不应**出现这张新单

**预期：** 状态 `confirmed`。厨房 `GET /api/admin/orders` **不含**该 `orderId`。

可用（把 token 换成你的，勿贴群）：

```bash
curl -s -H "Authorization: Bearer $ADMIN_TOKEN" \
  http://localhost:4000/api/admin/orders | jq '.orders | length'
```

**失败排查：** 按钮点不动 → 是否已在发送中；点了仍像草稿 → 看网络面板 confirm 是否 200。

**必贴群图之一：** ⑦ 确认后的顾客卡。

---

### ⑧ 点「提交给厨房」→ `submitted`

**你说什么：** 无（或口头说「提交」）。

**点什么：** 点 **「提交给厨房」**。

**看哪里：** 顾客页已交列表；气泡提示含「已提交给厨房（订单号末 6 位：……）」。

**预期：** 状态 `submitted`；该单从「当前确认卡」沉入已交列表。

**必贴群图之一：** ⑧ 提交后的顾客卡 / 已交列表。

---

### ⑨ admin:3001 约 5 秒内出现该单

**你说什么：** 无。

**点什么：** 切回商家普通窗口（已登录口令）；最多等一轮 5 秒轮询。

**看哪里：** 列表项应含：

- 桌号（如 **3 号桌**）  
- 订单号末 6 位 `#……`  
- 菜名 / 份数 / 单价 / 小计 / 备注  
- 合计金额  

**预期：** 与顾客刚提交的那张一致。超时仍无 → 核对是否只确认未提交、口令是否正确、API 是否 401。

**必贴群图之一：** ⑨ 后台列表。

---

## 5. 手机扫码（可选加分）

二维码内容来自根目录 `.env` 的 **`WEB_BASE_URL`**（默认 `http://localhost:3000/a/...`）。  
手机**打不开**电脑上的 `localhost`。

### 推荐演示主路径（本机）

无痕窗口直接打开 `http://localhost:3000/a/AC-T00003`，与扫码等价。  
**验收口径：这样就算第①步通过。**

### 真机扫码（可选）

1. 查电脑局域网 IP（Windows 主机局域网 IP；若在 WSL2 里跑服务，常用的是 **Windows 主机** IP，不是 WSL 内部 eth IP）。  
2. **临时**把根目录 `.env` 的 `WEB_BASE_URL` 改成 `http://<可达IP>:3000`，重启 `pnpm dev`。  
3. 带 admin token 下载二维码：

   ```bash
   curl -s -H "Authorization: Bearer $ADMIN_TOKEN" \
     -o AC-T00003.png \
     http://localhost:4000/api/admin/codes/AC-T00003/qr.png
   ```

4. 防火墙放行 3000；手机与电脑同一 Wi‑Fi。  
5. 若不通：**立刻退回 URL 演示**，不算 Demo 失败。

**不要**把改过的 `WEB_BASE_URL` 提交进 git。演示结束可改回 `http://localhost:3000`。

---

## 6. 可选加演（不计失败）

- **饮料第二单（C12f）：** 提交后说「再来两杯柠檬水另算」之类，应能再建新草稿 → 确认 → 提交；admin 出现第二张。  
- **确认后 3 分钟内改一菜再提交：** 确认后、提交前改备注或换菜；或口头说明窗外会懒提升为已提交。

---

## 7. 演示后查库 SQL

```bash
docker exec -i agentcode-postgres psql -U agentcode -d agentcode -c \
  "select right(id::text,6) as tail, status, submitted_at, total_cents
   from orders
   where status in ('confirmed','submitted')
   order by created_at desc
   limit 10;"
```

也可：

```bash
docker compose exec -T postgres psql -U agentcode -d agentcode -c "select 1"
```

不要贴 `.env` / key / 口令到群里。

---

## 8. 云端 / CI 说明

| 场景 | 模型 | 说明 |
|---|---|---|
| 本脚本现场验收 | DeepSeek（本机 `.env`） | ③⑤ 必须说原话；走完整 UI |
| CI / 云端冒烟 | `MODEL_PROVIDER=fake` | 用 `app.inject` / 现有 orders 测试路径验证 resolve → session → draft → confirm（admin 不可见）→ submit（admin 可见）→ 错 token 401；**不**用自然语言跑 ③⑤ |

本仓库 CI 始终假模型；不要把 DeepSeek key / `ADMIN_TOKEN` 交给云端助手。
