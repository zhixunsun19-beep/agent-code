import { readFileSync } from "node:fs";
import path from "node:path";

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { AgentAvatar, safeAvatarUrl } from "../src/components/AgentAvatar";

const adminDir = path.resolve(__dirname, "..");
const personalDir = path.resolve(__dirname, "../../personal");
const css = readFileSync(path.join(adminDir, "src/app/globals.css"), "utf8");

function html(props: Parameters<typeof AgentAvatar>[0]) {
  return renderToStaticMarkup(<AgentAvatar {...props} />);
}

function avatarCssBlock(source: string) {
  const start = source.indexOf("===== AgentAvatar（C26b）开始");
  const end = source.indexOf("===== AgentAvatar（C26b）结束");
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end);
}

describe("C26b AgentAvatar", () => {
  it("四种状态都带对 data-state", () => {
    for (const state of ["idle", "thinking", "speaking", "offline"] as const) {
      expect(html({ category: "餐厅", state })).toContain(`data-state="${state}"`);
    }
  });

  it("没有 avatarUrl → 渲染图标；有 → 渲染 <img>", () => {
    const icon = html({ category: "影院", state: "idle" });
    expect(icon).toContain("<svg");
    expect(icon).toContain('data-icon="影院"');
    expect(icon).not.toContain("<img");

    const logo = html({ category: "影院", avatarUrl: "data:image/png;base64,iVBORw0KGgo=", label: "星光影城" });
    expect(logo).toContain("<img");
    expect(logo).toContain('src="data:image/png;base64,iVBORw0KGgo="');
    expect(logo).toContain('alt="星光影城 Logo"');
    expect(logo).not.toContain("<svg");
  });

  it("avatarIcon 优先于品类；非法图标名回退到品类", () => {
    expect(html({ category: "餐厅", avatarIcon: "商场" })).toContain('data-icon="商场"');
    expect(html({ category: "餐厅", avatarIcon: "乱写" })).toContain('data-icon="餐厅"');
    expect(html({ category: "不存在" })).toContain('data-icon="其他"');
  });

  it("不是 data:image/ 开头的 avatarUrl 被忽略，回退到图标", () => {
    for (const bad of ["https://evil.example/a.png", "javascript:alert(1)", "data:text/html;base64,AAAA", "//x/y", ""]) {
      const out = html({ category: "餐厅", avatarUrl: bad });
      expect(out).not.toContain("<img");
      expect(out).toContain("<svg");
      expect(safeAvatarUrl(bad)).toBeNull();
    }
  });

  it("thinking：size<32 没有卫星，≥32 有两颗；其他状态没有", () => {
    const count = (s: string) => (s.match(/agent-avatar__satellite"/g) ?? []).length;
    expect(count(html({ state: "thinking", size: 24 }))).toBe(0);
    expect(count(html({ state: "thinking", size: 31 }))).toBe(0);
    expect(count(html({ state: "thinking", size: 32 }))).toBe(2);
    expect(count(html({ state: "thinking", size: 48 }))).toBe(2);
    expect(count(html({ state: "speaking", size: 48 }))).toBe(0);
    expect(count(html({ state: "idle", size: 48 }))).toBe(0);
  });

  it("30 个实例一起渲染不报错", () => {
    const out = renderToStaticMarkup(
      <div>
        {Array.from({ length: 30 }, (_, i) => (
          <AgentAvatar key={i} category="餐厅" state={(["idle", "thinking", "speaking", "offline"] as const)[i % 4]} size={24 + (i % 25)} />
        ))}
      </div>,
    );
    expect((out.match(/class="agent-avatar"/g) ?? []).length).toBe(30);
  });

  it("CSS：有 prefers-reduced-motion、animation-play-state；offline 不跑动画且灰色", () => {
    const block = avatarCssBlock(css);
    expect(block).toContain("prefers-reduced-motion: reduce");
    expect(block).toContain("animation-play-state: paused");
    expect(block).toMatch(/\[data-state="offline"\][^}]*saturate\(0\)/);
    expect(block).toMatch(/\[data-state="offline"\] \.agent-avatar__halo[\s\S]*?animation: none/);
    expect(block).toContain(":hover");
    for (const state of ["thinking", "speaking", "offline"]) {
      expect(block).toContain(`[data-state="${state}"]`);
    }
  });

  it("Logo 只呼吸缩放，不旋转：旋转只作用在光圈层", () => {
    const block = avatarCssBlock(css);
    expect(block).not.toMatch(/agent-avatar__logo\s*{[^}]*animation/);
    expect(block).not.toMatch(/agent-avatar__body\s*{[^}]*aa-spin/);
  });

  it("admin 与 personal 两份组件 / CSS 完全一致", () => {
    const a = readFileSync(path.join(adminDir, "src/components/AgentAvatar.tsx"), "utf8");
    const b = readFileSync(path.join(personalDir, "src/components/AgentAvatar.tsx"), "utf8");
    expect(b).toBe(a);
    const cssB = readFileSync(path.join(personalDir, "src/app/globals.css"), "utf8");
    expect(avatarCssBlock(cssB)).toBe(avatarCssBlock(css));
  });
});
