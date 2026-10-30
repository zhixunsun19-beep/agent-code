# Agent Code

![CI](https://github.com/zhixunsun19-beep/agent-code/actions/workflows/ci.yml/badge.svg)

AI Agent 与物理世界的接口：为现实世界中的对象、地点和服务建立可发现、可交互、可执行的 AI Agent 入口。项目背景详见 `docs/PROJECT.md`。

当前状态：**Phase 26 连接小加固**（龙湖·北城天街，只连接不支付）。完整点餐/票务演示已归档：tag `archive/pre-chatbot-942e7cd`、分支 `archive/full-demo`。挂起：Phase 11 买票 / C22f / C21h。floors preview token 仍以后再说。

产品只连接**个人 Agent ↔ 商场 Agent**。聊天只查店、介绍店、指路；不代下单、订位、买票、付款。商家外链只用库里登记且过白名单的，不编造。

`apps/chat` 聊天界面改编自 [vercel/chatbot](https://github.com/vercel/chatbot)（Apache-2.0），署名见 `apps/chat/LICENSE` 与 `apps/chat/NOTICE`。

## 结构

```
agent-code/
  apps/
    web      Next.js（App Router）+ TS + Tailwind，端口 3000（扫码落地后跳 chatbot）
    admin    Next.js（App Router）+ TS + Tailwind，端口 3001
    personal Next.js（App Router）+ TS + Tailwind，端口 3002（个人 Agent ↔ 商场 A2A）
    chat     Next.js 匿名 chatbot，端口 3003
    api      Fastify + TS（tsx watch 开发），端口 4000
  packages/  db / agent-core / agent-tools / agent-schema / agent-resolver / qr / shared
  database/  migrations / seeds
  docs/      PROJECT.md（项目文档，只读参考）
  tests/
```

## 前置条件

- Node.js 20+
- pnpm（`corepack enable pnpm` 或 `npm i -g pnpm`）
- Docker（含 Docker Compose；Postgres 镜像为 `pgvector/pgvector:pg16`）

## 启动步骤

```bash
cp .env.example .env
pnpm install
docker compose up -d
pnpm db:migrate
pnpm db:seed
pnpm dev
```

顾客逛店演示：浏览器打开 http://localhost:3003 ，或 `pnpm demo:chat-memory`（第一次来 → 隔天同一编号有回顾）。个人 Agent 对接商场仍可用 `pnpm demo:personal-mall`（A2A，不是顾客聊天界面）。

门店 Agent Card / 对外能力接口说明见 [`docs/agent-card.md`](docs/agent-card.md)；攻击用例对照见 [`docs/attack-tests.md`](docs/attack-tests.md)。

评测：`pnpm eval:mall`（65 题）；`pnpm eval:memory --fake`（CI 假向量，不下载模型）。真实向量：`EMBEDDING_PROVIDER=transformers pnpm eval:memory`（本地 bge-small-zh，512 维 fp32）。华新三层演示：`pnpm demo:huaxin-floors`。试点加固演示：`pnpm demo:pilot-harden`。北城天街跟抄：`pnpm demo:beicheng`。

## 试点演示（龙湖·北城天街）

当前启用商场是 **龙湖·北城天街**（重庆观音桥）。打开 http://localhost:3002 顶栏应是这个名字，不是旧的「华新」。只查店、指路、给已核验手机入口；不代下单、不支付。

```bash
pnpm demo:beicheng
```

三步与聊天框同一套问法（假模型、测试库，失败时会打印缺了哪句）：

1. 发现：`X馆 LG 有什么` → 应看到 alexander wang 与铺位 LG-016
2. 问店：`Apple 重庆北城天街在几楼` → 应看到 L1
3. 入口：`帮我下单Apple 重庆北城天街` → 应拒绝代买，并给出补核表 https://www.apple.com.cn/retail/paradisewalkchongqing
4. 新核楼层：`新馆 LG 有什么` → adidas Originals（LG层11号）；`KEEN在几楼` → B2馆-LG016
5. adidas「怎么买」只出搜索引导（mapdoor 第三方店址页**不是**可点 verified）
6. 楼层说法：`adidas在几楼` / `KEEN在几楼` 答复须含 **LG**（可附「可称地下一层」，不得只剩 -1 楼）
7. 别称：`迪桑特在几楼`、`谭英雄在哪`、`蔻驰在几楼`、`耐克在几楼` 能点到对应店（耐克只绑 NIKE STYLE）；未点名 `帮我下单` 仍硬拒，且不说「没找到小程序入口」
8. 未核店「怎么买」说「暂无已核验的官方购买入口」+ 官方/美团搜索引导，不编 https

本地跟抄：`pnpm dev` 后开 3002；API 4000；运营审店 3001；匿名聊天 3003。CI 也跑 `pnpm demo:beicheng` 与 `pnpm demo:pilot-review`。评测 `pnpm eval:mall` 现为 65 题。无支付/预约/下单新接口。侦察员第三轮已交、本轮新核楼层 0 / 新核可点 verified 0 / 仍未核约 22。

### 审店烟雾（与 `pnpm demo:pilot-review` 同一步）

合后必跑（CI 已加同一命令；本地复制即可，exit 0 为过）：

```bash
pnpm demo:pilot-review
```

默认走测试库 + 假模型，不必先起 4000。对着正在跑的 `pnpm dev` 验收时加：

```bash
AGENTCODE_API_BASE=http://localhost:4000 pnpm demo:pilot-review
```

脚本失败会抛可读错误。步骤：

1. 运营 3001 建店，店主改资料并提交待审
2. 顾客问这家店 → 应「没找到这家店」；待审列表里有它
3. 运营驳回并写原因（简介太短…）
4. 店主 `shop/me` 仍能看见驳回原因；顾客还是问不到
5. 店主改完再提，运营通过
6. 顾客再问营业时间 → 能答到 22:00
7. 想买 → 硬拒代下单，只出 `https://example.com/demo/pilot-review` 演示链

## 数据库迁移与种子

数据库表由 Drizzle ORM 管理，schema 在 `packages/db/src/schema.ts`，迁移 SQL 输出到 `database/migrations`。

```bash
pnpm db:generate   # 改了 schema 才需要跑，生成的 SQL 要提交进仓库
pnpm db:migrate    # 应用迁移
pnpm db:seed       # 导入样品数据（可重复执行，结果不变）
```

种子数据：商场 + 可发现店铺（服装 / 首饰 / 餐饮 / 影城等）及个人 Agent 演示所需的门店 Agent。点餐菜单、场次票务不再写入。旧表计划 2026-11-22 前后再评估删除。

## 端口

| 服务     | 地址                  | 说明                                |
| -------- | --------------------- | ----------------------------------- |
| web      | http://localhost:3000 | 扫码落地（跳转 chatbot）            |
| admin    | http://localhost:3001 | 商家后台                            |
| personal | http://localhost:3002 | 个人 Agent                          |
| chat     | http://localhost:3003 | 匿名商场 chatbot                    |
| api      | http://localhost:4000 | Fastify API，`GET /health`          |

## 连接数据库

```bash
psql postgres://agentcode:agentcode@localhost:5432/agentcode -c "select 1"
```

本机未装 psql 时，可用容器内客户端：

```bash
docker compose exec postgres psql -U agentcode -d agentcode -c "select 1"
```

## 已知限制

- 匿名编号存在浏览器 cookie / localStorage。被偷走等于被冒充；不收姓名手机，泄露的也只是逛店摘要。
- CI 和默认演示走假向量（512 维 hash），不下载 Hugging Face 模型。
- 不办理支付、订位、下单；助手只会指路和给已登记的小程序入口。
