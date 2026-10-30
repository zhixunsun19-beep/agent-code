# Agent Code · Phase 1 任务卡总表

**Phase 1 范围**：生成码 → 扫码 → 识别餐厅和桌号 → 对话 → 推荐 → 草稿订单 → 用户确认 → 商家后台看到订单。终点是 `docs/PROJECT.md` 第 55 节的 9 步现场 Demo。

**这阶段不做**：登录系统（后台只用一个管理员 token）、Redis、向量检索、WebSocket（后台用轮询）、支付、数据分析、呼叫服务员、Agent Card、独立 App。

**技术选型**：pnpm workspace monorepo；前端 Next.js + TS + Tailwind；后端 Fastify + TS；PostgreSQL 用 docker-compose 起。

**规则**：按顺序做，一张卡通过验收再开下一张。

| 卡 | 内容 | 验收要点 |
|---|---|---|
| C01 | monorepo 骨架、三个空应用、docker-compose 起 Postgres | `pnpm dev` 能把三个应用都跑起来，`/health` 返回 ok，推到 `main` |
| C02 | 建表：organizations、restaurants、tables、agents、agent_codes，加种子数据（1 家餐厅、10 张桌，每张桌配一个 agent 和一个码） | 迁移和种子都能重复执行，查出来 10 个码 |
| C02b | 测试框架 + GitHub Actions：每次 push 和 PR 都起 Postgres，跑迁移、种子和全部测试 | push 后显示绿勾；故意改坏一个断言会显示红叉 |
| C03 | Agent 和 Agent Code 的增删改查 API，用管理员 token 保护 | 没带 token 返回 401，带 token 能走通 CRUD（写成自动化测试） |
| C04 | 解析接口 `GET /api/codes/:codeId`，返回 agent 和餐厅、桌位上下文 | 有效码返回正确桌号，停用的码和不存在的码报错 |
| C05 | 二维码生成：内容只放 `/a/:codeId` 这个链接，后台能批量下载 10 张 | 手机扫出来是正确链接，二维码里没有任何菜单数据 |
| C06 | 扫码落地页 `/a/[codeId]`：顶部显示餐厅名、桌号、营业状态，下面是对话区加四个快捷按钮（先不接功能），同时创建会话 | 扫不同的码显示不同桌号，sessions 表多一条记录 |
| C07 | 建菜单表加种子数据（约 20 道菜，带辣度、香菜等标签），提供菜单查询 API | 按分类返回菜单，下架的菜不出现 |
| C08 | 模型接入层：统一接口，带一个假模型（测试用）和一个真模型；对话接口能带上餐厅上下文，消息存库 | 切换模型只改配置；问"你们几点关门"能答对 |
| C09 | 工具框架：白名单、参数校验、调用日志；先接两个只读工具 `get_menu` 和 `get_menu_item` | 白名单外的工具调不动；每次调用都写进日志（攻击用例写成自动化测试） |
| C10 | `recommend_items`：输出结构化推荐，菜品 ID 和总价由服务端按菜单重新核算 | "3 人预算 300 不吃辣"给出的菜都真实存在，没有辣菜，总价不超 300；伪造菜品 ID 和价格会被拒（自动化测试） |
| C11 | 草稿订单加确认：模型只能建草稿，用户点确认后服务端再校验一遍才生成正式订单 | 不点确认就没有正式订单；篡改价格、跳过确认都会被拒（自动化测试） |
| C12 | 修改草稿：加菜、删菜、自然语言备注（比如"一份不要香菜"） | 备注结构化存到对应菜品上 |
| C13 | 后台订单页，每 5 秒刷新一次 | 下单后 5 秒内后台能看到 |
| C14 | 端到端验收：按第 55 节 9 步完整跑一遍，写一份演示脚本 | 9 步全部通过 |

C01–C06 对应文档第一周前五天，C07–C14 补齐推荐和下单。

Phase 16（商场→薄店家只读链，C30a–C30e）见 `docs/TASKS-phase16.md`。Phase 17（对比问多家 + 同店再问，C31a–C31f）见 `docs/TASKS-phase17.md`。Phase 18（点名深问 + 对比说清楚 + 问店失败不卡，C32a–C32g）见 `docs/TASKS-phase18.md`。Phase 19（店家自助开通，C33a–C33f，含「以后再说」）见 `docs/TASKS-phase19.md`。Phase 20（chatbot 底子与会话记忆，C34a–C34l）见 `docs/TASKS-phase20.md`。Phase 21（个人页顶栏美化，C35a–C35e）见 `docs/TASKS-phase21.md`。Phase 22（华新三层真实商家与加固，C36a–C36f）见 `docs/TASKS-phase22.md`。Phase 25（试点演示收口，C39a–C39g）见 `docs/TASKS-phase25.md`。Phase 26（连接小加固，C40a–e；#31/#32 并入本包，#30 floors preview 仍以后再说）见 `docs/TASKS-phase26.md`。Phase 27（北城入口继续补齐，C41a–e）见 `docs/TASKS-phase27.md`。Phase 28（楼层说法 + 店名别称，C42a–d；#35 并入本包，#30 floors preview 仍以后再说）见 `docs/TASKS-phase28.md`。Phase 29（北城别称扩容 + 未核入口统一话术，C43a–e；侦察员第三轮已交、本轮 0 并入；#30 floors preview 仍以后再说；#36 别称保持小/明确映射）见 `docs/TASKS-phase29.md`。挂起项（C21h、C22f、Phase 11 买票）不动。

**旧表到期**：点餐 / 票务 / 钱包 / 预约等已停用的表本期不删，计划 **2026-11-22 前后**再评估删除（完整演示见 tag `archive/pre-chatbot-942e7cd`）。
