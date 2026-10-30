# Phase 28 · 楼层说法 + 店名别称（C42a–d）

只做连接：不支付、不订位、不下单。基线 main `9ad17aa`（Phase27 #46）。挂起项（Phase 11 买票、C22f、C21h）不动。floors preview token（以后再说 #30）本包不做。

来源：测评官 Phase27 后 TASKS #35（LG 说法、中文别称）并入本包。

| 卡 | 内容 | 状态 |
|---|---|---|
| C42a | 楼层展示保留种子 LG 原文（可双写地下一层，不丢 LG） | 完成 |
| C42b | 中文别称：迪桑特→DESCENTE、谭英雄→种子火锅店；下单硬拒 | 完成 |
| C42c | 文案：verified 仅已核可点入口；新核楼层不必出 verified | 完成 |
| C42d | 收口：测数、挂起未动、无支付新接口 | 完成 |

测数：`pnpm test` 基线 Phase27 `9ad17aa` **773** → 本包 **780**（+7：C42a 3、C42b 4）。`apps/api` 587 → 594。`pnpm eval:mall` 60/60。无 lint 脚本，已跑 `pnpm typecheck`。
