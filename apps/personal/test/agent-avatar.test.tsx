import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { AgentAvatar } from "../src/components/AgentAvatar";

describe("个人 Agent 里的 AgentAvatar（C26b）", () => {
  it("渲染品类图标和状态；非 data:image/ 的 Logo 被忽略", () => {
    const out = renderToStaticMarkup(<AgentAvatar category="餐厅" state="speaking" />);
    expect(out).toContain('data-state="speaking"');
    expect(out).toContain('data-icon="餐厅"');
    const bad = renderToStaticMarkup(<AgentAvatar category="餐厅" avatarUrl="https://x.example/a.png" />);
    expect(bad).not.toContain("<img");
  });

  it("aria-label 不要重复插入 Agent（店名已含 Agent 时）", () => {
    const out = renderToStaticMarkup(
      <AgentAvatar category="其他" state="offline" label="示例服装 Agent" />,
    );
    expect(out).toContain('aria-label="示例服装 Agent，离线"');
    expect(out).not.toContain("Agent Agent");
  });
});
