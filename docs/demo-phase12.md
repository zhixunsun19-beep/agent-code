# Phase 12 演示：店铺 Agent 动态头像（C26a–C26d）

> 零新依赖、不调真模型。头像先放在后台 3001「商场」Tab 的入驻商家列表，和个人 Agent 3002 的方案页。

## 准备

```bash
git fetch && git checkout cursor/phase12-agent-avatar   # PR 合并后用 main
pnpm install
pnpm db:migrate        # 会多出 0040_agent_avatar
pnpm db:seed
pnpm dev
```

## 验收步骤

1. 打开 http://localhost:3001（输入 ADMIN_TOKEN）→「商场」Tab → 每家入驻店左边有小圆头像（品类色 + 图标，慢慢「呼吸」）。
2. 给某家店选「品类」「图标」，点「上传 Logo」选一张 png / jpg / webp：头像变成 Logo，只轻轻放大缩小、不转；点「删除 Logo」回到图标。传 svg 或超大文件：看到中文红字拒绝。
3. 切 offline：「店铺」Tab 把这家设成不营业 → 回到「商场」Tab，5 秒内头像变灰、不动；设回营业变回彩色。
4. thinking / speaking：个人 Agent（http://localhost:3002）让它向这家店查询一次，头像会短暂「思考」（有卫星绕圈，≥32px）再「说话」（光晕变亮），几秒后回到空闲。太快看不清的话，可以直接命令行连点（备选）：
   `curl -s "http://localhost:4000/api/agents/status?ids=<店铺agent_id>"`，看返回里的 `state`。
5. 减少动画：系统设置里打开「减弱动态效果」，刷新页面，所有头像静止，灰色的仍是灰的。
6. 标签页不可见：切走再切回，浏览器开发者工具「网络」里可见切走时不发请求，切回来立刻发一次。
7. 个人 Agent 里打开一个带店铺名的方案页，店铺名旁也有小头像。

## 状态接口

`GET /api/agents/status?ids=id1,id2,...`：公开、只读、限速（按真实客户端 IP 分桶，每 IP 每分钟 120 次，超限 429）。一次最多 50 个 id，**超过 50 个直接返回 400 是有意的边界**（不截断，前端 hook 自己按 50 个一批分开请求）。只返回 `{ statuses: [{ agent_id, state }] }`，state 为 idle / thinking / speaking / offline。非法 / 不存在 / 不在商场里的 id 不返回、也不报错。

优先级：offline（没营业或 Agent 停用）> thinking（有外部调用在处理，最多算 10 秒）> speaking（刚回答完 5 秒内）> idle。

## 已知限制

- 外部凭证（external_clients）和店铺没有一一对应，所以「凭证停用 → offline」没做，只按营业状态和 Agent 状态。
- 个人方案页**有意只显示类别图标、不显示 Logo**（方案数据里没有 Logo，也不为此多读大图）；状态用方案里的店铺 agent id。
- thinking / speaking 是内存记录，API 重启后清空。

## 限速与代理（审查修复）

- `buildApp` 默认不信任 `X-Forwarded-For`（`trustProxy: false`）：限速用 TCP 对端地址，外部伪造该头无效。
- 服务入口 `apps/api/src/index.ts` 默认 `API_TRUST_PROXY=loopback`：只有「直连对端是本机回环地址」（即本机 Next 转发）才采用 `X-Forwarded-For`，并取右边第一个不受信地址，请求自带的伪造前缀没用；非回环的直连请求带该头也无效。填 `off` 关闭；也可填受信代理的地址 / 网段（逗号分隔）。

## 「示例日料显示 offline」的原因（已实查）

不是故障。开发库里示例日料 `is_open = true`，但营业时间是 `{"mon-sun": "11:00-21:30"}`，我查看时是北京时间 09:30–09:42，还没到 11:00，按营业时间算「没营业」，所以是 offline。11:00–21:30 之间会回到 idle。
