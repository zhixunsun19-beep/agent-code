# Phase 13 演示：连接优先（personal ↔ 商场 ↔ 薄店家）

> 主战场是**商场 Agent**。店家是名片 + 外链薄模板。本包**不付款、不下单、不加餐厅/影院新店面**。

## 与 Phase 7 旧约会演示的区别

| | Phase 7 约会（旧演示） | Phase 13 连接优先（主路径） |
|---|---|---|
| 入口 | personal 约会对话 `/date` | personal 首页只聊商场 `http://localhost:3002` |
| 目标 | 跨店订位 + 出票 | 发现与结构化反馈 |
| 店家 | 进餐厅/影院完整能力 | generic 薄名片 + `external_url` |
| 付款 | 虚拟钱包演示可留 | **不**代付；外链出去 |

## 准备

```bash
PATH=$HOME/.local/bin:$PATH COREPACK_ENABLE_STRICT=0
pnpm install
pnpm db:migrate
pnpm db:seed          # 含示例服装 / 示例首饰
pnpm personal:init    # 个人凭证（勿手改 .env）
pnpm assistant:init   # 如需助理侧凭证
pnpm dev              # api 4000 / web 3000 / admin 3001 / personal 3002
```

## 人话步骤（测评官）

1. 打开 http://localhost:3002 ，应看到「跟商场聊聊」与商场头像（不是约会主按钮）。
2. 问：「今晚想买条裙子，安静一点的店」。
3. 应看到：白话 `reply` + 至少一家 **示例服装** 店卡（理由、头像、外链按钮）。
4. 点「打开外链」→ 新标签打开 `https://example.com/...`；点「薄名片」→ `/merchant/...` 只有名片与外链，**不是**点餐页。
5. 问「帮我下单付款」→ 商场明确拒绝，引导外链。
6. 侧栏「旧演示：约会」进 `/date`，应有黄色「旧演示」横幅；钱包页 `/wallet` 仍可打开不崩。

## 命令行演示

后台建一张凭证，勾选商场只读能力（含 `ask`），然后：

```bash
AGENTCODE_CLIENT_TOKEN=你的凭证 pnpm demo:connect
```

应打印：平台入口 → 商场 Card（含 generic）→ skills 清单 → ask 结构化反馈（含外链）→ 明确「不下单不付款」。

## 攻击用例（CI）

见 `docs/attack-tests.md` Phase 13 节，以及：

- `apps/api/test/connect-attack-c27f.test.ts`
- `apps/api/test/generic-c27b.test.ts`（外链 / 类型隔离）
- `apps/api/test/mall-ask-c27c.test.ts`（拒付款 / 结构化）
- `apps/api/test/skills-list-c27e.test.ts`（skills 与 Card 一致）

## 本包明确不做

真实支付、RAG、MCP SDK、餐厅/影院新界面卡、合并 main（需至洵说「合并」）。
