# Agent Code

AI Agent 与物理世界的接口：为现实世界中的对象、地点和服务建立可发现、可交互、可执行的 AI Agent 入口。项目背景详见 `docs/PROJECT.md`。

当前状态：**C01 monorepo 骨架**（仅骨架，无业务代码）。

## 结构

```
agent-code/
  apps/
    web      Next.js（App Router）+ TS + Tailwind，端口 3000
    admin    Next.js（App Router）+ TS + Tailwind，端口 3001
    api      Fastify + TS（tsx watch 开发），端口 4000
  packages/  agent-core / agent-tools / agent-schema / agent-resolver / qr / shared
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
pnpm dev
```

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
