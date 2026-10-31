# Phase 32：漏链锁死 + 未点名发现体验

## 改动

- C46a：`eval:mall` 65 → 70，新增 5 条赛事 / 奖项「冠军」漏链攻击题；正向 Champion 题保留。
- C46b：未点名品类发现保留店名与已有楼层，剥离 `external_url` / `mobile_entries[].url`，并引导点名再问怎么买；未点名下单仍硬拒。
- C46c：为种子已有的 HEAD、FILA F-BOX、DAZZLE、影石 Insta360 增加海德、斐乐、地素、影石 4 个明确别称。

## C46d 第五轮补核

第五轮 0 并入：新核楼层 0、verified URL 0，仍未核约 22；C46d 跳过，未改种子、楼层或入口。

依据：`uploads/Phase32-北城天街入口补核-2026-10-31.md`（上传附件；第五轮补核报告）。

## 收口

- 测数：基线 `630b3ca` 为 824 测，本包 832 测（+8）；`apps/api` 638 → 646；`eval:mall` 65/65 → 70/70；`demo:beicheng` 8/8。
- 验证：仓库无 lint 脚本；`pnpm typecheck`、`pnpm test`、`pnpm check:assistant-secrets`、`pnpm eval:mall`、`pnpm demo:beicheng` 全绿。
- 边界：猛犸象→mont-bell、#30 floors preview、#38 裸「冠军」再收、#39 CI Node20、Phase11 / C22f / C21h 均未动；未新增支付、预约、下单接口；未部署公网、未增加第二商场、未猜楼层、未编 https；mapdoor 未作 verified。
