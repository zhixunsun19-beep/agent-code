# Phase 17 演示：商场对比问多家薄店（只读）

> 个人 Agent（3002）仍然**只聊商场**。用户说「对比一下这两家 / 哪家更安静 / 谁有小程序」时，商场会对**最多 3 家**薄店（generic）各问一句只读问题，把各店回答和真 http(s) 外链带回 3002。  
> 同一会话里再问「那家几点关门 / 小程序呢」，商场会再问**刚才那家**，不用重新搜遍。  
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
pnpm demo:mall-compare
```

会打印：搜到服装/首饰 → 对比问两家 → 各店摘要 + 真外链或「没找到入口」→ 再问其中一家几点关门；「帮我买」硬拒。不下单不付款。

单店追问仍可用：

```bash
pnpm demo:mall-shop
```

## 2. 网页（3002，用眼睛看对比）

打开 http://localhost:3002

1. **问商场**：输入「有没有安静的衣服店 / 首饰店」→ 出现 generic 店卡（示例服装、示例首饰）。
2. **对比问多家**：再问「对比一下这两家谁有小程序」或「哪家更安静」。
3. **看见连接**：回复区上方会出现 **「商场已向「示例服装」「示例首饰」询问」**。下面各店一点简介；有真 http(s) 就出「打开外链」，没有就写「我没有找到这家店的小程序入口」，**不编链接**。
4. **同店再问**：再说「那家几点关门」或「小程序入口呢」→ 提示变成「商场已向「该店」询问」，仍只读。
5. **硬拒**：「帮我买」「我想订个位」仍说这边不办理；「买好了吗」不误拒。

## 3. 后台怎么确认商场问了店家

管理端「调用记录」（`external_calls`）：

- 商场那一行：`skill=message:send`，`tools_used` 里有 `ask_shop_agent`；
- 店家那一行：`skill=message:send`，Agent 是示例服装 / 示例首饰，`via=ask_shop_agent`；
- **同一轮最多 3 条**店家 `message:send`。

浏览器/3002 **看不到**店家 token，凭证只留在服务端。

## 4. 评测与攻击

```bash
pnpm eval:mall     # 应通过，不回退
pnpm test          # 含 mall-ask-shop-c31a…f、demo-mall-compare
```

## 本包明确不做

支付、预约、订位、下单、充值、RAG、真小程序对接、新餐厅/影院店面；不解挂 Phase 11 买票修复 / C22f / C21h。完整店家问答只覆盖薄店 **generic**。不给店家做独立会话库。
