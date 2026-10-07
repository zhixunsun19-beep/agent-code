# Agent Card 与对外能力接口

大白话：门店 Agent 有一张「身份证」（Agent Card）。别的 AI（比如某人的私人助理）先读这张卡，知道这家店能干什么、怎么调用；再用商家发的凭证去查菜单、要推荐、提问、发起订位。

> 本包实现的是 **HTTP 能力接口 + Agent Card 发现**，**不实现** A2A 的 JSON-RPC 消息流程（留给后续 Phase）。

## 商家类型

门店 Agent（`agents.kind = venue`）另有 **`business_type`**：`restaurant`（餐厅）或 `cinema`（影院）。与 `kind`（table / venue）正交，**不要混用**。桌位 Agent 无商家类型。

**A2A 对齐：** 查阅 [A2A AgentCard](https://a2a-protocol.org/latest/specification/#55-agentcard-object-structure) 后，官方字段里**没有**「商家类型 / 行业」专用项（`provider` 是服务提供方组织，不是餐厅/影院）。本包做法：

1. Card 顶层产品字段：`business_type`
2. 同时在 `capabilities.extensions` 声明扩展 URI `https://agent-code.local/extensions/business-type/v1`，`params.business_type` 同值
3. 平台入口 `/.well-known/agent.json` 每个 Agent 带 `business_type`

能力白名单**按商家类型分表**：餐厅能力不能对影院 Agent 调，反之亦然 → **404** 并记日志。Card 能力清单、网关白名单、后台凭证勾选三处都从同一份注册表生成。

### 加一种新商家要做哪几步

1. 在 DB 增加商家实体表（如 `cinemas`），门店 Agent 用 `business_type` + 外键关联（不要塞进 `kind`）
2. 在 `apps/api/src/external-skills.ts` 为该类型加一份 `*_SKILL_DEFINITIONS`，并挂进 `SKILL_DEFINITIONS_BY_TYPE`
3. 实现并 `registerExternalSkillHandler`；`ask` 等若需模型工具，单独给只读工具集
4. 种子创建该类型 venue Agent；Card / 入口列表会自动带上类型与能力
5. 后台「对外接口」勾选从注册表分组渲染；需要时加商家 Tab
6. 补跨类型 404、回归旧商家测试

## Card 是什么

- 平台入口（无需凭证）：`GET http://localhost:4000/.well-known/agent.json`  
  列出所有**启用中**的门店 Agent 及其 Card 地址与商家类型。
- 单个 Card（无需凭证）：`GET http://localhost:4000/api/agents/:agentId/card`  
  含店名、描述、商家类型、地址、营业时间、是否营业、能力清单、调用地址、Bearer 凭证说明、版本号。  
  **桌位 Agent / 停用门店 Agent → 404**（桌位只靠扫码）。

Card **实时**从数据库生成：后台改店名或营业开关，刷新 Card 立刻变。

## 能力清单（白名单 · 餐厅）

| 能力 | 说明 |
|---|---|
| `get_restaurant_info` | 店名、地址、营业时间、是否营业、桌数 |
| `get_menu` | 在售菜（下架不出现） |
| `recommend_items` | 人数 / 预算 / 忌口 → 服务端挑菜并算价 |
| `ask` | 提问；模型只能用只读工具 |
| `check_availability` | 某日可订时段（UTC+8，30 分钟一档） |
| `create_reservation_request` | 发起订位（`pending_confirm`），返回确认链接 |
| `get_reservation_status` | 查**本凭证**发起的订位 |

## 能力清单（白名单 · 影院）

| 能力 | 说明 |
|---|---|
| `get_cinema_info` | 店名、地址、营业时间、是否营业、厅数（演示用） |
| `list_films` | 上映中的虚构影片（含分级提示 `rating_note`） |
| `list_showtimes` | 某日可售场次（UTC+8；可选语言/规格；散场=开场+广告+片长；已开场不返回） |
| `get_seat_map` | 座位图：可选 / 已售 / 锁定 / 不可售；含座位类型（普通/情侣/无障碍） |
| `hold_seats` | 锁座并建 `pending_confirm` 订单；情侣成对、不留孤座、停售窗口拒绝；票种可选（默认普通票） |
| `get_ticket_status` | 查**本凭证**发起的影票订单；出票后含取票码；可反映 `refunded` |
| `request_refund` | 发起退票（真人确认后生效；确认前原票有效） |
| `request_exchange` | 改签（先锁新座；真人确认后事务内换票） |
| `ask` | 提问；模型只能用只读工具（不会锁座） |

统一入口：

```http
POST /api/agents/:agentId/skills/:skill
Authorization: Bearer <凭证>
Content-Type: application/json
```

## 怎么在后台申请凭证

1. 打开商家后台 `http://localhost:3001/` →「对外接口」
2. 输入管理员口令（`ADMIN_TOKEN`）
3. 新建凭证：填名称、勾选允许的能力（按 **餐厅 / 影院** 分组；默认全选）
4. **明文只显示一次**，请立即复制；关闭后无法再看
5. 可随时停用 / 启用；最近 50 条调用日志在同页

影院订单与场次占用见后台「影院」Tab（影片/场次排片、停售、取消已出票）。排片与改价**只在后台**，不进外部能力白名单。

## 怎么调用（curl 示例）

把 `AGENT_ID` 和 `TOKEN` 换成你的值（不要把真凭证贴群里）：

```bash
# 读 Card
curl -s http://localhost:4000/api/agents/AGENT_ID/card | jq .

# 查菜单（餐厅）
curl -s -X POST http://localhost:4000/api/agents/AGENT_ID/skills/get_menu \
  -H "Authorization: Bearer TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}' | jq .

# 推荐：3 人、预算 300 元、不吃辣
curl -s -X POST http://localhost:4000/api/agents/AGENT_ID/skills/recommend_items \
  -H "Authorization: Bearer TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"party_size":3,"budget_cents":30000,"constraints":{"no_spicy":true}}' | jq .

# 查今晚场次（影院）
curl -s -X POST http://localhost:4000/api/agents/CINEMA_AGENT_ID/skills/list_showtimes \
  -H "Authorization: Bearer TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"date":"2026-10-07"}' | jq .
```

一键演示（需先在后台建好凭证）：

```bash
# 餐厅：菜单 → 推荐 → 订位
AGENTCODE_CLIENT_TOKEN=你的凭证 pnpm demo:agent

# 影院：场次 → 座位图 → 锁座
AGENTCODE_CLIENT_TOKEN=你的凭证 pnpm demo:cinema
```

可选：`AGENTCODE_API_BASE`（默认 `http://localhost:4000`）。

## 外部 AI 做不了的事

- 下单 / 改单 / 确认订单 / 提交厨房 / 呼叫服务员 / 改进度
- 任何后台写操作
- **确认订位 / 确认出票**（能力接口里没有确认动作；只能真人打开确认链接点按钮）
- 调桌位 Agent（一律 404）
- 跨类型调用（餐厅能力打影院 Agent，或反之 → 404）
- 改价：外部传入的价格字段一律忽略，总价服务端算

## 订位 / 出票为什么要真人确认

订位涉及到店时间与联系方式，属于高风险动作。外部 AI 只能发起 `pending_confirm`；15 分钟内真人打开 `${WEB_BASE_URL}/r/<令牌>` 点「确认预订」才变成 `confirmed`，否则懒过期为 `expired` 并释放名额。

影票同理：`hold_seats` 只锁座 10 分钟；真人打开 `${WEB_BASE_URL}/t/<令牌>` 确认后才 `issued` 并生成取票码。商家后台「影院」Tab 可取消已出票并释放座位。

攻击用例与测试对照见 [`docs/attack-tests.md`](attack-tests.md)。

## 与官方 A2A 规范的对齐情况

参考：

- [A2A Protocol 文档站](https://a2a-protocol.org/)（教程：[Agent Skills & Agent Card](https://a2a-protocol.org/latest/tutorials/python/3-agent-skills-and-card)）
- 官方仓库：[a2aproject/A2A](https://github.com/a2aproject/A2A)
- 项目内最低要求：`docs/PROJECT.md` §40

**对齐了的：**

| 概念 | 本包做法 |
|---|---|
| 发现入口 | `GET /.well-known/agent.json`（平台列表）；单 Agent 另有 `/api/agents/:id/card` |
| `name` / `description` / `version` | Card 含这些字段 |
| `skills` | 能力清单（name、description、入参 schema、返回说明） |
| 鉴权提示 | `authentication.schemes: ["Bearer"]` |

**未对齐 / 刻意不做的：**

| A2A 字段/能力 | 原因 |
|---|---|
| `/.well-known/agent-card.json` 单卡路径 | 本包用平台列表 + `/api/agents/:id/card`；列表仍走 `agent.json`（与 PROJECT §40 一致） |
| `supported_interfaces` / JSON-RPC `url` | 本包不实现 A2A JSON-RPC，调用走 REST `POST .../skills/:skill` |
| `capabilities.streaming` / pushNotifications | 未做流式与推送 |
| `default_input_modes` / `default_output_modes` | 未声明 MIME；实际为 JSON |
| `provider` / `icon_url` / 签名 Agent Card | 未实现 |
| 官方「商家类型」字段 | **不存在**；本包用顶层 `business_type` + `capabilities.extensions` |

规范细节以官方站点当前版本为准；本包产品语义以 PROJECT §40 与 Phase 4 / Phase 5 任务卡为准。
