# Phase 18 演示：点名深问一家店（只读）

> 在 3002 对个人 Agent 说「帮我问问首饰店有没有 18k 金项链、多少钱一档、能不能刻字」，商场会点名找那一家，一次把几个小问题都问到，答案按问题分条回来。对比多家时，3002 分块并排列出各家回答，最后一句只说各家差别。某家没回上也卡住。  
> 不做支付、预约、订位、下单。想买一律硬拒，有正规外链才给「去商家小程序看看」，没有就写「请到店家官方渠道」，不编链接。

## 准备

```bash
export PATH=$HOME/.local/bin:$PATH COREPACK_ENABLE_STRICT=0
pnpm install
pnpm db:migrate
pnpm db:seed
pnpm personal:init
pnpm dev
```

## 1. 命令行走一遍（假模型可跑）

```bash
pnpm demo:mall-deep-ask
```

会打印：点名问 3 个小问题 → 对比两家 → 模拟一家超时仍出结果 → 「第二家能刻字吗」→ 「帮我买」硬拒。

对比演示仍可用：

```bash
pnpm demo:mall-compare
```

## 2. 网页（3002）

打开 http://localhost:3002

1. **点名深问**：输入「帮我问问首饰店有没有 18k 金项链、多少钱一档、能不能刻字」→ 分条答案；有真 http(s) 出「去商家小程序看看」。
2. **对比**：再问「对比一下示例服装和示例首饰谁有小程序」→ 两块并排 + 一句各家差别。
3. **指代**：「第二家能刻字吗」问的是首饰店。
4. **硬拒**：「帮我买」仍说这边不办理。

## 3. 评测与攻击

```bash
pnpm eval:mall     # 应通过，不回退（含新增点名深问卷）
pnpm test          # 含 mall-ask-shop-c32a…g、mall-shop-c32e、demo-mall-deep-ask
```

## 本包明确不做

支付、预约、订位、下单、充值；不解挂 Phase 11 买票 / C22f / C21h。凭证不下发 3002。
