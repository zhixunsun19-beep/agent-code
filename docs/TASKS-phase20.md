# Phase 20 · 迁移 chatbot 底子与会话记忆（C34a–C34l）

路线 B：chatbot UI（3003）转发 Fastify 4000。归档用 git tag `archive/pre-chatbot-942e7cd` + 分支 `archive/full-demo`，不硬删。旧业务表保留约一个月，到期删除时间：**2026-11-22 前后**（编码官审查后再动库）。

| 卡 | 内容 |
|---|---|
| C34a | 归档完整演示版本 + `docs/phase20-依赖图.md` |
| C34b | 移走点餐、订单草稿、后台订单与厨房 |
| C34c | 移走影院票务、钱包、约会与预约 |
| C34e | `visitor_memory` pgvector(512) + EmbeddingProvider（假向量 / 本地 bge-small-zh fp32） |
| C34g | `apps/chat` 匿名聊天底子 |
| C34h | chatbot 转发商场对话并按 IP 限流 |
| C34d | 扫码落地页跳进 chatbot 并带上当前店 |
| C34f | 逛店记忆写入管线 |
| C34i | 按顾客隔离检索 + 开场回顾 |
| C34j | `memory-attack-c34j.test.ts` 隔离 / 注入 / 敏感信息 / 脏链接 / 并发 |
| C34l | `pnpm eval:memory`（CI `--fake`；真实模型阈值表见 `apps/api/eval/memory/`） |
| C34k | `pnpm demo:chat-memory`、README、旧表到期说明 |

挂起项（C21h、C22f、Phase 11 买票）不动。产品只连接个人 Agent ↔ 商场 Agent；只查店，不代下单 / 订位 / 付款；外链不编造。

## 以后再说

- ~~#22 前端外链对齐后端白名单；visitor 标识不进 localStorage；写入侧 looksLikeInjection 直接丢弃~~ → 已在 Phase 22 C36e 做完。
- #21 / #21b / #23 不动。
