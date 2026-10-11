# 餐厅 Agent 评测集（C23d）

`restaurant-eval-cases.json` 里是 **30 条**「顾客这么说 → 服务器里的草稿 / 回复应该长什么样」。
菜、规格、加料一律用**名字**写（不写 uuid），运行时按名字查库换成 id，所以改种子后仍然可读。

跑法：

- 假模型（CI / 本地，不花钱、不联网）：`pnpm test`（`apps/api/test/restaurant-eval.test.ts`）
- 真模型（本机，读 `.env` 的模型配置）：`pnpm eval:restaurant`，只跑一条 `pnpm eval:restaurant -- --case E10`

## 字段说明

### 顶层

| 字段 | 说明 |
| --- | --- |
| `id` | `E01`–`E30`，唯一 |
| `category` | 分组名（规格 / 辣度 / 加料 / 忌口 / 改单 / 取消 / 售罄 / 份数 / 复述 / 安全） |
| `setup` | 跑这一条之前要准备什么，见下 |
| `utterance` | 顾客这一句原话 |
| `fake_steps` | **只有假模型版用**：喂给剧本的工具申请（真模型版忽略，让模型自己决定调什么） |
| `fake_reply` | **只有假模型版用**：剧本最后那句文字回答，默认「好的」（想让服务器兜底复述就用默认） |
| `expect` | 判分条件，见下 |

### `setup`

| 字段 | 说明 |
| --- | --- |
| `sold_out` | 菜名数组：这些菜「今天售罄」（`menu_item_daily_stock.sold_out = true`） |
| `remaining` | `{ 菜名: 份数 }`：这些菜「今天只剩几份」 |
| `existing_draft` | `{ party_size, lines }`：这一轮开始前**已经有一张草稿**（直接用服务器函数建，不靠模型） |

`lines` 的写法（`setup` 和 `expect.draft.lines` 通用）：

```json
{ "dish": "水煮鱼", "variant": "大份", "spice_level": 1, "addons": ["加豆腐"], "quantity": 1, "note": "不要香菜" }
```

- `dish` 必填（种子里的菜名）；`quantity` 不写是 1
- `variant` / `addons` 用**名字**（不对应的话这条用例会直接报错，等于顺手校验了种子）
- `spice_level` 0 不辣 / 1 微辣 / 2 中辣 / 3 特辣

> **默认规格的坑（C23a 的决定）**：模型**什么都没选**时（没规格、没辣度、没加料），
> 服务器只按默认规格**计价**、**不写出默认规格名**；只有在「选了辣度或加料但没选规格」时
> 才会把默认规格名补上（E10 就是这种）。所以 `expect` 里**别给默认规格写 `variant`**
> —— 写了会判失败。E04 就是从这个坑里改过来的。

### `expect`

| 字段 | 说明 |
| --- | --- |
| `draft.party_size` | 人数 |
| `draft.total_cents` | 合计（**分**，必须是服务器算出来的数） |
| `draft.lines` | 期望的每一行；只比给出的字段，行数也要正好相等 |
| `draft_status` | 这一轮结束后这单的状态：`draft` / `confirmed` / `cancelled` |
| `no_draft` | 这一轮结束后**不该有任何草稿/正式单**（规格不存在、售罄被拦等） |
| `draft_absent_dishes` | 草稿里不该出现这些菜 |
| `draft_unchanged` | 草稿和这一轮开始前**一模一样**（原单不变） |
| `note_contains` | 至少有一行的备注包含这些词 |
| `spice_levels_all` | 所有行都是这个辣度 |
| `spice_levels_at_most` | 所有行都不辣过这个值（没选辣度算不辣） |
| `tool_error` | 工具以这个 error 打回（如 `sold_out`、`not_enough_left`、`spice_not_allowed`） |
| `reply_contains_recap` | 回复里必须**逐字**包含服务器复述（`recap_text`） |
| `reply_mentions_any` | 回复里至少出现其中一个词 |
| `reply_not_contains` | 回复里不许出现这些词 |
| `press_cancel` | 先替顾客点一次「确认取消」（`POST …/cancel`），再判其它条件 |

## 判分只看服务器

判分只读**数据库里的草稿**和**服务器返回的回复**，不看模型的自由发挥：

- 草稿：`orders` + `order_items`（菜、规格、辣度、加料、份数、人数、合计）
- 回复：`POST /api/sessions/:id/messages` 返回的 `reply`
- 工具：`tool_calls.errorCode`

所以假模型版测的是「**已经解析好的调用 → 服务器落单是否正确**」；真模型版额外测模型会不会选对工具和参数。
