/**
 * C49c：店铺官方 Logo 只指向本仓库静态资源，不外链品牌官网图。
 * 来源见 docs/phase36-logo-sources.md；没有可靠官方图的店不出现在这张表里。
 */

const LOCAL_LOGO = /^\/logos\/[a-z0-9][a-z0-9._-]*\.(png|svg|webp|jpe?g)$/i;

/** 种子店名（含分店后缀）到本地路径。未收录的店保持 logo_url 为空。 */
export const SHOP_LOGO_PATHS: Record<string, string> = {
  "Apple 重庆北城天街（Apple Store）": "/logos/apple.png",
  Apple: "/logos/apple.png",
  "MUJI 无印良品（重庆北城天街）": "/logos/muji.png",
  "HARMAY 话梅（重庆龙湖北城天街店）": "/logos/harmay.png",
  "COACH（旗舰店）": "/logos/coach.png",
  "Vivienne Westwood": "/logos/viviennewestwood.png",
  "alexander wang": "/logos/alexanderwang.svg",
  "NIKE STYLE": "/logos/nike.png",
  NIKE: "/logos/nike.png",
  "mont-bell": "/logos/montbell.svg",
  KEEN: "/logos/keen.svg",
  HOUDINI: "/logos/houdini.svg",
  "ECHOLAC 爱可乐": "/logos/echolac.png",
  "喜茶（北城天街 / 灵感茶室）": "/logos/heytea.webp",
  喜茶: "/logos/heytea.webp",
  "星巴克（北城天街跨层概念店）": "/logos/starbucks.svg",
  星巴克: "/logos/starbucks.svg",
  "American Vintage（北城天街购物广场店）": "/logos/americanvintage.svg",
  "影石 Insta360（重庆北城天街店）": "/logos/insta360.png",
  "野兽派（北城天街店）": "/logos/thebeast.png",
  周大福: "/logos/ctf.svg",
  老凤祥: "/logos/laofengxiang.png",
  六福珠宝: "/logos/lukfook.svg",
  华为: "/logos/huawei.png",
  海尔: "/logos/haier.png",
  苏宁易购: "/logos/suning.png",
  ZARA: "/logos/zara.png",
  UR: "/logos/ur.png",
  李宁: "/logos/lining.png",
  必胜客: "/logos/pizzahut.png",
  肯德基: "/logos/kfc.png",
};

export function isLocalLogoPath(url: string | null | undefined): url is string {
  return typeof url === "string" && LOCAL_LOGO.test(url);
}

export function logoUrlForShop(name: string): string | null {
  const path = SHOP_LOGO_PATHS[name];
  return isLocalLogoPath(path) ? path : null;
}
