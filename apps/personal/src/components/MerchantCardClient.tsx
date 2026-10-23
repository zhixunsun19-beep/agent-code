"use client";

import { useEffect, useState } from "react";

import { AgentAvatar } from "./AgentAvatar";
import { useAgentStatuses } from "../lib/useAgentStatuses";
import { isAllowlistedShopUrl } from "../lib/shop-url";

type Card = {
  name?: string;
  description?: string;
  business_type?: string;
  external_url?: string | null;
  shop_description?: string;
  skills?: Array<{ name: string; description: string }>;
  mall?: { name: string; card: string };
};

/** 薄名片「会什么」：内部英文名 → 中文友好名；未映射则只用 description */
const SKILL_FRIENDLY_NAME: Record<string, string> = {
  get_profile: "店铺简介",
  list_links: "外链列表",
  search_merchants: "搜商家",
  get_merchant: "查商家",
  walking_minutes: "步行时间",
  get_mall_info: "商场信息",
  ask: "问答",
};

function skillDisplayLabel(skill: { name: string; description: string }): string {
  const friendly = SKILL_FRIENDLY_NAME[skill.name];
  if (friendly) {
    return skill.description ? `${friendly}：${skill.description}` : friendly;
  }
  // 无映射：只展示描述，绝不把内部英文名甩给用户
  return skill.description.trim() || "店铺能力";
}

export function MerchantCardClient({ agentId }: { agentId: string }) {
  const [card, setCard] = useState<Card | null>(null);
  const [error, setError] = useState<string | null>(null);
  const statuses = useAgentStatuses([agentId]);
  const state = statuses[agentId] ?? "idle";

  useEffect(() => {
    void fetch(`/api/agents/${encodeURIComponent(agentId)}/card`, { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) {
          setError("找不到这家店的名片");
          return;
        }
        setCard((await res.json()) as Card);
      })
      .catch(() => setError("加载失败"));
  }, [agentId]);

  if (error) {
    return (
      <div className="space-y-3">
        <a href="/" className="text-sm text-sky-700">
          ← 回商场对话
        </a>
        <p className="text-rose-600">{error}</p>
      </div>
    );
  }

  if (!card) {
    return <p className="text-sm text-neutral-500">加载名片中…</p>;
  }

  const title = card.name ?? "店铺";
  const desc = card.shop_description || card.description || "";
  const category =
    card.business_type === "cinema"
      ? "影院"
      : card.business_type === "restaurant"
        ? "餐厅"
        : card.business_type === "mall"
          ? "商场"
          : "其他";

  return (
    <div className="space-y-4">
      <a href="/" className="text-sm text-sky-700">
        ← 回商场对话
      </a>
      <div className="flex items-center gap-3 rounded-xl border border-neutral-200 bg-white p-4">
        <AgentAvatar category={category} state={state} size={56} label={title} />
        <div>
          <h1 className="text-lg font-semibold">{title}</h1>
          <p className="text-xs text-neutral-500">
            {card.business_type === "generic" ? "通用薄模板店家" : card.business_type}
          </p>
        </div>
      </div>
      {desc ? <p className="text-sm text-neutral-700 whitespace-pre-wrap">{desc}</p> : null}
      {card.mall ? (
        <p className="text-sm text-neutral-500">所属商场：{card.mall.name}</p>
      ) : null}
      {card.skills && card.skills.length > 0 ? (
        <div>
          <h2 className="text-sm font-medium">
            {card.business_type === "mall" || card.business_type === "generic"
              ? "会什么（只读）"
              : "会什么"}
          </h2>
          <ul className="mt-1 list-inside list-disc text-sm text-neutral-600">
            {card.skills.map((s) => (
              <li key={s.name}>{skillDisplayLabel(s)}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {isAllowlistedShopUrl(card.external_url) ? (
        <a
          href={card.external_url}
          target="_blank"
          rel="noreferrer"
          className="inline-flex rounded-lg bg-sky-600 px-4 py-2 text-sm text-white"
        >
          打开手机入口
        </a>
      ) : (
        <p className="text-sm text-neutral-500">这家店还没有可跳转的手机入口。没有核实过的链接不会编出来。</p>
      )}
      <p className="text-xs text-neutral-400">
        本页是薄名片，不是自建点餐页。真实交易请走外链。
      </p>
    </div>
  );
}
