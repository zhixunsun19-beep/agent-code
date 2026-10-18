# Agent Code · Phase 16 任务卡总表（商场 → 薄店家只读链）

**前置**：Phase 15（PR #33，`49e406a`）已合进 main。  
**挂起不动**：C21h、C22f、Phase 11 买票；不加餐厅/影院店面卡。  
**规则**：一包一分支一 PR；每卡一个 commit（C30a … C30e）；不推 main、不合并。

**本包一句话**：商场必要时问薄店家 Agent（只读），把店家的话和真外链带回给 3002。

## 安全底线

- 只做连接：个人 Agent ↔ 商场 Agent ↔ 薄店家 Agent；全程只读。
- 想买/订：硬拒；有商家 http(s) `external_url` 就展示，没有就说「我没有找到这家店的小程序入口」，禁止编链接。
- 店家禁止写能力；商场调店家走白名单工具 + 服务端凭证；调用进外部日志。
- 零新重依赖；不擅自换栈。

## Phase 16 五卡

| 卡 | 内容 | 验收要点 |
|---|---|---|
| C30a | 薄店家开通只读 `message:send` | 名片/外链作答；买订硬拒；无/错凭证 401；无 ask 403；非 http(s) 外链不出现 |
| C30b | 商场工具 `ask_shop_agent` | 服务端凭证调店家；餐厅/影院不走 message:send；token 不下发 3002 |
| C30c | 追问某家 generic 时优先问店家 | CI 假模型稳定触发；搜列表不必每家都问；`eval:mall` 不回退 |
| C30d | 3002 大白话「商场已向「店名」询问」 | `docs/demo-phase16.md`；响应带 `asked_shop` |
| C30e | `pnpm demo:mall-shop` + 攻击回归 | typecheck/test 全绿；测试数只增不减 |

## 明确不做

支付、预约、订位、下单、充值、RAG、真小程序对接、新餐厅/影院界面、解挂三项。完整店家问答只覆盖薄店 generic。

## 相关文档

`docs/demo-phase16.md`（人话演示）、`docs/attack-tests.md`（Phase 16 节）。
