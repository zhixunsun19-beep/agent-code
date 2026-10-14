"use client";

/**
 * C24a：店铺头图区。有头图就显示大图（约 3:1，手机约 2.5:1）+ 底部渐变遮罩，店名白色大字叠在图上；
 * 没头图用纯色渐变。电话做成 tel: 链接，地址做成高德地图链接。
 * 外观参考 menufic（MIT）的设计思路，用本项目 React + Tailwind 重写。
 */

/** 演示用的假电话：页面上一律标「示例号码」，免得顾客以为是真电话 */
export const DEMO_PHONE_NUMBERS: readonly string[] = ["028-8888-0000"];

export function isDemoPhone(phone: string): boolean {
  return DEMO_PHONE_NUMBERS.includes(phone.trim());
}

export function telHref(phone: string): string {
  return `tel:${phone.replace(/[^0-9+]/g, "")}`;
}

export function mapHref(address: string): string {
  return `https://uri.amap.com/search?keyword=${encodeURIComponent(address)}`;
}

export function StoreHero({
  name,
  address,
  phone,
  coverImage,
  tableLabel,
  isOpen,
}: {
  name: string;
  address: string;
  phone: string | null;
  coverImage: string | null;
  tableLabel: string | null;
  isOpen: boolean;
}) {
  return (
    <header className="bg-white">
      <div
        className="relative aspect-[5/2] max-h-56 w-full overflow-hidden bg-gradient-to-br from-rose-500 via-orange-500 to-amber-400 sm:aspect-[3/1]"
        data-testid="store-hero"
      >
        {coverImage ? (
          // eslint-disable-next-line @next/next/no-img-element -- data URL，不走 next/image
          <img src={coverImage} alt="" className="absolute inset-0 h-full w-full object-cover" />
        ) : null}
        <div className="absolute inset-0 bg-gradient-to-b from-transparent via-black/10 to-black/70" />
        <div className="absolute inset-x-0 bottom-0 px-4 pb-3">
          <h1 className="text-2xl font-bold text-white drop-shadow">{name}</h1>
          <p className="mt-1 text-sm text-white/90">
            {tableLabel ? <span>{tableLabel} 号桌</span> : null}
            {tableLabel ? <span aria-hidden="true"> · </span> : null}
            <span className={isOpen ? "text-emerald-300" : "text-white/60"}>
              {isOpen ? "营业中" : "休息中"}
            </span>
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-neutral-200 px-4 py-2 text-xs text-neutral-600">
        {phone ? (
          <span>
            电话{" "}
            <a href={telHref(phone)} className="text-sky-700 underline">
              {phone}
            </a>
            {isDemoPhone(phone) ? (
              <span className="ml-1 rounded bg-amber-100 px-1 py-0.5 text-amber-800">示例号码</span>
            ) : null}
          </span>
        ) : null}
        {address ? (
          <a
            href={mapHref(address)}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sky-700 underline"
          >
            {address}
          </a>
        ) : null}
      </div>
    </header>
  );
}
