import { isAllowedExternalUrl } from "../lib/external-url";
import {
  ASK_THIS_SHOP,
  isTrustedLogoUrl,
  monogramInitial,
  SHOP_CARD_ACTION_LABEL,
  shopCardCategory,
  shopCardHref,
  shopCardSearchHints,
  shopCardTone,
  type ShopCardMerchant,
} from "../lib/shop-card";

export function ShopCard({
  merchant,
  onAsk,
  askDisabled = false,
}: {
  merchant: ShopCardMerchant;
  onAsk?: (name: string) => void;
  askDisabled?: boolean;
}) {
  const href = shopCardHref(merchant, isAllowedExternalUrl);
  const category = shopCardCategory(merchant);
  const tone = shopCardTone(category);
  const floor = merchant.floor_label?.trim() || "";
  const logo = isTrustedLogoUrl(merchant.logo_url, isAllowedExternalUrl) ? merchant.logo_url : null;

  return (
    <article
      className="flex w-full flex-col gap-3 self-start rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm"
      onClick={() => {
        if (!onAsk || askDisabled) return;
        onAsk(merchant.name);
      }}
    >
      <div className="flex items-start gap-4">
        <div className="relative h-16 w-16 shrink-0">
          <div
            className={`flex h-16 w-16 items-center justify-center rounded-2xl text-2xl font-semibold ${tone}`}
            aria-hidden
          >
            {monogramInitial(merchant.name)}
          </div>
          {logo ? (
            <img
              src={logo}
              alt=""
              className="absolute inset-0 h-16 w-16 rounded-2xl object-contain bg-zinc-50"
              onError={(event) => {
                event.currentTarget.style.display = "none";
              }}
            />
          ) : null}
        </div>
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
          onClick={(event) => event.stopPropagation()}
        >
          {SHOP_CARD_ACTION_LABEL}
        </a>
      ) : (
        <p className="text-sm text-zinc-500">{shopCardSearchHints(merchant).join("；")}</p>
      )}
      {onAsk ? (
        <button
          type="button"
          className="inline-flex min-h-11 items-center justify-center rounded-xl border border-zinc-300 bg-white px-4 text-base text-zinc-800 disabled:opacity-50"
          disabled={askDisabled}
          onClick={(event) => {
            event.stopPropagation();
            onAsk(merchant.name);
          }}
        >
          {ASK_THIS_SHOP}
        </button>
      ) : null}
    </article>
  );
}
