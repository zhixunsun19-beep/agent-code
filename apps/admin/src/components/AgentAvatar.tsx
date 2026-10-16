"use client";

/**
 * C26b：店铺 Agent 小圆头像（纯 CSS 动画，零依赖）。
 *
 * 注意：apps/admin 和 apps/personal 里各放一份「完全相同」的本文件（shared 包没有 react 依赖，
 * 不为此加依赖）。改一边必须改另一边，有测试会比对。
 *
 * - 有 Logo（只认 data:image/ 开头）→ Logo 套同一个圆形容器，只做呼吸缩放，不旋转、不变形。
 * - 没 Logo → 「品类色 + 自己画的 SVG 图标」。
 * - 状态（data-state）：idle / thinking / speaking / offline，动画参数全在 globals.css。
 */
import { useEffect, useState } from "react";

export type AgentAvatarState = "idle" | "thinking" | "speaking" | "offline";

export type AgentAvatarProps = {
  category?: string | null;
  avatarIcon?: string | null;
  avatarUrl?: string | null;
  state?: AgentAvatarState;
  /** 像素，用在 24–48 */
  size?: number;
  /** 无障碍名称（店名） */
  label?: string;
};

export const AVATAR_CATEGORY_COLORS: Record<string, string> = {
  餐厅: "#f59e6b",
  影院: "#8b7cf6",
  商场: "#4fb3a9",
  其他: "#8f9bb3",
};

const ICON_NAMES = ["餐厅", "影院", "商场", "其他"] as const;
type IconName = (typeof ICON_NAMES)[number];

function toIconName(value: string | null | undefined): IconName | null {
  return (ICON_NAMES as readonly string[]).includes(value ?? "") ? (value as IconName) : null;
}

/** 卫星只在 ≥ 32px 的 thinking 才画（太小看不清，还费性能） */
export const SATELLITE_MIN_SIZE = 32;

/** 前端再挡一道：只认 data:image/(png|jpeg|webp);base64, 开头的 Logo（不收 svg），其他一律忽略、回退到图标 */
const SAFE_LOGO_PREFIX = /^data:image\/(png|jpeg|webp);base64,/;
export function safeAvatarUrl(url: string | null | undefined): string | null {
  return typeof url === "string" && SAFE_LOGO_PREFIX.test(url) ? url : null;
}

function Icon({ name }: { name: IconName }) {
  const common = {
    viewBox: "0 0 24 24",
    width: "58%",
    height: "58%",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 2,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
    focusable: false,
  };
  if (name === "餐厅") {
    // 刀叉
    return (
      <svg {...common} data-icon="餐厅">
        <path d="M7 3v8M4.5 3v5a2.5 2.5 0 0 0 5 0V3M7 11v10" />
        <path d="M17 21V3c-2.2 1.6-3 4.2-3 7v3h3" />
      </svg>
    );
  }
  if (name === "影院") {
    // 胶片 / 屏幕
    return (
      <svg {...common} data-icon="影院">
        <rect x="3" y="5" width="18" height="14" rx="2" />
        <path d="M3 9h18M3 15h18M8 5v14M16 5v14" />
      </svg>
    );
  }
  if (name === "商场") {
    // 购物袋
    return (
      <svg {...common} data-icon="商场">
        <path d="M5 8h14l-1 12H6L5 8Z" />
        <path d="M9 8V6a3 3 0 0 1 6 0v2" />
      </svg>
    );
  }
  // 其他：店铺小屋
  return (
    <svg {...common} data-icon="其他">
      <path d="M4 10l8-6 8 6v10H4V10Z" />
      <path d="M10 20v-6h4v6" />
    </svg>
  );
}

let visibilityListenerInstalled = false;

/** 全页只装一个监听：标签页不可见时给 <html> 打标记，CSS 据此暂停所有头像动画 */
function installVisibilityMarker() {
  if (visibilityListenerInstalled || typeof document === "undefined") {
    return;
  }
  visibilityListenerInstalled = true;
  const apply = () => {
    document.documentElement.dataset.tabHidden = document.visibilityState === "hidden" ? "true" : "false";
  };
  document.addEventListener("visibilitychange", apply);
  apply();
}

export function AgentAvatar({
  category,
  avatarIcon,
  avatarUrl,
  state = "idle",
  size = 32,
  label,
}: AgentAvatarProps) {
  useEffect(() => {
    installVisibilityMarker();
  }, []);

  const color = AVATAR_CATEGORY_COLORS[category ?? ""] ?? AVATAR_CATEGORY_COLORS["其他"];
  const iconName = toIconName(avatarIcon) ?? toIconName(category) ?? "其他";
  // 头合法、正文是乱码的图：浏览器解码失败时（onError）也回退到图标，不显示破图
  const [brokenLogo, setBrokenLogo] = useState<string | null>(null);
  const candidate = safeAvatarUrl(avatarUrl);
  const logo = candidate !== null && candidate !== brokenLogo ? candidate : null;
  const showSatellites = state === "thinking" && size >= SATELLITE_MIN_SIZE;
  const stateLabel =
    state === "thinking" ? "思考中" : state === "speaking" ? "说话中" : state === "offline" ? "离线" : "空闲";

  return (
    <span
      className="agent-avatar"
      role="img"
      aria-label={`${label ? `${label} ` : ""}Agent ${stateLabel}`}
      data-state={state}
      data-has-logo={logo ? "true" : "false"}
      style={{ "--aa-size": `${size}px`, "--aa-color": color } as React.CSSProperties}
    >
      <span className="agent-avatar__halo" />
      <span className="agent-avatar__body">
        {logo ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            className="agent-avatar__logo"
            src={logo}
            alt={label ? `${label} Logo` : "店铺 Logo"}
            onError={() => setBrokenLogo(logo)}
          />
        ) : (
          <Icon name={iconName} />
        )}
      </span>
      {showSatellites ? (
        <>
          <span className="agent-avatar__satellite" data-satellite="1" />
          <span className="agent-avatar__satellite" data-satellite="2" />
        </>
      ) : null}
    </span>
  );
}
