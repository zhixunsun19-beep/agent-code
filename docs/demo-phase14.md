# Phase 14 演示：商场对外接入与多轮对话

> 外部的 AI 拿一张**凭证**就能跟商场说话：先读名片，再用一句话问，还能接着追问。全程**只读**：不下单、不付款。

## 准备

```bash
export PATH=$HOME/.local/bin:$PATH COREPACK_ENABLE_STRICT=0
pnpm install
pnpm db:migrate
pnpm db:seed
pnpm dev        # api 4000 / web 3000 / admin 3001 / personal 3002
```

## 1. 建一张外部凭证

后台网页目前没有凭证页，用一条命令建（`ADMIN_TOKEN` 就是 `.env` 里的后台口令，别把它贴到别处）：

```bash
curl -s -X POST http://localhost:4000/api/admin/external-clients \
  -H "authorization: Bearer $ADMIN_TOKEN" -H "content-type: application/json" \
  -d '{"name":"我的外部客户端","allowedSkills":["ask"]}'
```

返回里的 `token` **只显示一次**，复制下来；以后库里只存它的哈希。

## 2. 命令行走一遍

```bash
AGENTCODE_CLIENT_TOKEN=你的凭证 pnpm demo:connect
```

会依次打印：旧的连接演示（入口 → 名片 → 能力清单 → 提问），然后是 Phase 14 新增的一段：

- A）读商场名片 `/.well-known/agent-card.json`，看到能力清单和提问入口；
- B）问「有没有安静的服装店」，打印回复和店铺；
- C）带着同一个 contextId 追问「那家在几楼」，打印「那家」指的是哪家；
- D）明确写出「不下单、不付款」。

## 3. 网页上多轮追问

1. 打开 http://localhost:3002 ，问「有没有安静的服装店」。
2. 接着问「那家在几楼」「第二家几点关门」——应该直接答，不用重复店名。
3. 点「新开对话」，再问「那家在几楼」——应该只反问「你说的是哪家？」。

## 4. 后台批量导入薄店家

1. 后台 → 商场 → 「批量导入薄店家」。
2. 从表格里复制几行（店名、楼层、标签、简介、外链）粘贴进去，点「预览」。
3. 表格逐行标出「新增 / 已存在 / 有错」；有错的行写着原因（比如外链不是 http/https）。
4. 点「确认写入」：只新增，不会改已有的店；再点一次不会重复建。一次最多 100 行。
5. 「导出当前通用店 CSV」可以把现有的薄店家下载下来。

## 5. 评测与攻击测试

```bash
pnpm eval:mall     # 20 题商场评测（假模型，不联网），应显示 通过 20/20
pnpm test          # 含 mall-attack-c28f.test.ts 的攻击用例
```

## 本包明确不做

真实支付、RAG、新的餐厅 / 影院界面、真实模型打分、合并 main。
