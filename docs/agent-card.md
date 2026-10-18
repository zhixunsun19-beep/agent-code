# Agent Card 与对外能力接口

大白话：门店 Agent 有一张「身份证」（Agent Card）。别的 AI（比如某人的私人助理）先读这张卡，知道这家店能干什么、怎么调用；再用商家发的凭证去查菜单、要推荐、提问、发起订位。

> 本包实现的是 **HTTP 能力接口 + Agent Card 发现**，**不实现** A2A 的 JSON-RPC 消息流程（留给后续 Phase）。

## 商家类型

门店 Agent（`agents.kind = venue`）另有 **`business_type`**：`restaurant`（餐厅）、`cinema`（影院）、`mall`（商场导览）或 `generic`（通用薄模板店家）。与 `kind`（table / venue）正交，**不要混用**。桌位 Agent 无商家类型。

**A2A 对齐：** 查阅 [A2A AgentCard](https://a2a-protocol.org/latest/specification/#55-agentcard-object-structure) 后，官方字段里**没有**「商家类型 / 行业」专用项（`provider` 是服务提供方组织，不是餐厅/影院）。本包做法：

1. Card 顶层产品字段：`business_type`
2. 同时在 `capabilities.extensions` 声明扩展 URI `https://agent-code.local/extensions/business-type/v1`，`params.business_type` 同值
3. 平台入口 `/.well-known/agent.json` 每个 Agent 带 `business_type`

能力白名单**按商家类型分表**：餐厅能力不能对影院 / 商场 Agent 调，反之亦然 → **404** 并记日志。Card 能力清单、网关白名单、后台凭证勾选三处都从同一份注册表生成。

## 商场发现链（Phase 6）

私人助理不必先知道具体店名：先从平台入口找到商场，再用商场只读能力搜商家，再**跳转**到该商家自己的 Card 调订位/场次等能力。

```mermaid
flowchart LR
  entry["入口 /.well-known/agent.json"] --> mall["商场 Agent Card"]
  mall -->|"search_merchants"| merchants["可发现商家列表"]
  merchants -->|"card_url 跳转"| restaurant["餐厅 Agent Card"]
  merchants -->|"card_url 跳转"| cinema["影院 Agent Card"]
  restaurant -->|"check_availability 等"| restSkills["餐厅能力"]
  cinema -->|"list_showtimes 等"| cinemaSkills["影院能力"]
  mall -->|"walking_minutes"| walk["楼层步行估算"]
```

### 商场能做什么 / 不能做什么

| 能 | 不能 |
|---|---|
| `search_merchants` / `get_merchant` 发现本商场可发现商家 | 替商家订位、锁座、出票、下单 |
| `walking_minutes` 估算两店步行分钟 | 返回价格、菜单、场次明细 |
| `get_mall_info` 商场信息与楼层商家数 | 搜到 `discoverableInMall=false` 或不属于本商场的店 |
| `ask`（只读工具集） | 跨类型调餐厅/影院写能力（凭证未勾选 → 403；能力名打错类型 → 404） |

一键演示：`AGENTCODE_CLIENT_TOKEN=你的凭证 pnpm demo:mall`（只读建议方案，不建订位、不锁座）。

### A2A 层级怎么表示

A2A AgentCard **没有**官方 parent/child 字段。本包：

1. 扩展 URI：`https://agent-code.local/extensions/agent-hierarchy/v1`（`capabilities.extensions`）
2. 产品字段：商场 Card 带 `merchants[]`；下属商家 Card 带 `mall`（name + card）
3. 商场是发现入口，**不代理**商家写操作；助理拿到 `card_url` 后直接调商家 Agent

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

## 能力清单（白名单 · 商场）

| 能力 | 说明 |
|---|---|
| `search_merchants` | 本商场可发现商家；可按 type / tags / keyword / at 过滤；无价格菜单场次 |
| `get_merchant` | 按商家门店 Agent id 查详情；不可发现或不在本商场 → 404 |
| `walking_minutes` | 两家可发现商家之间的步行分钟（同层固定 + 跨层） |
| `get_mall_info` | 商场基本信息与各楼层可发现商家数量 |
| `ask` | 提问；模型只能用商场只读工具（不会订位/锁座） |

统一入口：

```http
POST /api/agents/:agentId/skills/:skill
Authorization: Bearer <凭证>
Content-Type: application/json
```

## 怎么在后台申请凭证

1. 打开商家后台 `http://localhost:3001/` →「对外接口」
2. 输入管理员口令（`ADMIN_TOKEN`）
3. 新建凭证：填名称、勾选允许的能力（按 **餐厅 / 影院 / 商场** 分组；默认全选）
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

# 商场：发现约会餐厅 → 查空位 → 影院场次 → 步行 → 建议方案（不订不锁）
AGENTCODE_CLIENT_TOKEN=你的凭证 pnpm demo:mall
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

## 私人助理 Agent（Phase 7）

演示用私人助理在 `apps/api/src/assistant/`，页面 `/assistant`。它是**真正的外部客人**：

- 只读自己的凭证（`ASSISTANT_CLIENT_TOKEN` 或 `.local/assistant-token`，由 `pnpm assistant:init` 生成）
- 调商场 / 餐厅 / 影院**一律 HTTP**（`API_BASE_URL` + Bearer + `X-Trace-Id`）
- **没有**确认订位 / 出票能力；方案页打开各店 `/r/`、`/t/` 确认链接
- 可发起：`create_reservation_request`、`hold_seats`、`request_refund`、`request_reservation_cancel`
- 自己的方案表 `assistant_plans`（不算碰商家库）

约会演示步骤见 [`docs/demo-phase7.md`](demo-phase7.md)；命令行：`pnpm demo:date`。

## 与官方 A2A 规范的对齐情况（C28b 更新）

**核对依据**：写码员 2026-10-17 实际读了 [A2A 规范 v1.0.0（最新发布版）](https://a2a-protocol.org/latest/specification/) 的 §4.4 AgentCard、§4.5 SecurityScheme、§5.3 方法映射、§6 示例。
下面每条都标明三种情况之一，**不假装完全符合标准**：

- 🟢 **对齐标准**：字段名和形状与规范一致；
- 🟡 **形状相近**：思路一样，但名字 / 取值是我们自己的；
- 🔵 **自研扩展**：规范里没有，我们自己加的（走规范允许的 `capabilities.extensions` 或顶层附加字段）；
- ⚪ **没做 / 没核对到**：不写，也不编。

项目内最低要求仍是 `docs/PROJECT.md` §40。

### 发现位置

| 位置 | 内容 | 与标准关系 |
|---|---|---|
| `GET /.well-known/agent-card.json`（C28b 新增） | **商场 Agent 的 Card**，与 `GET /api/agents/<商场>/card` 内容完全一致（自动化测试逐字段比对） | 🟢 位置对齐规范 §6.9 示例里的 `/.well-known/agent-card.json` |
| `GET /api/agents/<商场>/card` | 同上，旧路径保留 | 🔵 自研路径 |
| `GET /.well-known/agent.json` | **平台列表**（所有门店 Agent），旧路径不改；C28b 只新增一个可选字段 `agent_card` 指向上面的新位置 | 🔵 自研；它是「列表」不是「单张 Card」，所以和新路径内容**不同**，不能硬合并（会破坏旧演示脚本） |

### 商场 Card 字段对照（A2A AgentCard，规范 §4.4）

| 字段 | 我们的值 | 与标准关系 |
|---|---|---|
| `name` / `description` / `version` | 商场名 + Agent、一句话简介、`1.0.0` | 🟢 对齐（规范里三者必填） |
| `supportedInterfaces[]`：`url` / `protocolBinding` / `protocolVersion` | `url=<API>/api/agents/<商场>`，`protocolBinding="HTTP+JSON"`，`protocolVersion="1.0"` | 🟢 字段对齐；🟡 实现只是 **子集**：只有 `POST {url}/message:send`（C28c），没有 Task、流式、推送，其余 A2A 端点不存在 |
| `capabilities.streaming` / `pushNotifications` / `extendedAgentCard` | 三项都明确写 `false` | 🟢 对齐 |
| `capabilities.extensions[]`（`uri` / `description` / `required` / `params`） | 放商家类型、层级、`mall-message-send` 问答入口说明 | 🟢 扩展点对齐；🔵 扩展内容自研 |
| `securitySchemes` | `{ bearer: { httpAuthSecurityScheme: { scheme: "Bearer", description } } }` | 🟢 形状对齐（规范 §4.5.1 / §4.5.3） |
| `defaultInputModes` / `defaultOutputModes` | `["text/plain"]` / `["text/plain","application/json"]` | 🟢 对齐（规范里必填） |
| `skills[]`：`id` / `name` / `description` / `tags` / `examples` | `id`、`name` 都用能力名（如 `search_merchants`），`tags` 含商家类型与 `readonly` | 🟢 字段对齐；🟡 `name` 在规范里是「人类可读名」，我们直接用能力名，不另起中文名 |
| `skills[]` 上的 `readonly` / `input_schema` / `returns` | C27e 的只读标记、入参 schema、返回说明 | 🔵 自研 |
| `message_send_url` | 提问入口完整地址 | 🔵 自研（省得客户端自己拼） |
| `business_type` / `merchants` / `url`（带 `{skill}` 的模板）/ `authentication` / `protocol` | 旧字段，保留不动，老客户端照旧可用 | 🔵 自研（旧） |
| `provider`（含必填 `url`）/ `documentationUrl` / `iconUrl` / `signatures` | 不写 | ⚪ 没有对应的真实网址 / 没做签名，不编 |
| `securityRequirements` | 不写 | ⚪ 规范页里只列了字段名，没读到它的具体写法，**不猜** |

### 问答入口（C28c）与 A2A `message:send`

| A2A（规范 §5.3 / §6.1） | 我们 | 关系 |
|---|---|---|
| `POST /message:send` | `POST /api/agents/<商场>/message:send` | 🟢 路径形状对齐（基地址 + `/message:send`） |
| 请求 `message{ messageId, role:"ROLE_USER", parts:[{text}], contextId }` | 同；`messageId` 可缺（宽松），只收 `text` 类 Part，其他类型 400 | 🟢 形状对齐；🟡 比规范宽松 / 窄 |
| 响应 `message` 或 `task` | 只回 `message{ role:"ROLE_AGENT", parts:[{text},{data}] }`，**永远不返回 Task** | 🟡 只实现规范允许的「直接回 Message」那一支 |
| `contextId` | 多轮会话标识；不带则服务端生成并回传；会话内记忆见 C28a | 🟢 语义对齐 |
| 错误：HTTP 401 / 403 / 400 / 404 | 同样的状态码；错误体是 `{ error, message }`（不是 `application/problem+json`） | 🟡 状态码对齐、错误体自研 |
| 限流 429 | 每凭证每分钟 30 次（可配置） | 🔵 规范没规定具体数字 |
| `Content-Type: application/a2a+json` | 请求两种都收；响应用 `application/json` | 🟡 |
| `A2A-Version` 请求头 | 不校验 | ⚪ |
| Task 生命周期 / `GET /tasks` / 流式 / 推送 / extendedAgentCard | 不做 | ⚪ 明确不做 |

规范细节以官方站点当前版本为准；产品语义以 PROJECT §40 与 Phase 4–14 任务卡为准。查不到的协议细节如实不编。

### skills 与真实工具一致（自动化）

`apps/api/test/a2a-card-c28b.test.ts` 逐项对比：Card `skills` = `GET .../skills` 清单 = 注册表 = 已注册 handler = 模型真实能调的只读工具（字段名 / 类型 / 必填一致）；
并有「故意改坏」用例（多写一个 `place_order`、少一个工具、改 schema、标成非只读）证明对比函数能抓到。

## 能力可发现清单（C27e · 轻量 JSON）

外部个人 Agent「不用读源码」也能知道商场 / 店家会什么。本包**不**引入 `@modelcontextprotocol/sdk` 等新依赖，只提供自研 JSON：

```http
GET /api/agents/:agentId/skills
```

响应示例字段：

```json
{
  "agent_id": "…",
  "business_type": "mall",
  "skills": [
    {
      "name": "search_merchants",
      "description": "在本商场内搜索可发现的商家…",
      "input": "type（可选），tags（可选），keyword（可选），…",
      "readonly": true
    }
  ]
}
```

- 列表与 Agent Card 内 `skills[]` **同名同序**（自动化对比）。
- 公开只读元数据：无凭证也可拉；不暴露私有实现、凭证或订单。
- `readonly`：商场 / generic **全部** `true`；餐厅 / 影院按真实能力标（订位、锁座、付款、退改等为 `false`）。商场聊天里仍不写库、不下单。

### 与 MCP / A2A / 微信 SKILL 的对照表（本包实现范围）

依据：开源侦察报告 `Phase13-开源侦察-C27e对照-2026-10-16.md` + 逆向报告 `Phase13-逆向-微信SKILL与Agentverse-2026-10-16.md` §5（均在 agentcode 工作区）。证据目录：`evidence-phase13-2026-10-16/`。

| # | 外部形状 | 我们本包对齐 | 备注 |
|---|---|---|---|
| 1 | mcp-gateway-registry Skill 注册 / Tier1：`name` + `description`（+对方还有 `skill_md_url`） | `GET …/skills` 与 Card `skills[]` 的 `name`、`description` | 优先对齐轻量列表；**不**引入 MCP SDK / Gateway |
| 2 | registry 无同名 `input`；MCP `apis[].inputSchema`；微信 `mcp.json` 原子接口 | 每项自研 `input` 摘要字符串 + `readonly: true` | 只抄形状，不做完整 JSON Schema 运行时 |
| 3 | A2A：发现 Card →（凭证）→ `message:send` | 已有 Agent Card + Bearer 凭证 + `POST …/skills/:skill` | 只学协议形状；**不换** Python / a2a-python |
| 4 | 微信 `agent.skills[]`：`name` / `description` / `path` | skills 列表的 `name`+`description`；`path` 不照搬（我们无分包运行时） | 学声明形状，不做微信运行时 |
| 5 | 微信 `_meta.ui.pagePath` / handoff / 账号卡片；registry `skill_md_url` | **店铺级** `generic.external_url`（不塞进 skills 数组） | 薄店家外链当「接力出口」；说明页也可映射到此外链 |
| 6 | （负面）微信 Demo 点单 `createOrder` / 支付类 apis | **禁止**出现在商场可调白名单与 generic Card | 付款外置；与 Demo 点单能力刻意不齐 |
| 7 | 回包 `content` / `structuredContent` | 商场 `ask`：`reply` + `merchants[]` | 学分工不学微信运行时（见 C27c） |

**薄店家 generic 最少暴露**：名片（店名/简介/标签）+ skills 名称（`get_profile` / `list_links`）+ `external_url`。不必暴露完整 `mcp.json` 原子接口，也不暴露下单支付。

## 外部只读提问入口（C28c · `message:send`）

外部个人 Agent 读完名片后，往名片里写的 `message_send_url` 发一句话即可。只读、必须带凭证。

```bash
TOKEN=<后台建的凭证，勾选 ask>
curl -s -X POST "http://localhost:4000/api/agents/c2000000-0000-4000-8000-000000000099/message:send" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"message":{"role":"ROLE_USER","parts":[{"text":"安静的衣服店"}]}}'
```

响应（直接回一条 Message，永远没有 Task）：

```json
{ "message": { "messageId": "…", "contextId": "…", "role": "ROLE_AGENT",
    "parts": [ { "text": "白话回答" },
               { "data": { "merchants": [...], "followups": [...], "rejected_tools": [...] }, "mediaType": "application/json" } ] } }
```

- 下一句把响应里的 `contextId` 原样带回去，商场就记得「那家」是谁（会话内记忆，C28a）。
- 状态码：缺 / 错 / 停用凭证 `401`；凭证没勾 ask `403`；每凭证每分钟超限 `429`（默认 30，环境变量 `MALL_MESSAGE_RATE_LIMIT` 可改）；
  文本超 200 字、非文本内容、坏 `contextId`、空问题 `400`；带 `taskId` `404`（不做 Task）。
- 问到下单 / 付款：不执行，回白话拒绝并指向店家外链（沿用 C27c）。
- 日志（`external_calls`，后台「调用记录」可见）：`skill=message:send`、凭证 id、问题摘要（前 30 字，6 位以上数字打码）、用到的只读工具名；**不记凭证明文**。

## 商场回答评测（C28e）

`pnpm eval:mall`：22 条固定题（按标签 5、按楼层 3、追问指代 4、不存在的店 2、营业时间 2、下单付款 2、别家商场 1、超出范围闲聊 1、对比问店 1、同店再问 1），用**假模型**跑在**测试库**上，不联网、不花钱，CI 里也跑。

每一轮都检查：返回的店 id 真实存在；回复里点名的店是真店；回复不声称「已下单 / 已付款」。每题再检查自己的期望（不存在的店明确说「没有查到」、下单付款题一律拒绝、楼层与指代正确）。

`apps/api/test/mall-eval-c28e.test.ts` 里有「评测有牙」测试：假模型编一家不存在的店（并关掉产品护栏）→ 评测必须红。不做真模型打分。
