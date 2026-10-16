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

## 真实客户端 IP 实测（审查修复）

**发现的问题**：Next 的 `rewrites` 转发**不会**带真实客户端 IP；浏览器自带的 `X-Forwarded-For` 还会被原样转给 API。只靠「API 信任回环转发」会让任何人用随便编的头绕过限速（实测：`curl -H 'X-Forwarded-For: 1.2.3.4' localhost:3001/api/agents/status?...`，API 里 `request.ip` 就是 `1.2.3.4`）。

**修法**：web / admin / personal 三个 app 各加一份相同的 `src/pages/api/agents/status.ts`（页面路由先于 rewrites 生效），自己转发状态接口：丢掉浏览器带的 `X-Forwarded-For`，换成 TCP 对端真实地址再转给 API。API 仍只信回环对端（`API_TRUST_PROXY=loopback`）。别的接口不受影响（仍走 rewrites）。

**冒烟步骤**（API 里临时加过一个 onRequest 日志打印 `request.ip` / socket / xff，验证完已移除，没提交）：
```bash
Q='/api/agents/status?ids=<店铺agent_id>'
curl -s -H 'X-Forwarded-For: 1.2.3.4' "localhost:3001$Q"                                   # 回环客户端 + 伪造头
curl -s --interface 172.30.0.2 -H 'X-Forwarded-For: 6.6.6.6, 7.7.7.7' "http://172.30.0.2:3001$Q"  # 非回环客户端 + 伪造链
```
3000 / 3001 / 3002 各打一遍，**实测结果**（真起了 API 和三个 Next dev）：

| 请求 | 修之前 API 的 request.ip | 修之后 API 的 request.ip |
|---|---|---|
| 回环客户端 + 伪造 `1.2.3.4` | `1.2.3.4`（被伪造） | `::1`（真实对端，伪造被丢） |
| 172.30.0.2 客户端 + 伪造 `6.6.6.6` | `6.6.6.6`（被伪造） | `::ffff:172.30.0.2`（真实对端） |
| 不带头 | `127.0.0.1`（所有人共用） | 真实对端 |

注意：用 `localhost` 访问时本机解析成 `::1`；IPv4 客户端在 Node 里表现为 `::ffff:a.b.c.d`，同一客户端始终是同一个桶键。没有用真实的公网浏览器、也没有 CDN 环境验证；只验证到「本机 Next → API」这一跳，以及 Next 把对端地址传给 API。

## 前面有 CDN / 负载均衡时怎么配

假设链路：浏览器 → CDN/LB → Next → API。
1. CDN/LB 要把真实客户端 IP 追加到 `X-Forwarded-For`（大多数默认就是）。
2. Next 那边设 `FORWARD_CLIENT_IP_CHAIN=1`：转发时保留上游链，并在右边追加「Next 看到的对端地址」（即 CDN/LB 地址）。
3. API 设 `API_TRUST_PROXY=loopback,<CDN/LB 的地址或网段>`（逗号分隔，proxy-addr 格式，如 `loopback,10.0.0.0/8`）。API 从右往左跳过受信地址，取第一个不受信的，就是真实客户端 IP；链左边伪造的部分无效。
4. 只有一层 Next、前面没有 CDN：什么都不用配（默认即可）。
5. `API_TRUST_PROXY` 填 `true` / `1`，或任何合起来覆盖全部 IPv4 / 全部地址的写法（`0.0.0.0/0`、`::/0`、`::ffff:0.0.0.0/96`、拆开写的 `0.0.0.0/1,128.0.0.0/1` 等），都会被拒绝启动并提示（这等于信任任何人，限速会被绕过）；`off` / `false` / 空 = 完全不信代理。

> ⚠️ 警告：如果 Next 前面还有 nginx 等反向代理，而没有设 `FORWARD_CLIENT_IP_CHAIN=1`（也没把代理的 `X-Forwarded-For` 链传下来），Next 看到的对端永远是该代理的地址，**所有用户会共用这一个地址、落进同一个限速桶**，一个人刷满就会让所有人 429。有反向代理就按上面 1–3 步配好。
