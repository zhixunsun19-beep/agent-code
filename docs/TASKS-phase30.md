# Phase 30 · 试点小清理（C44a–e）

只做连接：不支付、不预约、不下单。基线 main `c24582c`（Phase29 #48）。挂起项（Phase 11 买票、C22f、C21h）、#30 floors preview token 与 #36 均未改。

| 卡 | 内容 | 状态 |
|---|---|---|
| C44a | 收窄「冠军」普通名词命中；明确冠军店 / Champion 仍指向种子店 | 完成 |
| C44b | `demo:beicheng` 增加蔻驰→COACH、耐克→NIKE STYLE 跟抄，不编未核链接 | 完成 |
| C44c | 删除 `NO_MOBILE_ENTRY_HINT` 旧路径，未核入口统一为「暂无已核验…」 | 完成 |
| C44d | attack-tests 评测脚注由 60 对齐现有 65 题 | 完成 |
| C44e | 收口：完整假模型 CI、本包边界与测数确认 | 完成 |

边界确认：`猛犸象` 仍不在 mont-bell 别称中；耐克不绑定 Jordan；mapdoor 仍不作 verified；未增加支付、预约、下单能力或接口；未扩第二商场、未猜楼层、未新增或编造 https。

测数：`pnpm test` 基线 Phase29 `c24582c` **793** → 本包 **798**（+5：C44a 4、C44b 1）。`apps/api` 607 → 612。`pnpm eval:mall` 65/65，`pnpm demo:beicheng` 8/8，`pnpm eval:memory --fake` 250 题执行完成。仓库无 lint 脚本；`check:assistant-secrets`、全量 `typecheck`、迁移、seed、全量测试、两个 demo 与假向量评测均通过。
