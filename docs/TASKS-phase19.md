# Phase 19 · 店家自助开通（C33a–C33f）

店主在 3001 填表 → 保存 → 上架，商场（3002 个人 Agent 经商场问）就能点名问、对比这家店；下架后当不存在。只读，不碰支付 / 预约 / 下单。

| 卡 | 内容 |
|---|---|
| C33a | 迁移 0043：`generic_merchants` 加 faq / category / is_published / published_at |
| C33b | `/api/admin/mall/shop-onboard` 保存与校验；外链白名单（微信 / 抖音 / 美团 / 淘宝官方 https） |
| C33c | 3001 新店开通表单 `ShopOnboardForm.tsx`（还能写几个字、超限「请写短一点」不让保存） |
| C33d | 保存即建 Agent；publish / unpublish；各入口统一「已上架」条件 |
| C33e | 只按名片 + 问答回答（`shop-faq.ts` 规则匹配），对不上「店家没提到」；店家文字出门前清洗 |
| C33f | 攻击用例、`pnpm demo:shop-onboard`、eval:mall 32 题 |

集中常量：`apps/api/src/shop-onboard-rules.ts`（问答 20 条 / 问题 ≤30 字 / 回答 ≤120 字；六个品类；链接白名单）。

## 以后再说

- **店主身份**：现在后台开通接口只靠一个 `ADMIN_TOKEN`，没有「店主账号」——任何拿到口令的人能改任何一家店。以后要做按店的店主身份（每家店自己的登录 / 口令、只能改自己的店），本期不改。
- C33e 问答匹配方式、C33f 注入题目：待逆向分析员复核（见 PR #37 描述）。
