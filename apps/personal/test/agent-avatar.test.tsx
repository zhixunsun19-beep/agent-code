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
});
