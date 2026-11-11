import { isAllowedExternalUrl } from "../lib/external-url";
import {
  isTrustedLogoUrl,
  monogramInitial,
  SHOP_CARD_ACTION_LABEL,
  shopCardCategory,
  shopCardHref,
  shopCardSearchHints,
  shopCardTone,
  type ShopCardMerchant,
} from "../lib/shop-card";

export function ShopCard({ merchant }: { merchant: ShopCardMerchant }) {
  const href = shopCardHref(merchant, isAllowedExternalUrl);
  const category = shopCardCategory(merchant);
  const tone = shopCardTone(category);
  const floor = merchant.floor_label?.trim() || "";
  const logo = isTrustedLogoUrl(merchant.logo_url, isAllowedExternalUrl) ? merchant.logo_url : null;

  return (
    <article className="flex w-full flex-col gap-3 self-start rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm">
      <div className="flex items-start gap-4">
        {logo ? (
          // 仅可信 https，失败时由浏览器空白，不回退成人形图
          <img
            src={logo}
            alt=""
            className="h-16 w-16 shrink-0 rounded-2xl object-contain bg-zinc-50"
          />
        ) : (
          <div
            className={`flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl text-2xl font-semibold ${tone}`}
            aria-hidden
          >
            {monogramInitial(merchant.name)}
          </div>
        )}
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-semibold leading-snug text-zinc-900">{merchant.name}</h2>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-zinc-500">
            {floor ? <span>{floor}</span> : null}
            <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-700">{category}</span>
          </div>
        </div>
      </div>
      {href ? (
        <a
          className="inline-flex min-h-11 items-center justify-center rounded-xl bg-zinc-900 px-4 text-sm text-white"
          href={href}
          target="_blank"
          rel="noreferrer"
        >
          {SHOP_CARD_ACTION_LABEL}
        </a>
      ) : (
        <p className="text-sm text-zinc-500">{shopCardSearchHints(merchant).join("；")}</p>
      )}
    </article>
  );
}
