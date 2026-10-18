# Agent Code · Phase 15 任务卡总表（个人 Agent 正式接商场）

**前置**：Phase 14（PR #31）+ C28g（PR #32）已合进 main。  
**挂起不动**：C21h、Phase 11 买票修复、C22f；本包不加餐厅 / 影院新界面。  
**规则**：一包一分支一 PR；每卡一个 commit（C29a … C29e）；不推 main、不合并。

**本包一句话**：3002 像外部个人 Agent 一样，先发现商场 Card，再带凭证走 `message:send` 只读提问。

## 安全底线

- 只做连接：个人 Agent ↔ 商场 Agent；只读提问。
- 想买/订：硬拒；有商家 `external_url` 就展示可点链接，没有就说「我没有找到这家店的小程序入口」，禁止编链接。
- LLM / 外部能力只走白名单只读；本包不新增写路径。
- 零新重依赖；不擅自换栈。

## Phase 15 五卡

| 卡 | 内容 | 验收要点 |
|---|---|---|
| C29a | 3002 主路径改为走商场 `message:send`（同源 BFF 转发） | 日志 `skill=message:send`；无/错凭证 401；无 ask 403；禁止直接 `runMallAsk` |
| C29b | 连接页先发现 Card | 未提问前见商场名与只读 skill；Card 失败明确提示，不退回内部捷径 |
| C29c | `session_id` 对齐 `contextId`；新开对话换会话 | 追问「那家在几楼」记得；新开对话忘掉；服装追问不跳餐厅 |
| C29d | 解析 parts 展示店卡/外链；买订硬拒 | 真外链可点；无外链不编 URL；C28g 正反例仍过 |
| C29e | `pnpm demo:personal-mall` + 攻击回归 + 人话文档 | CI 全绿；测数只增不减；`eval:mall` 不回退 |

## 明确不做

真实支付、订位、下单、RAG、真大厂个人 Agent 对接、解挂三项。

## 相关文档

`docs/demo-phase15.md`（人话演示）、`docs/attack-tests.md`（Phase 15 节）、`docs/agent-card.md`（Card / `message:send` 形状沿用 Phase 14）。
