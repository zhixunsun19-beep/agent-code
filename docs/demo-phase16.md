# Phase 16 演示：商场问薄店家（只读）

> 个人 Agent（3002）仍然**只聊商场**。商场必要时会去问某家薄店家 Agent，再把店家的话和真外链带回来。  
> 不做支付、预约、订位、下单、充值。想买/订一律硬拒。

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
pnpm demo:mall-shop
```

会打印：搜到 generic → 追问该店 → 商场已向该店询问 + 真外链；「帮我买」硬拒。不下单不付款。

## 2. 网页（3002，用眼睛看多了一跳）

打开 http://localhost:3002

1. **问商场**：输入「有没有安静的服装店」或「安静的衣服店」→ 出现 generic 店卡（示例服装）。
2. **追问薄店**：再问「那家简介是什么」或「那家有小程序吗」。
3. **看见连接**：回复区上方会出现一句大白话 **「商场已向「示例服装」询问」**（不是技术字段名）。下面是店家补充的简介；店卡上「打开外链」能点开 `https://mp.weixin.qq.com/demo-clothing`。没有外链的店写「我没有找到这家店的小程序入口」。
4. **硬拒**：「帮我买」「我想订个位」仍说这边不办理；「买好了吗」不误拒。

## 3. 后台怎么确认商场问了店家

管理端「调用记录」（`external_calls`）：

- 商场那一行：`skill=message:send`，`tools_used` 里有 `ask_shop_agent`；
- 店家那一行：`skill=message:send`，Agent 是示例服装，`via=ask_shop_agent`。

浏览器/3002 **看不到**店家 token，凭证只留在服务端。

## 4. 评测与攻击

```bash
pnpm eval:mall     # 仍应通过，不回退
pnpm test          # 含 generic-message-c30a、mall-ask-shop-c30b/c
```

## 本包明确不做

支付、预约、订位、下单、充值、RAG、真小程序对接、新餐厅/影院店面；不解挂 Phase 11 买票修复 / C22f / C21h。完整店家问答只覆盖薄店 **generic**。
