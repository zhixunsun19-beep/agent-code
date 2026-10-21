# Phase 15 演示：个人 Agent 正式接商场（走外部提问口）

> 3002 不再走内部捷径直接 `runMallAsk`。它先发现商场名片，再像外面的个人 Agent 一样，带凭证走 `POST …/message:send` 只读提问。  
> Cloud 写码员实现**不影响**验收标准：测评官按下面步骤测即可。

## 准备

```bash
export PATH=$HOME/.local/bin:$PATH COREPACK_ENABLE_STRICT=0
pnpm install
pnpm db:migrate
pnpm db:seed
pnpm personal:init   # 生成 .local/personal-token（勾选 ask）
pnpm dev             # api 4000 / web 3000 / admin 3001 / personal 3002
```

## 1. 命令行走一遍（假模型可跑）

```bash
pnpm demo:personal-mall
```

会打印：

1. 读 `/.well-known/agent-card.json`：商场名、简介、只读 skills、提问入口；
2. 经 `/api/personal/mall-ask` 问「有没有安静的服装店」，响应带 `via=message:send`；
3. 同一 session 追问「那家在几楼」；
4. 「帮我买」硬拒；「买好了吗」不误拒；
5. 明确写出「不下单、不付款、不订位」。

旧的外部凭证演示仍可用：`AGENTCODE_CLIENT_TOKEN=你的凭证 pnpm demo:connect`。

## 2. 网页（测评官当真用户）

打开 http://localhost:3002

1. **发现**：还没提问，就应看到商场名字、一两句简介、至少一项只读 skill。提问入口地址可点开折叠。若名片失败，会明确说「没有改走内部捷径」，不要当内部捷径还能聊。
2. **提问**：问「安静的衣服店」或「有没有安静的服装店」→ 店列表，观感接近 Phase 13/14。
3. **追问**：再问「那家在几楼」→ 楼层对（示例服装 2 楼）。点「新开对话」后再问「那家」→ 商场反问或澄清，不瞎猜。
4. **外链**：种子薄店（示例服装）卡片上「打开外链」能点开 `https://mp.weixin.qq.com/demo-clothing`（新标签）。没有外链的店写「我没有找到这家店的小程序入口」，**不会编链接**。
5. **硬拒**：「帮我买」「我想订个位」仍说这边不办理；「买好了吗 / 订好了没」不当成要代买代订。

后台调用记录应能看到 `skill=message:send`（凭证 id、问题摘要），不是只记内部 mall-ask。

## 3. 评测与攻击

```bash
pnpm eval:mall     # 仍应 通过 20/20，不回退
pnpm test          # 含 personal-mall-c29e.test.ts、mall-attack-c28f.test.ts
```

## 本包明确不做

支付、预约、订位、下单、充值、RAG、真小程序对接、新餐厅/影院店面；不解挂 Phase 11 买票修复 / C22f / C21h。
