# Agent Code

## The Interface Between AI Agents and the Physical World

> **项目定位：为现实世界中的对象、地点和服务建立可发现、可交互、可执行的 AI Agent 入口。**

---

# 1. 项目概述

## 1.0 连接优先（2026-10-16 纠偏）

> **我们做的是连接，不是店面。**

三条链路：

```text
个人 Agent（中国大厂做 / personal 演示客户端）
      ↕ 提问、提要求、拿结构化反馈
商场 Agent（我们主战场：发现、汇总、回答）
      ↕ Agent Card / 能力清单 / 外链
店家 Agent（薄模板：名片 + 会什么 + 外链小程序/官网）
```

付款走微信 / 支付宝（外置）；本仓库不自研结账。餐厅 / 影院完整店面（点餐、座位图等）已合演示可留，**不再扩建新店面产品卡**。详见 `docs/TASKS-phase13.md`。

## 1.1 项目愿景

传统二维码解决的是：

```text
现实世界
   ↓
二维码
   ↓
网页 / 菜单 / 信息
```

Agent Code 希望建立的是：

```text
现实世界
   ↓
Agent Code
   ↓
Agent Identity
   ↓
Context
   ↓
AI Agent
   ↓
Tools / APIs
   ↓
真实行动
```

Agent Code 不应该被定义为“AI 二维码”。

二维码只是第一阶段用于连接用户与 Agent 的载体。

真正的核心是：

> **让现实世界中的对象拥有一个可以被人或其他 Agent 发现、理解和调用的 Agent 身份。**

---

# 2. 第一阶段应用场景

## 2.1 MVP：餐厅

第一阶段选择餐厅，不代表最终产品只服务餐厅。

餐厅只是最适合验证产品价值的第一个场景，因为：

* 用户已经习惯扫码；
* QR 点餐已经普及；
* 用户需求高度明确；
* 商家已经有数字菜单；
* 用户存在大量“选择困难”；
* 点餐本身就是一个可以执行的任务；
* Agent 可以直接连接订单系统。

因此：

> **餐厅是 MVP，不是最终市场。**

---

# 3. 核心问题

传统 QR 点餐已经解决：

* 查看菜单
* 查看价格
* 下单
* 支付

因此 Agent Code 不能只是：

> “QR + ChatGPT”。

Agent Code 必须解决传统二维码没有很好解决的问题：

### 3.1 决策问题

用户：

> “3个人，预算300，不吃辣，第一次来。”

Agent：

> 自动规划适合的菜单组合。

---

### 3.2 复杂需求

用户：

> “两份不要香菜，一份少辣，饮料全部无糖。”

Agent：

> 将自然语言转换成结构化订单要求。

---

### 3.3 持续服务

传统 QR：

```text
扫码
↓
点餐
↓
结束
```

Agent Code：

```text
扫码
↓
推荐
↓
点餐
↓
加菜
↓
催菜
↓
呼叫服务员
↓
修改订单
↓
结账
↓
评价
```

---

# 4. 用户核心流程

## 4.1 用户进入餐厅

用户看到：

```text
┌──────────────────────┐
│                      │
│       Agent Code     │
│                      │
│   Scan / Connect     │
│                      │
└──────────────────────┘
```

---

## 4.2 用户扫码

QR 中不直接存储完整商家数据。

只存储一个解析 ID：

```text
agent://ac_8f72ab
```

或者：

```text
https://agentcode.example/a/ac_8f72ab
```

Resolver 根据 ID 查询 Agent。

---

## 4.3 Agent Resolver

```text
QR
 ↓
Agent Code ID
 ↓
Resolver
 ↓
Agent Identity
 ↓
Restaurant Context
```

Resolver 返回：

```json
{
  "agent_id": "agent_001",
  "object_id": "restaurant_102",
  "location_id": "branch_03",
  "context": "restaurant",
  "table_id": "table_12"
}
```

---

# 5. Agent Identity

每一个现实世界 Agent 都必须拥有唯一身份。

建议：

```text
Agent ID
Object ID
Organization ID
Location ID
Context ID
```

例如：

```text
Organization
└── Restaurant
    └── Branch
        ├── Table 01 → Agent
        ├── Table 02 → Agent
        ├── Table 03 → Agent
        └── Entrance → Agent
```

---

# 6. Agent Code 数据结构

第一版：

```json
{
  "code_id": "AC-8F72AB",
  "agent_id": "AG-001",
  "object_id": "REST-102",
  "context_type": "restaurant",
  "context_id": "table-12",
  "status": "active"
}
```

第二版：

```json
{
  "code_id": "AC-8F72AB",
  "agent_id": "AG-001",
  "object": {
    "type": "restaurant",
    "id": "REST-102"
  },
  "location": {
    "branch_id": "BRANCH-03",
    "table_id": "TABLE-12"
  },
  "capabilities": [
    "recommend",
    "menu_query",
    "create_order",
    "modify_order",
    "call_staff"
  ],
  "permissions": [
    "read_menu",
    "create_order"
  ],
  "endpoint": "/api/agents/AG-001"
}
```

---

# 7. 核心架构

```text
                    ┌───────────────┐
                    │   Agent Code  │
                    └───────┬───────┘
                            ↓
                    ┌───────────────┐
                    │ Agent Resolver│
                    └───────┬───────┘
                            ↓
                    ┌───────────────┐
                    │Agent Identity │
                    └───────┬───────┘
                            ↓
              ┌─────────────┼─────────────┐
              ↓             ↓             ↓
          Context       Knowledge      Permissions
              │             │             │
              └─────────────┼─────────────┘
                            ↓
                    ┌───────────────┐
                    │     Agent     │
                    └───────┬───────┘
                            ↓
          ┌─────────────────┼─────────────────┐
          ↓                 ↓                 ↓
        Tools             Memory             RAG
          ↓
     External APIs
          ↓
     Real-world action
```

---

# 8. 系统模块

## 8.1 Agent Registry

负责：

* 创建 Agent
* 查询 Agent
* 更新 Agent
* 删除 Agent
* Agent 状态管理
* Agent 能力管理

API：

```http
POST /api/agents
GET /api/agents/:id
PATCH /api/agents/:id
DELETE /api/agents/:id
```

---

# 9. Agent Code Resolver

负责：

```text
Code ID
↓
Agent ID
↓
Context
↓
Capabilities
```

API：

```http
GET /api/codes/:codeId
```

返回：

```json
{
  "agent_id": "AG-001",
  "context": {
    "type": "restaurant",
    "restaurant_id": "REST-102",
    "table_id": "TABLE-12"
  }
}
```

---

# 10. Context Engine

Context 是项目的核心。

Agent 必须知道：

```text
我是谁？
用户在哪里？
用户面对什么？
当前状态是什么？
用户有什么权限？
```

餐厅：

```json
{
  "restaurant": "XX Restaurant",
  "branch": "Tokyo Branch",
  "table": "12",
  "opening": true,
  "queue": 4
}
```

---

# 11. Knowledge Layer

第一阶段：

```text
Menu
Restaurant Info
Opening Hours
Promotion
FAQ
```

第二阶段：

```text
PDF
Images
Documents
Policies
Product Database
```

第三阶段：

使用 RAG：

```text
User Question
↓
Retriever
↓
Relevant Knowledge
↓
LLM
↓
Answer
```

---

# 12. Tool Layer

这是 Agent 真正产生价值的地方。

第一阶段 Tools：

```text
get_menu
get_menu_item
recommend_items
create_order
add_item
remove_item
modify_order
get_order_status
```

第二阶段：

```text
call_staff
request_cutlery
request_water
call_waiter
reservation
payment
```

---

# 13. Tool 安全原则

LLM 不应该直接修改数据库。

错误：

```text
LLM
 ↓
Database
```

正确：

```text
LLM
 ↓
Tool
 ↓
Validation
 ↓
Business Rules
 ↓
Database
```

例如：

```text
create_order()
↓
验证餐厅
↓
验证桌位
↓
验证商品
↓
验证价格
↓
验证库存
↓
创建订单
```

参考 AI Restaurant 项目，其后端承担餐厅、菜单、桌位、订单等数据，并处理 Agent tool calls 与交易验证；这一架构应该作为本项目第一阶段的重要参考。

---

# 14. Session

每一次扫码建立一个 Session。

```json
{
  "session_id": "SESSION-001",
  "agent_id": "AG-001",
  "user_id": null,
  "context_id": "TABLE-12",
  "created_at": "...",
  "expires_at": "..."
}
```

Session 可以携带：

```text
用户需求
购物车
当前订单
上下文
对话历史
权限
```

---

# 15. 用户端 UI

第一版不要做 App。

采用：

```text
QR
↓
Mobile Web
↓
Agent Chat UI
```

原因：

* 用户不需要下载；
* 不需要注册；
* 使用门槛低；
* 适合快速验证；
* 与现有 QR 使用习惯兼容。

---

# 16. Agent UI

界面不要设计成传统 ChatGPT。

顶部：

```text
XX Restaurant
Table 12
● Open
```

中间：

```text
AI Agent Conversation
```

底部：

```text
[ 输入你的需求 ]

[ 推荐菜品 ]
[ 查看菜单 ]
[ 当前订单 ]
[ 呼叫服务员 ]
```

重点是：

> **Chat + Action**

而不是纯 Chat。

---

# 17. 商家后台

第一版：

```text
Dashboard
├── Restaurant
├── Menu
├── Tables
├── Agent
├── Agent Codes
└── Orders
```

商家可以：

### 创建餐厅

```text
Name
Address
Opening Hours
```

### 创建菜单

```text
Category
Name
Description
Price
Availability
Tags
```

### 创建 Agent Code

```text
Select:
Restaurant / Branch / Table

Generate:
Agent Code
QR Code
```

---

# 18. QR Code 生成

商家点击：

```text
Generate Agent Code
```

系统生成：

```text
Agent ID
+
Code ID
+
QR
```

二维码只负责连接：

```text
QR
↓
Agent Resolver
```

不要把菜单、价格等数据直接写进 QR。

---

# 19. 第一版数据库

建议 PostgreSQL。

核心表：

```text
users
organizations
agents
agent_codes
locations
contexts
restaurants
tables
menu_categories
menu_items
sessions
messages
tools
orders
order_items
```

关系：

```text
Organization
    ↓
Restaurant
    ↓
Branch
    ↓
Context
    ↓
Agent
    ↓
Agent Code
```

---

# 20. 技术栈

## Frontend

```text
Next.js / React
TypeScript
Tailwind CSS
```

## Backend

推荐：

```text
Node.js
TypeScript
NestJS / Fastify
```

## Database

```text
PostgreSQL
Redis
```

## AI

设计成 Provider Abstraction：

```text
LLMProvider
├── OpenAI
├── Claude
├── Gemini
└── Domestic LLM
```

不要把系统和单一模型绑定。

---

# 21. Agent Engine

核心接口：

```typescript
interface Agent {
  id: string;
  identity: AgentIdentity;
  context: AgentContext;
  capabilities: Capability[];
  tools: Tool[];
}
```

---

# 22. Tool Interface

```typescript
interface AgentTool {
  name: string;
  description: string;
  inputSchema: JSONSchema;
  execute(input: unknown, context: ToolContext): Promise<ToolResult>;
}
```

例如：

```typescript
createOrder({
  tableId,
  items
})
```

---

# 23. Agent Loop

第一版：

```text
User
 ↓
Agent
 ↓
Intent Detection
 ↓
Context Retrieval
 ↓
Tool Selection
 ↓
Tool Execution
 ↓
Result
 ↓
Agent
 ↓
User
```

例如：

```text
User:
“三个人预算300，推荐一下。”

↓
Agent

↓
get_menu()

↓
Menu

↓
recommend_items()

↓
Recommendation

↓
User:
“就这样，帮我下单。”

↓
create_order()

↓
Order

↓
Agent:
“已下单。”
```

---

# 24. 推荐系统

第一版不要训练自己的推荐模型。

使用：

```text
LLM
+
Structured Menu
+
Business Rules
```

输入：

```text
人数
预算
口味
忌口
用户需求
```

输出：

```text
商品
数量
理由
总价
```

必须让 Agent 输出结构化结果：

```json
{
  "items": [
    {
      "item_id": "001",
      "quantity": 2,
      "reason": "适合3人"
    }
  ],
  "total": 286
}
```

---

# 25. 订单系统

Agent 不能直接创建最终订单。

流程：

```text
Recommendation
↓
Draft Order
↓
User Confirmation
↓
Validation
↓
Final Order
```

这是非常重要的安全机制。

---

# 26. 人工接管

任何时候：

```text
User
 ↓
Agent
 ↓
无法处理
 ↓
Human Handoff
```

例如：

> “我要投诉。”

Agent：

> “我可以帮你联系工作人员。”

然后：

```text
create_support_ticket()
```

---

# 27. 第二阶段：从点餐 Agent 升级成服务 Agent

增加：

```text
Order Modification
Call Staff
Request Items
Order Status
Reservation
Payment
Feedback
```

最终：

```text
Arrival
↓
Reservation
↓
Menu
↓
Recommendation
↓
Order
↓
Service
↓
Payment
↓
Feedback
```

此时 Agent Code 的价值明显超过传统 QR。

---

# 28. 实时系统

参考 DineOS。

其架构把 QR、数字菜单、AI 推荐、订单和厨房 KDS 连接起来，并通过 Socket.io 将订单实时推送到厨房/服务端。

本项目第二阶段加入：

```text
WebSocket / Socket.IO
```

流程：

```text
Customer Agent
      ↓
Order
      ↓
Backend
      ↓
WebSocket
      ↓
Kitchen
      ↓
Waiter
```

---

# 29. 商家数据分析

第一版：

```text
Orders
Revenue
Agent Usage
```

第二版：

```text
Most Asked Questions
Most Recommended Items
Most Compared Items
Average Order Value
Agent Conversion Rate
```

重点指标：

```text
QR Scan Rate
Agent Engagement Rate
Recommendation → Order Rate
Average Order Value
Human Handoff Rate
```

---

# 30. 用户为什么愿意扫码

必须验证：

### 传统 QR

```text
扫码
↓
菜单
```

### Agent Code

```text
扫码
↓
“告诉我你的需求”
↓
Agent 帮你完成选择
```

核心实验：

A/B Test：

```text
A:
传统 QR 菜单

B:
Agent Code
```

比较：

```text
扫码率
点餐完成率
点餐时间
客单价
加购率
人工咨询次数
```

---

# 31. 商家为什么愿意付钱

必须验证三个价值：

### 增收

```text
AI Recommendation
↓
Upsell / Cross-sell
↓
Average Order Value ↑
```

### 降本

```text
FAQ
↓
Agent
↓
Staff workload ↓
```

### 数据

```text
Customer Intent
↓
Analytics
↓
Business Decisions
```

---

# 32. MVP 验证目标

第一版不要追求：

```text
10000 restaurants
```

只需要：

```text
1 restaurant
10 tables
50 users
100 orders
```

完成真实测试。

---

# 33. MVP 成功标准

第一阶段至少验证：

```text
≥ 30%
扫码用户主动与 Agent 互动

≥ 20%
互动用户使用推荐功能

≥ 10%
推荐用户完成基于推荐的订单

Agent 能处理：
菜单查询
推荐
自然语言备注
订单创建
```

这些数字是项目内部的**验证目标，不是行业标准**。

实际测试后根据数据调整。

---

# 34. 第二个应用场景：酒店

餐厅 MVP 成功后，将 Context 抽象。

```text
Restaurant Agent
↓
Hotel Agent
```

Hotel Room Agent：

```text
WiFi
Breakfast
Room Service
Housekeeping
Maintenance
Checkout
```

Agent Code：

```text
Room 1203
```

用户：

> “明早7点叫早餐。”

Agent：

```text
reservation()
```

---

# 35. 第三个应用场景：设备 Agent

这是长期非常重要的方向。

例如：

```text
Machine
↓
Agent Code
↓
Machine Agent
```

Agent 能：

```text
查看说明书
查看状态
解释错误代码
指导操作
创建维修工单
联系工程师
```

这时 Agent Code 已经从：

> Consumer Service

进入：

> Industrial Agent

---

# 36. 第四个应用场景：博物馆

```text
Exhibit
↓
Agent Code
↓
Exhibit Agent
```

功能：

```text
AI讲解
问答
关联展品
路线规划
个性化参观
生成参观笔记
```

---

# 37. 第五个应用场景：汽车

```text
Vehicle
↓
Agent Code
↓
Vehicle Agent
```

功能：

```text
车辆信息
使用说明
故障解释
维修预约
救援
服务记录
```

---

# 38. 通用 Agent Schema

当第二、第三个行业出现后，开始抽象：

```typescript
interface PhysicalAgent {
  id: string;

  identity: {
    objectId: string;
    ownerId: string;
    type: string;
  };

  context: {
    location?: string;
    state?: Record<string, unknown>;
  };

  capabilities: Capability[];

  tools: Tool[];

  permissions: Permission[];

  endpoint: string;
}
```

这一步意味着：

> **餐厅不再是系统本身，而是 Agent Code 的一个模板。**

---

# 39. Agent Capability

定义：

```json
{
  "capabilities": [
    "query",
    "recommend",
    "reserve",
    "order",
    "control",
    "repair",
    "support"
  ]
}
```

不同 Agent 拥有不同能力。

---

# 40. Agent Card

参考 Straits Agents。

Straits 已经实现 A2A，并让 Agent 暴露 Agent Card 和 JSON-RPC endpoint；Agent Card 描述 Agent 的名称、能力、技能等。

本项目后期也应该支持：

```http
GET /.well-known/agent.json
```

返回：

```json
{
  "name": "XX Restaurant Agent",
  "description": "Restaurant service agent",
  "capabilities": [
    "menu",
    "recommend",
    "order",
    "reservation"
  ],
  "endpoint": "https://..."
}
```

---

# 41. Human → Agent

第一阶段：

```text
Human
 ↓
QR
 ↓
Agent
```

---

# 42. Agent → Agent

第二阶段：

```text
Personal Agent
       ↓
Restaurant Agent
       ↓
Reservation
```

例如：

用户：

> “帮我找一个适合三个人的晚餐。”

Personal Agent：

```text
Search
↓
Restaurant Agents
↓
Compare
↓
Reservation
```

---

# 43. Agent Code 的长期形态

最终可能形成：

```text
Human
  ↓
Personal Agent
  ↓
Agent Discovery
  ↓
Physical Agent
  ↓
Tools
  ↓
Real-world Action
```

Agent Code 负责：

> **Physical Agent Discovery**

---

# 44. 为什么 QR 不是最终形态

第一阶段：

```text
QR
```

第二阶段：

```text
QR + NFC
```

第三阶段：

```text
Camera Recognition
```

第四阶段：

```text
AR / Smart Glasses
```

最终：

```text
Personal Agent
↓
自动发现附近 Physical Agents
```

因此：

> Agent Code 是身份/入口概念，而不应该被锁死在二维码上。

---

# 45. 安全体系

必须从 MVP 开始考虑。

## 身份验证

```text
Agent ID
+
Organization ID
```

## 权限

```text
READ
WRITE
EXECUTE
PAY
ADMIN
```

例如：

```text
Customer:
READ_MENU
CREATE_ORDER

Staff:
UPDATE_ORDER

Admin:
MANAGE_AGENT
MANAGE_MENU
```

---

# 46. 高风险操作确认

以下操作必须确认：

```text
支付
取消订单
高金额交易
删除数据
修改关键设备状态
```

流程：

```text
Agent
↓
Prepare Action
↓
User Confirmation
↓
Execute
```

---

# 47. Agent 不应该拥有无限权限

禁止：

```text
LLM
 ↓
任意 API
```

必须：

```text
LLM
 ↓
Allowed Tools
 ↓
Permission Check
 ↓
Business Rules
 ↓
Execution
```

---

# 48. 日志

记录：

```text
Agent ID
Session ID
User ID
Tool
Input
Output
Timestamp
Success / Failure
```

尤其记录：

```text
谁让 Agent 执行了什么操作
```

---

# 49. 项目开发阶段总览

## Phase 0 — Concept

目标：

```text
明确 Agent Code 定义
明确 MVP
明确用户价值
明确商家价值
```

---

## Phase 1 — Foundation

开发：

```text
Repository
Database
Authentication
Agent Registry
Agent Code Registry
QR Generator
Resolver
```

---

## Phase 2 — Restaurant MVP

开发：

```text
Restaurant
Menu
Table
Session
Agent
RAG
Tools
Order
```

---

## Phase 3 — Agent Service

开发：

```text
Recommendation
Natural Language Ordering
Order Modification
Staff Handoff
Service Requests
```

---

## Phase 4 — Merchant Platform

开发：

```text
Dashboard
Analytics
Agent Management
Code Management
Menu Management
Order Management
```

---

## Phase 5 — Real-time

开发：

```text
WebSocket
Kitchen
Waiter
Notifications
Order Status
```

---

## Phase 6 — General Agent Model

抽象：

```text
Agent
Context
Capability
Tool
Permission
Session
```

---

## Phase 7 — Agent Card / A2A

开发：

```text
Agent Card
Discovery
JSON-RPC
A2A
Agent-to-Agent
```

---

## Phase 8 — Multi-industry

模板：

```text
Restaurant
Hotel
Retail
Museum
Machine
Vehicle
Office
```

---

# 50. 推荐 Repository 结构

```text
agent-code/
│
├── apps/
│   ├── web/
│   ├── admin/
│   └── api/
│
├── packages/
│   ├── agent-core/
│   ├── agent-tools/
│   ├── agent-schema/
│   ├── agent-resolver/
│   ├── qr/
│   └── shared/
│
├── database/
│   ├── migrations/
│   └── seeds/
│
├── docs/
│   ├── architecture.md
│   ├── agent-code-spec.md
│   ├── agent-card.md
│   └── api.md
│
├── tests/
│
├── docker-compose.yml
├── README.md
└── PROJECT_DEVELOPMENT.md
```

---

# 51. 第一周开发任务

## Day 1

建立：

```text
Git repository
Monorepo
README
Architecture
```

---

## Day 2

建立 PostgreSQL：

```text
organizations
agents
agent_codes
restaurants
tables
```

---

## Day 3

完成：

```text
Agent CRUD
Agent Code CRUD
```

---

## Day 4

完成：

```text
QR Generator
QR Resolver
```

---

## Day 5

完成：

```text
扫码
↓
Agent Landing Page
```

---

## Day 6

接入 LLM：

```text
User
↓
Agent
↓
Restaurant Context
↓
Response
```

---

## Day 7

完成第一个完整 Demo：

```text
扫码
↓
识别餐厅
↓
进入 Agent
↓
询问菜单
↓
推荐菜品
```

---

# 52. 第二周

完成：

```text
Menu RAG
Order Tool
Create Order
Order Confirmation
```

Demo：

> “三个人，预算300，不吃辣，帮我推荐。”

↓

Agent 推荐。

↓

> “就这样，下单。”

↓

创建订单。

---

# 53. 第三周

完成：

```text
Order Modification
Call Staff
Order Status
Session
```

---

# 54. 第四周

完成：

```text
Merchant Dashboard
Agent Code Management
Order Dashboard
Basic Analytics
```

---

# 55. 第一个 Demo 必须做到

最终现场演示：

```text
① 扫码

② Agent 自动知道：
   XX餐厅
   XX桌

③ 用户：
   “三个人，预算300，
    不吃辣，第一次来。”

④ Agent 推荐

⑤ 用户：
   “一个人不吃香菜。”

⑥ Agent 自动修改方案

⑦ 用户：
   “下单。”

⑧ Agent 创建订单

⑨ 商家后台立即看到订单
```

如果这个 Demo 跑通：

> **Agent Code MVP 就成立了。**

---

# 56. 三个 GitHub 项目的经验如何吸收

## AI Restaurant

重点学习：

```text
configKey
Restaurant Context
Agent Session
Tool Calling
Backend Validation
```

它证明：

> 一个入口可以根据唯一配置把用户连接到特定餐厅 Agent；后端负责加载菜单/桌位上下文并处理订单工具。

---

## DineOS / RestaurantGPT

重点学习：

```text
Multi-tenant
QR
Digital Menu
AI Concierge
Order
KDS
Realtime
Analytics
```

它证明：

> Agent 可以成为整个餐厅交易和服务流程的一部分，而不仅是聊天界面。

---

## Straits Agents

重点学习：

```text
Agent Identity
Agent Card
Skills
Tools
Memory
RAG
A2A
JSON-RPC
```

它提供了从“一个 Agent 应用”走向“Agent 平台”的参考路径。

---

# 57. 三个项目不能直接复制的地方

本项目的核心差异应该是：

```text
Existing:
QR
↓
Specific Application

Agent Code:
Physical Object
↓
Agent Identity
↓
Context
↓
Capabilities
↓
Tools
↓
Action
```

因此本项目真正需要创新的地方：

### 1. Agent Code Identity

一个现实对象如何拥有唯一 Agent 身份。

### 2. Context

Agent 如何知道：

```text
我在哪里？
我面对什么？
当前状态是什么？
```

### 3. Capability Discovery

用户/Agent 如何知道：

```text
这个 Agent 能干什么？
```

### 4. Permission

Agent 能做什么，不能做什么。

### 5. Agent Discovery

未来如何让 Personal Agent 自动发现 Physical Agent。

---

# 58. 最终产品形态

最终不是：

```text
一个二维码
```

而是：

```text
Physical World
       ↓
Agent Code
       ↓
Agent Identity
       ↓
Agent Discovery
       ↓
Context
       ↓
Knowledge
       ↓
Capabilities
       ↓
Tools
       ↓
Permissions
       ↓
Action
```

---

# 59. 项目最终愿景

## Short Term

> **AI Restaurant Agent**

验证：

```text
QR
→
Agent
→
Recommendation
→
Order
```

---

## Medium Term

> **Physical Agent Platform**

支持：

```text
Restaurant
Hotel
Retail
Museum
Machine
Vehicle
```

---

## Long Term

> **Physical World Agent Network**

让：

```text
Every important physical object
```

都可以拥有：

```text
Identity
+
Context
+
Capabilities
+
Agent
```

最终实现：

```text
Human Agent
      ↕
Physical Agent
      ↕
Business Agent
      ↕
Tool / API
```

---

# 60. 最终项目一句话

> **Agent Code is an identity and interaction layer that connects AI agents with the physical world.**

中文：

> **Agent Code 是连接 AI Agent 与现实世界的身份与交互层。**

---

# 61. 当前开发优先级

```text
P0（连接优先 · Phase 13）
商场 Agent 问答与结构化反馈
通用店家薄模板 generic（名片 / 能力 / 外链）
能力可发现清单（skills，轻量 JSON）
personal 演示：只聊商场 + 头像

P1（已合、可演示、不再扩建店面）
餐厅 / 影院点餐买票界面（Phase 9–12）
Agent Card / 凭证 / 白名单（Phase 4）
商场导览搜店（Phase 6）
多 Agent 约会演示（Phase 7，标为旧演示）

P2
真小程序 / 微信 SKILL 对接（以后再说）
轻量 RAG（以后再说）
多商场城市平台（以后再说）

明确不做（本阶段）
完整店家 POS / 会员
自研真实支付 / 充值提现
继续开餐厅座位图、菜单规格等新店面卡
引入 MCP SDK 等重依赖（未另批前）
```

任务总表：Phase 1 见 `docs/TASKS.md`；Phase 13 见 `docs/TASKS-phase13.md`。

---

# 62. 当前不要做

连接优先阶段明确禁止范围膨胀：

```text
❌ 独立手机 App
❌ 自研大模型
❌ 自研真实支付 / 充值提现（付款外置微信/支付宝）
❌ 完整店家 POS / 复杂会员
❌ 继续打磨餐厅/影院点餐买票当产品（已合演示可留，不再开新店面卡）
❌ 本包上向量 RAG
❌ 未获批准引入 MCP SDK 等重依赖
❌ 一开始做区块链 / AR
```

第一目标：

> **证明 personal（或大厂个人 Agent）只跟商场说话，就能发现店家并拿到可机读反馈；店家只需薄名片与外链。**

---

# 63. 项目成功的真正标准

不是：

> “我们的 Agent 很聪明。”

而是：

> **用户完成一件现实任务所需要的步骤减少了。**

例如：

传统：

```text
打开菜单
↓
浏览
↓
比较
↓
询问服务员
↓
修改
↓
下单
```

Agent：

```text
表达需求
↓
确认
↓
完成
```

如果能够证明这一点：

> **Agent Code 才真正有存在的必要。**

---

# 64. 最终路线

```text
                  Agent Code
                      │
                      ▼
              ┌──────────────┐
              │ Restaurant MVP│
              └──────┬───────┘
                     ↓
              Agent Service
                     ↓
              Merchant Platform
                     ↓
             Generic Agent Model
                     ↓
             Agent Capability
                     ↓
               Agent Card
                     ↓
                 A2A
                     ↓
            Physical Agent Network
                     ↓
          Personal Agent ↔ Physical Agent
```

---

## 项目当前最重要的下一步

**不要继续扩展功能。**

直接进入：

> **Phase 1：Restaurant Agent Code MVP**

第一条必须跑通的链路：

```text
Generate Agent Code
        ↓
Print QR
        ↓
Scan
        ↓
Resolve Agent
        ↓
Load Restaurant Context
        ↓
Start Session
        ↓
Talk to Agent
        ↓
Recommendation
        ↓
Create Order
        ↓
Merchant receives order
```

这条链路跑通之后，再开始考虑第二行业和 Agent Card。

---

## 参考项目

* [AI Agent Restaurant — frontend](https://github.com/buzadandeveloper/ai-agent-restaurant-frontend) — 参考 QR/configKey、餐厅上下文、Agent Widget 和商家后台。
* [RestaurantGPT / DineOS (https://github.com/Dwarika202249/restaurant-gpt)](https://github.com/Dwarika202249/restaurant-gpt) — 参考 QR → AI Concierge → Order → KDS → Analytics 的完整业务闭环。
* [Straits Agents](https://github.com/Straits-AI/straits-agents) — 参考 Agent Identity、Agent Card、Tools、Skills、RAG、Memory 和 A2A。           