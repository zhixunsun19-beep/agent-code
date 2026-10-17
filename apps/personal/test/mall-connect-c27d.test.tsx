import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "..");

describe("C27d personal 主路径", () => {
  it("首页挂 MallConnectClient；约会页标旧演示", () => {
    const home = readFileSync(path.join(root, "src/app/page.tsx"), "utf8");
    expect(home).toContain("MallConnectClient");
    expect(home).not.toContain("PersonalChatClient");

    const datePage = readFileSync(path.join(root, "src/app/date/page.tsx"), "utf8");
    expect(datePage).toContain("旧演示");
    expect(datePage).toContain("PersonalChatClient");

    const connect = readFileSync(path.join(root, "src/components/MallConnectClient.tsx"), "utf8");
    expect(connect).toContain("/api/personal/mall-ask");
    expect(connect).toContain("AgentAvatar");
    expect(connect).toContain("external_url");
    expect(connect).toContain("旧演示：约会");
  });

  it("C28a：带会话标识、有「新开对话」按钮", () => {
    const connect = readFileSync(path.join(root, "src/components/MallConnectClient.tsx"), "utf8");
    expect(connect).toContain("session_id");
    expect(connect).toContain("新开对话");
    expect(connect).toContain("startNewConversation");
  });
});
