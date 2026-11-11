# Phase 35：导览口吻与店卡体验（部分收口）

本文件记录 C49a–d/f 的落地与后续状态。**不声称 Phase 35 整包完成。C49e 仍未做，3002 保留。页面验收与真机 IME 仍未测，不得标通过。**

实现落在 `cursor/phase35-guide-cards`，draft PR [#54](https://github.com/zhixunsun19-beep/agent-code/pull/54)（base `main` `84a9b31`，head `288ce8e`）。Phase 36 分支 `cursor/phase36-mall-guide` 叠在该头上（draft PR #55）。本文件在 Phase 36 分支更新事实，**未改 Phase 35 分支本身**。

## 已落地（C49a–d/f）

- C49a：找店问法（想买衣服 / 有什么店 / 逛逛 / 运动品牌）先出发现列表，不误判成代下单硬拒。代下单、代付款、代预约仍拒绝。顾客可见文案去掉「楼层未核」「薄名片」「测试模型」「Phase…」等内部词；不明楼层说「楼层待确认」。
- C49b：发现列表店卡可带该店自己的已核验 https，主行动为「去官网 / 小程序看看」，新标签打开。无已核验入口则只给搜索引导，不编假链。回复正文仍不贴购买链接。未点名「怎么买」不发任意购买链。mapdoor 与白名单外地址不可点。
- C49c：3003 大店卡（店名、楼层、业态、行动）。PR #54 头 `288ce8e` 时种子无可信 Logo，`logo_url` 为 null，用店名首字加业态色块，不用人形占位。官方 Logo 后补在 Phase 36 分支，见下方与 `docs/TASKS-phase36.md`、`docs/phase36-logo-sources.md`。
- C49d：列表按业态分节，组内按已知楼层从低到高，楼层待确认排最后，不编造楼层。店卡不标价、不出现价格占位。
- C49f：本文件记录收口与未完成项。

PR #54 上的提交：`26d0ac7` C49a、`cd512c3` C49b、`df3ce4f` C49c（当时为首字色块）、`a8c33bc` C49d、`ab9dcda` 补测、`288ce8e` C49f 文档。

## 明确未做

- **C49e（归档 3002）仍不实施。** C50c/d/e/f 代码与三项盘点已落地（见 `docs/phase36-3002-inventory.md`），但 3003 页面迁接尚未用真实浏览器走通，且须至洵开口后才可归档。`apps/personal` 与 `pnpm dev` 中的 3002 继续保留。
- 未做 Phase 34 / 37。未合并 PR #54 / #55，均保持 draft，未标 ready。

## 测数与 CI

- 基线（`84a9b31`，2026-11-11 12:33:31–12:35:22 UTC+8）：`pnpm typecheck` 通过；`pnpm test` 140 文件 / 837 测；`eval:mall` 71/71；`demo:beicheng` 8/8。
- Phase 35 收口（`288ce8e`，同日 12:51:05–12:52:59 UTC+8）：typecheck 通过；**147 文件 / 854 测**；eval 71/71；demo 8/8。
- PR #54 CI：head `288ce8e` 上两条 GitHub Actions `test` 均为 **success**（完成 12:59:38、13:00:13 UTC+8）。
- 后续叠在本包上的修复、官方 Logo 与最新假模型测数（**158 文件 / 878 测**，head `5cd69ee`）见 `docs/TASKS-phase36.md`。
- 仓库根目录没有 `lint` / `eslint` / `format` 脚本，未跑 eslint。

## 页面验收（仍未测，不得标通过）

浏览器页面验收与真机 IME / 软键盘仍未测。此前主助手浏览器曾出现打不开 3003 的情况，原因未知；网络诊断交由产品顾问按正规流程处理，本记录不标页面已通过，也不把 Shell 探活写成页面验收。
