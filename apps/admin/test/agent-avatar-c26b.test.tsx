import { readFileSync } from "node:fs";
import path from "node:path";

import { cleanup, fireEvent, render } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

afterEach(() => cleanup());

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
  it("aria-label 不要硬插第二个 Agent", () => {
    const out = html({ category: "其他", state: "offline", label: "示例服装 Agent" });
    expect(out).toContain('aria-label="示例服装 Agent，离线"');
    expect(out).not.toContain("Agent Agent");
  });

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

  it("审查修复：svg / javascript: / 其他 data 类型回退成图标；png·jpeg·webp 通过", () => {
    for (const bad of [
      "data:image/svg+xml;base64,PHN2Zy8+",
      "data:image/svg+xml;utf8,<svg/>",
      "data:image/gif;base64,R0lGOD",
      "data:image/png,rawnotbase64",
      "javascript:alert(1)",
      "data:text/html;base64,AAAA",
    ]) {
      const out = html({ category: "影院", avatarUrl: bad });
      expect(out, bad).not.toContain("<img");
      expect(out, bad).toContain('data-icon="影院"');
      expect(safeAvatarUrl(bad), bad).toBeNull();
    }
    for (const good of ["png", "jpeg", "webp"]) {
      expect(safeAvatarUrl(`data:image/${good};base64,AAAA`)).not.toBeNull();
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

  it("光晕：thinking / speaking 比 idle 明显更强，offline 为 0；静止（减少动画）时光晕仍保留", () => {
    const block = avatarCssBlock(css);
    const glow = (sel: string) => {
      const m = block.match(new RegExp(`${sel}\\s*{[^}]*--aa-glow:\\s*([0-9.]+)`));
      expect(m, sel).not.toBeNull();
      return Number(m![1]);
    };
    const idle = glow("\\.agent-avatar");
    const thinking = glow('\\.agent-avatar\\[data-state="thinking"\\]');
    const speaking = glow('\\.agent-avatar\\[data-state="speaking"\\]');
    expect(thinking).toBeGreaterThanOrEqual(0.7);
    expect(speaking).toBeGreaterThan(thinking);
    expect(speaking).toBeLessThanOrEqual(1);
    expect(thinking).toBeGreaterThan(idle * 2);
    expect(glow('\\.agent-avatar\\[data-state="offline"\\]')).toBe(0);
    // 减少动画只关动画 / 过渡，没有去掉 box-shadow
    const reduced = block.slice(block.indexOf("prefers-reduced-motion"));
    expect(reduced).not.toContain("box-shadow");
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

describe("头合法、正文乱码的 Logo（页面）", () => {
  it("渲染不崩；浏览器解码失败（onError）后回退成图标", () => {
    const garbage = "data:image/png;base64," + Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("乱码正文")]).toString("base64");
    const { container } = render(<AgentAvatar category="餐厅" avatarUrl={garbage} label="某店" />);
    const img = container.querySelector("img");
    expect(img).not.toBeNull();
    fireEvent.error(img!);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("svg")).not.toBeNull();
  });
});
