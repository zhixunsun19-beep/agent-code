import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "..");

describe("C27d personal 主路径", () => {
  it("首页只挂 MallConnectClient，不再链到约会/钱包", () => {
    const home = readFileSync(path.join(root, "src/app/page.tsx"), "utf8");
    expect(home).toContain("MallConnectClient");
    expect(home).toContain("h-dvh");
    expect(home).not.toContain("PersonalChatClient");
    const layout = readFileSync(path.join(root, "src/app/layout.tsx"), "utf8");
    expect(layout).toMatch(/bg-\[#f3faf8\]|bg-zinc-50|bg-teal-50/);

    const connect = readFileSync(path.join(root, "src/components/MallConnectClient.tsx"), "utf8");
    expect(connect).toContain("/api/personal/mall-ask");
    expect(connect).toContain("AgentAvatar");
    expect(connect).toContain("external_url");
    expect(connect).toContain("isAllowlistedShopUrl");
    expect(connect).toContain("parseMallAskResponse");
    expect(connect).toContain("shopAskedHint");
    expect(connect).toContain("shopHint");
    expect(connect).toContain("UNVERIFIED_PURCHASE_HINT");
    expect(connect).toContain("MINIAPP_BUTTON_LABEL");
    expect(connect).toContain("OFFICIAL_CHANNEL_HINT");
    expect(connect).toContain("shopQa");
    expect(connect).not.toMatch(/下单|加购|预约/);
    expect(connect).toContain("compareBlocks");
    expect(connect).toContain("clickableCompareBlockUrl");
    expect(connect).toContain("sm:grid-cols-2");
    expect(connect).toContain("differenceSummary");
    expect(connect).not.toMatch(/https?:\/\/weixin|https?:\/\/taobao|https?:\/\/meituan/);
    expect(connect).not.toContain("/date");
    expect(connect).not.toContain("/wallet");
    expect(connect).not.toContain("旧演示：约会");
  });

  it("顶栏主标题去掉 Card 名尾部「 Agent」", () => {
    const connect = readFileSync(path.join(root, "src/components/MallConnectClient.tsx"), "utf8");
    expect(connect).toContain("displayMallName");
    expect(connect).toMatch(/replace\(\/\\s\*Agent\$/);
    expect(connect).toContain("displayMallName(mallCard.name)");
    expect(connect).not.toMatch(/const title = mallCard\?\.name/);
    expect(connect).not.toContain("华新商场");
    expect(connect).not.toContain("c2000000-0000-4000-8000-000000000099");
  });

  it("不渲染商场信息卡 / skills 胶囊 / 提问入口（顶栏已够）", () => {
    const connect = readFileSync(path.join(root, "src/components/MallConnectClient.tsx"), "utf8");
    expect(connect).not.toContain("接上的是这家商场");
    expect(connect).not.toContain("它会什么");
    expect(connect).not.toContain("提问入口");
    expect(connect).not.toContain("showAskUrl");
    expect(connect).not.toContain("search_merchants");
    expect(connect).not.toContain("message_send_url");
    // 仍发现 Card 给顶栏用名+说明，但不展示 skills
    expect(connect).toContain("/.well-known/agent-card.json");
  });

  it("C28a / C29c：带会话标识、有「新开对话」按钮并清空本地历史", () => {
    const connect = readFileSync(path.join(root, "src/components/MallConnectClient.tsx"), "utf8");
    expect(connect).toContain("session_id");
    expect(connect).toContain("新开对话");
    expect(connect).toContain("startNewConversation");
    expect(connect).toContain("sessionStorage.removeItem(HISTORY_KEY)");
    expect(connect).toContain("setHistory([])");
    expect(connect).toContain("sticky top-0");
    expect(connect).toContain("PlusIcon");
    expect(connect).toContain("safe-area-inset-bottom");
    expect(connect).not.toContain("lucide");
  });

  it("C29b：加载时发现 Card，失败明确提示，不静默退回内部捷径", () => {
    const connect = readFileSync(path.join(root, "src/components/MallConnectClient.tsx"), "utf8");
    expect(connect).toContain("/.well-known/agent-card.json");
    expect(connect).toContain("/api/personal/mall-card");
    expect(connect).toContain("没有改走内部捷径");
    expect(connect).not.toContain("runMallAsk");
    const nextConfig = readFileSync(path.join(root, "next.config.ts"), "utf8");
    expect(nextConfig).toContain("/.well-known/agent-card.json");
  });
});
