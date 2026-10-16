/**
 * 头像状态接口的转发（C26c 审查修复）。
 *
 * 为什么不用 next.config 的 rewrites：实测 Next 的 rewrites 转发**不会**带上真实客户端 IP，
 * 反而把浏览器自带的 X-Forwarded-For 原样转给 API —— 那样限速就能被随便伪造的头绕过。
 * 这里用一个页面路由（文件系统路由先于 rewrites 生效）自己转发：
 *   - 丢掉浏览器带来的 X-Forwarded-For，换成 TCP 连接的真实对端地址（req.socket.remoteAddress）；
 *   - 前面有 CDN / 负载均衡时，设环境变量 FORWARD_CLIENT_IP_CHAIN=1：把上游已带的链保留并在右边追加对端地址，
 *     同时 API 那边把 CDN 的地址段加进 API_TRUST_PROXY（见 docs/demo-phase12.md）。
 * 只转发 ids 一个参数，只允许 GET，只回 JSON 原文。
 *
 * apps/web、apps/admin、apps/personal 各放一份完全相同的文件（有测试比对）。
 */
import type { NextApiRequest, NextApiResponse } from "next";

const API_BASE_URL = process.env.API_BASE_URL ?? "http://localhost:4000";
const TIMEOUT_MS = 8000;
/** 与 API 一致：一次最多 50 个 id；整个 ids 参数（编码后）最多 4KB（一个 uuid 36 字符 + 逗号，50 个约 1.9KB） */
const MAX_IDS = 50;
const MAX_IDS_LENGTH = 4096;

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("cache-control", "no-store");
  if (req.method !== "GET") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }
  const rawIds = Array.isArray(req.query.ids) ? req.query.ids.join(",") : req.query.ids;
  // 先按逗号拆开、去掉空项（"a,,b" → a、b；"," / ["",""] → 空）
  const parts = (rawIds ?? "").split(",").filter((part) => part !== "");
  if (parts.length === 0) {
    res.status(400).json({ error: "invalid_request" });
    return;
  }
  const ids = parts.join(",");
  // 长度按「编码后实际发出去的字节数」算（中文等 1 个字会变成 9 个字符），不是 JS 字符串长度
  let encodedLength: number;
  try {
    encodedLength = encodeURIComponent(ids).length;
  } catch {
    res.status(400).json({ error: "invalid_request" });
    return;
  }
  if (encodedLength > MAX_IDS_LENGTH || parts.length > MAX_IDS) {
    res.status(400).json({ error: "too_many_ids" });
    return;
  }

  const remote = req.socket.remoteAddress ?? "";
  const upstream = req.headers["x-forwarded-for"];
  const upstreamChain = Array.isArray(upstream) ? upstream.join(", ") : upstream;
  const forwarded =
    process.env.FORWARD_CLIENT_IP_CHAIN === "1" && upstreamChain ? `${upstreamChain}, ${remote}` : remote;

  const target = new URL("/api/agents/status", API_BASE_URL);
  target.searchParams.set("ids", ids);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const upstreamRes = await fetch(target, {
      headers: forwarded ? { "x-forwarded-for": forwarded } : {},
      cache: "no-store",
      // 不跟随重定向：上游只会直接回 JSON，任何跳转都不该被悄悄跟过去
      redirect: "manual",
      signal: controller.signal,
    });
    const retryAfter = upstreamRes.headers?.get?.("retry-after");
    if (upstreamRes.status === 429 && retryAfter) {
      res.setHeader("retry-after", retryAfter);
    }
    res
      .status(upstreamRes.status)
      .setHeader("content-type", "application/json; charset=utf-8")
      .send(await upstreamRes.text());
  } catch (error) {
    // 超时（我们自己 abort）→ 504；其他连不上 → 502
    if (controller.signal.aborted || (error as { name?: string })?.name === "AbortError") {
      res.status(504).json({ error: "gateway_timeout" });
    } else {
      res.status(502).json({ error: "bad_gateway" });
    }
  } finally {
    clearTimeout(timer);
  }
}
