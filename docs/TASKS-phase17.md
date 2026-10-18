# Agent Code · Phase 17 任务卡总表（商场对比问多家 + 同店再问）

**前置**：Phase 16（PR #34，`1e76eff`）已合进 main。  
**挂起不动**：C21h、C22f、Phase 11 买票；不加餐厅/影院店面卡。  
**规则**：一包一分支一 PR；每卡一个 commit（C31a … C31f）；不推 main、不合并。

**本包一句话**：对比时商场对最多 3 家薄店各问一句；同一会话可再问上次那家。全程只读。

## 安全底线

- 只做连接：个人 → 商场 → 多家薄店只读对比 / 再问。
- `ASK_SHOP_MAX_PER_TURN = 3` 写死；第 4 次 `ask_shop_limit`。
- 只问 generic；餐厅/影院不走店家 `message:send`。
- 想买/订硬拒；外链只 http(s)；无外链不编链接。
- 凭证不下发 3002；不给店家做独立会话库。

## Phase 17 六卡

| 卡 | 内容 | 验收要点 |
|---|---|---|
| C31a | 单轮问店上限 1→最多 3 | 常量写死；第 4 次 `ask_shop_limit`；单店追问不回退 |
| C31b | 对比意图对各 generic 问一句 | 服装+首饰日志 2～3 条；>3 候选只问 3；买订硬拒 |
| C31c | `asked_shops` + 白话对比 | 单店同时填 `asked_shop`；无 javascript:/data: |
| C31d | 3002「已向 A、B 询问」 | `docs/demo-phase17.md`；无字段不编 |
| C31e | 同会话再问同一家 | `lastAskedShopId`；对比优先于再问一家 |
| C31f | `pnpm demo:mall-compare` + 攻击回归 | typecheck/test 全绿；`eval:mall` 不回退 |

## 明确不做

支付、预约、订位、下单、充值、RAG、真小程序对接、新餐厅/影院界面、解挂三项、真 HTTP 改 `ask_shop_agent`（#12）、清全部以后再说。

## 相关文档

`docs/demo-phase17.md`（人话演示）、`docs/attack-tests.md`（Phase 17 节）。
