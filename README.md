# Agent Code

![CI](https://github.com/zhixunsun19-beep/agent-code/actions/workflows/ci.yml/badge.svg)

AI Agent 与物理世界的接口：为现实世界中的对象、地点和服务建立可发现、可交互、可执行的 AI Agent 入口。项目背景详见 `docs/PROJECT.md`。

当前状态：**C01 monorepo 骨架**（仅骨架，无业务代码）。

## 结构

```
agent-code/
  apps/
    web      Next.js（App Router）+ TS + Tailwind，端口 3000
    admin    Next.js（App Router）+ TS + Tailwind，端口 3001
    personal Next.js（App Router）+ TS + Tailwind，端口 3002（至洵的个人 Agent）
    api      Fastify + TS（tsx watch 开发），端口 4000
  packages/  db / agent-core / agent-tools / agent-schema / agent-resolver / qr / shared
  database/  migrations / seeds
  docs/      PROJECT.md（项目文档，只读参考）
  tests/
```

## 前置条件

- Node.js 20+
- pnpm（`corepack enable pnpm` 或 `npm i -g pnpm`）
- Docker（含 Docker Compose）

## 启动步骤

```bash
cp .env.example .env
pnpm install
docker compose up -d
pnpm db:migrate
pnpm db:seed
pnpm dev
```

现场 Demo 九步操作见 [`docs/demo-phase1.md`](docs/demo-phase1.md)（对应 PROJECT.md §55）。

门店 Agent Card / 对外能力接口说明见 [`docs/agent-card.md`](docs/agent-card.md)；攻击用例对照见 [`docs/attack-tests.md`](docs/attack-tests.md)。演示脚本：`AGENTCODE_CLIENT_TOKEN=xxx pnpm demo:agent`（餐厅）、`pnpm demo:cinema`（影院）、`pnpm demo:mall`（商场发现）、`pnpm personal:init` + `pnpm demo:personal`（个人 Agent，见 [`docs/demo-phase8.md`](docs/demo-phase8.md)）。旧的 `/assistant` 只保留跳转提示。

## 数据库迁移与种子

数据库表由 Drizzle ORM 管理，schema 在 `packages/db/src/schema.ts`，迁移 SQL 输出到 `database/migrations`。

```bash
pnpm db:generate   # 改了 schema 才需要跑，生成的 SQL 要提交进仓库
pnpm db:migrate    # 应用迁移
pnpm db:seed       # 导入样品数据（可重复执行，结果不变）
```

种子数据：1 个组织、1 家餐厅、10 张桌，每张桌配 1 个 agent 和 1 个启用码，外加 1 个停用码。

## 端口

| 服务   | 地址                 | 说明                          |
| ------ | -------------------- | ----------------------------- |
| web    | http://localhost:3000 | 用户端 Next.js 应用          |
| admin  | http://localhost:3001 | 商家后台 Next.js 应用        |
| api    | http://localhost:4000 | Fastify API，`GET /health`   |

## 连接数据库

```bash
psql postgres://agentcode:agentcode@localhost:5432/agentcode -c "select 1"
```

本机未装 psql 时，可用容器内客户端：

```bash
docker compose exec postgres psql -U agentcode -d agentcode -c "select 1"
```
