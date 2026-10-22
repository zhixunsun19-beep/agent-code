# Phase 20 归档依赖图（C34a）

用 `rg` 查 import，列出准备从 main 移走的模块被哪些地方引用。
归档方式：tag `archive/pre-chatbot-942e7cd` + 分支 `archive/full-demo`（不硬删 git 历史）。
本文件只做地图，**不删代码**。

## 共用、必须留下（后面卡不能当垃圾删）

| 模块 | 被谁引用 | 结论 |
|---|---|---|
| `apps/api/src/codes.ts` + `packages/agent-resolver` | web 扫码落地、admin QR、qr 测试 | **留下**（C34b 明确不动扫码） |
| `apps/api/src/qr.ts` + `packages/qr` | admin 批量/单张二维码 | **留下** |
| `apps/api/src/admin-tables.ts` | admin 桌位与二维码面板 | **留下**（生成码，不是点餐） |
| `apps/api/src/mall-*.ts`、`generic-*.ts`、`shop-faq.ts`、`shop-onboard-rules.ts` | 商场发现 / 问店 / 对比 / 开通 | **留下**（连接） |
| `apps/api/src/a2a-*.ts`、`external-*.ts`、`agent-card.ts` | 外部只读提问、Card | **留下** |
| `apps/api/src/assistant/whitelist.ts`、`assistant/reply-sanitize.ts` | 目前 re-export `planner/*` | **留下 assistant 这一份**；`planner` 那份 C34c 删（先把实现搬进 assistant） |
| `restaurants` / `cinemas` / `tables` 等表 | 商场发现 join 店名、楼层、营业时间；eval:mall M03–M08 依赖川菜/日料/影城 | **留表、留种子里的店与门店 Agent**；菜单/场次/票可以拆 |
| `opening-at.ts` | `mall-skills.ts` 判断是否营业 | **留下**。它现在从 `reservations.ts` 借 `resolveOpeningRange` / `utcToBeijingHm`，C34c 删订位前要先把这两个函数搬到 `opening-at` 或 `beijing-time` |
| `apps/admin/src/lib/orders.ts` | MallBoard / TablesBoard / ExternalBoard / StoreBoard 读管理员 token | **留下文件**（名字带 orders，实际是后台 token + 轮询常量；C34b 可继续当 token helper） |
| `packages/db/src/schema.ts` 旧表 | 迁移历史 | **不改迁移、不删表**（旧表留一个月） |

## 2.2 点餐 / 订单（C34b 移走）

源文件：

- `apps/api/src/order.ts`、`orders.ts`、`kitchen.ts`、`order-pricing.ts`
- `menu.ts`、`menu-serving.ts`、`menu-stock.ts`、`sold-today.ts`
- `recommend.ts`、`known-facts.ts`、`tools.ts`（餐厅工具登记）
- `conversation.ts`、`sessions.ts`、`staff.ts`
- `restaurant-eval.ts`、`admin-menu.ts`、`admin-stats.ts`、`admin-history.ts`
- `external-ask.ts`、`external-recommend.ts`（餐厅菜单问答 / 配菜）

引用关系（会断的地方要改，不能连着删）：

| 被删模块 | 引用方 | 处理 |
|---|---|---|
| `menu.ts` / `recommend.ts` / `menu-stock.ts` | `external-skills-builtin.ts` 的 `get_menu`、`recommend_items`、餐厅 `ask` | 餐厅对外只留 `get_restaurant_info` + 只读 `ask`（店名/简介/营业时间，不读菜单） |
| `menu.ts` | web `/a/[codeId]` 查头图电话 | 落地页先去掉点餐 UI；C34d 再跳到 chatbot |
| `conversation.ts` | `orders.ts`、`staff.ts` | 随点餐一起走 |
| `admin-menu.ts` 的 `DEFAULT_SEED_RESTAURANT_ID` | `admin.ts`、`admin-tables.ts`、`qr.ts`、`admin-restaurant.ts`、若干测试 | **抽出**到 `seed-ids.ts` 再删 admin-menu |
| `order.ts` | `admin.ts` 订单/接单/取消、kitchen | 从 admin 路由拿掉 |
| `kitchen.ts` / `staff.ts` / `admin-stats` / `admin-history` | `admin.ts` + admin 面板 | 面板和测试一起移走 |
| `tools.ts` | 仅 conversation / restaurant-eval | 无其它共用 |

前端 / 脚本 / 测试：

- admin：`OrdersBoard`、`KitchenBoard`、`MenuBoard`、`StatsBoard`、`HistoryBoard` 及对应 test
- web：`ChatPanel`、`MenuBrowser`、`OrderStatusView`、`SessionStarter`、点餐落地、`orders/[orderId]`、`landing.test.tsx`、`menu-browser`、`order-status`
- 测试：`restaurant-*`、`orders`、`menu`、`recommend`、`tools`、`staff`、`conversation`、`sessions`、`phase2`、`phase3`、`demo-agent`
- 脚本：`scripts/demo-agent.ts`、`scripts/eval-restaurant.ts`、`pnpm eval:restaurant`

种子：菜单分类/菜品/规格/加料 **不再写入**（表还在）。餐厅行、桌、桌位码、门店 Agent **保留**（商场搜店 + 扫码还要用）。

`generic` **没有** import 菜单模块；薄店家走 `generic-skills`。菜单不是 generic 的共用依赖。

## 2.3 影院 / 钱包 / 约会 / 预约（C34c 移走）

源文件：

- `cinema-*.ts`、`ticket-confirm.ts`、`admin-cinema.ts`
- `reservations.ts`、`reservation-cancel.ts`、`reservation-confirm.ts`、`admin-reservations.ts`、`human-confirm.ts`
- `planner/*`（整目录）
- `assistant/` 里订位/约会/方案流程：`book-flow`、`chat`、`confirm-flow`、`conversation-state`、`date-chat`、`plan-flow`、`plan-routes`、`schedule`、`status-flow`、`timeline`、`tools`、`http-client`、`timeouts`、`requirements`（这些目前多是 `export * from "../planner/..."`）
- `personal/wallet.ts`、`personal/ticket-pay.ts`、`personal/profile.ts`（个人事实档案，不是逛店 RAG）

引用关系：

| 被删模块 | 引用方 | 处理 |
|---|---|---|
| `cinema-skills` / `cinema-tickets` / `cinema-refund-exchange` | `external-skills-builtin.ts`、`app.ts` `wireTicketOccupiedSeatsLoader`、`personal/routes.ts` | 影院对外只留 `get_cinema_info`（查 `cinemas` 表）；删锁座/出票/退票 handler |
| `reservations.ts` | `external-skills-builtin` 订位、`opening-at.ts` | 订位 handler 删；营业时间函数搬家 |
| `planner/*` | `assistant/*` re-export、`personal/routes.ts` | 个人 Agent 只留商场 BFF（`mall-card` / `mall-ask`）；planner 整目录归档 |
| `personal/wallet` | C22 测试、`demo-personal`、`personal-wallet-reset` | 一起移走 |
| whitelist / sanitize | `planner/whitelist.ts` 与 `assistant/whitelist.ts` **两份**（assistant 只 re-export） | **留 assistant**，把实现抄过去再删 planner |

前端 / 脚本 / 测试：

- personal 3002：影院/票/钱包/约会/方案/支付页；主入口已是「问商场」，C34c 后 3002 **只留问商场**
- web：`/assistant`、`/r/[token]`、`/t/[token]`、Assistant*、ReservationConfirm、TicketConfirm
- admin：`CinemaBoard`、`ReservationsBoard`
- 脚本：`assistant-init`、`personal-wallet-reset`、`demo-cinema`、`demo-date`、`demo-personal`
- 测试：`cinema-*`、`reservations`、`assistant-c21*`、`personal-c22*`、`demo-cinema`、`demo-date`、`admin-cinema*`

种子：保留影院行 + 影院门店 Agent（eval:mall「有电影看吗」）。影片/厅/场次/票 **不再写入**。

挂起项 C21h / C22f / Phase 11 买票：**不在本期实现**；代码随归档移走，不在 main 上续做。

## 白名单 / 清洗两份副本

| 副本 | 路径 | C34c |
|---|---|---|
| assistant | `apps/api/src/assistant/whitelist.ts`、`reply-sanitize.ts` | **留下**（把 planner 实现搬进来） |
| planner | `apps/api/src/planner/whitelist.ts`、`reply-sanitize.ts` | **删除** |

## eval:mall 依赖（32 题不能拆）

`mall-eval.ts` 用到服装/首饰 generic、川菜/日料 restaurant、示例影城 cinema、以及开通评测夹具。
因此 C34b/c **不能**从种子里拿掉这几家店的门店资料，只能拿掉点餐菜单和排片锁座。
