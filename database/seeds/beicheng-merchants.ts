/**
 * C37b / C38a：龙湖·北城天街真实商家（观音桥 / 重庆北城天街，34 家）。
 * 来源：Phase23-试点商场真实商家清单-2026-10-30；楼层补丁：Phase24 北城天街楼层入口补核-2026-10-30。
 * 只做连接，不编外链。
 *
 * 楼层：清单写得到的写入 unit_number；标「未核」的 floor 留空（整数列存不了「未核」），
 * unit_number 保留「未核 · 来源：Phase23 清单」及区位说明。
 * 入口：C38a 仍只有建议搜索词；核实 https 在 C38b 再写。
 * C41b：Phase27 补核只写入 3 家楼层（adidas / KEEN / 点都德）。adidas 的 mapdoor 店址页**不是**品牌官网/小程序，
 * 不写入 verifiedUrl / mobile_entries.verified；顾客「怎么买」只出搜索引导。
 */
import type { MobileEntry } from '@agent-code/db';

export const FLOOR_UNVERIFIED_SOURCE = '未核 · 来源：Phase23 清单';

export type BeichengShopSeed = {
  n: number;
  name: string;
  category: '服装' | '首饰' | '茶饮' | '美妆' | '数码' | '其他';
  /** 能从清单解析出的整数层；未核 / 跨层无法唯一对应时为 null */
  floor: number | null;
  /** 清单楼层原文（含「未核」来源） */
  unitNumber: string;
  floorUnverified: boolean;
  tags: string[];
  description: string;
  wechat?: string;
  meituan?: string;
  taobao?: string;
  /** C38b：仅补核表里本轮打开过的 https；没有就不写 */
  verifiedUrl?: string;
};

const HOURS = '10:00-22:00';

function entry(platform: MobileEntry['platform'], label: string, search_hint: string): MobileEntry {
  return { platform, label, search_hint };
}

/** 未核楼层：种子旁注等价 floor_note，禁止猜 B馆逐铺。 */
export function unverifiedFloorNote(detail: string): string {
  const extra = detail.trim();
  return extra ? `${FLOOR_UNVERIFIED_SOURCE} · ${extra}` : FLOOR_UNVERIFIED_SOURCE;
}

export const BEICHENG_ADDRESS = '重庆市两江新区北城天街 6、8 号';
export const BEICHENG_OPENING_HOURS = { 'mon-sun': HOURS };

/** 清单 34 家。n=1…34 对应稳定 uuid。第 34 家 POP MART 标 B1 改造风险，仍入库并注明未核。 */
export const BEICHENG_SHOPS: BeichengShopSeed[] = [
  {
    n: 1,
    name: 'Apple 重庆北城天街（Apple Store）',
    category: '数码',
    floor: 1,
    unitNumber: 'L1（一层）',
    floorUnverified: false,
    tags: ['数码', '苹果'],
    description: 'Apple Store，北城天街一层。想买请用手机搜官方入口，这里不代买。',
    wechat: 'Apple Store',
    meituan: 'Apple 北城天街',
    verifiedUrl: 'https://www.apple.com.cn/retail/paradisewalkchongqing',
  },
  {
    n: 2,
    name: 'MUJI 无印良品（重庆北城天街）',
    category: '其他',
    floor: null,
    unitNumber: 'B2馆-1F-023、2F-016、3F-016（跨层未核单一楼层 · 来源：Phase23 清单）',
    floorUnverified: true,
    tags: ['生活方式', 'B馆'],
    description: '无印良品（生活方式）。跨层旗舰，楼层未核到单一层。想买请用手机搜官方入口。',
    wechat: 'MUJI',
    meituan: 'MUJI 北城天街',
    taobao: 'MUJI 无印良品旗舰',
    verifiedUrl: 'https://www.muji.com.cn/cn/store/shoplist/500241',
  },
  {
    n: 3,
    name: '优衣库（重庆北城天街店）',
    category: '服装',
    floor: 3,
    unitNumber: 'A馆 3F',
    floorUnverified: false,
    tags: ['服装', 'A馆'],
    description: '优衣库，A馆 3F。想买请用手机搜官方入口，这里不代买。',
    wechat: '掌上优衣库',
    meituan: '优衣库 北城天街',
    taobao: '优衣库官方旗舰店',
    verifiedUrl: 'https://www.amap.com/place/B0FFFQZHFU',
  },
  {
    n: 4,
    name: 'Aesop 伊索（重庆北城天街店）',
    category: '美妆',
    floor: -1,
    unitNumber: 'X馆 LG-003',
    floorUnverified: false,
    tags: ['美妆', 'X馆'],
    description: 'Aesop 伊索，X馆 LG-003。想买请用手机搜官方入口，这里不代买。',
    wechat: 'Aesop',
    meituan: 'Aesop 伊索 北城天街',
  },
  {
    n: 5,
    name: 'HARMAY 话梅（重庆龙湖北城天街店）',
    category: '美妆',
    floor: 1,
    unitNumber: 'X馆 L1-023E & L2-023A',
    floorUnverified: false,
    tags: ['美妆', 'X馆'],
    description: 'HARMAY 话梅，X馆 L1/L2。想买请用手机搜官方入口，这里不代买。',
    wechat: 'HARMAY',
    meituan: '话梅 北城天街',
    verifiedUrl: 'https://www.harmay.com/zh/stores',
  },
  {
    n: 6,
    name: 'COACH（旗舰店）',
    category: '服装',
    floor: null,
    unitNumber: unverifiedFloorNote('外立面/沿街品牌矩阵'),
    floorUnverified: true,
    tags: ['服装', '沿街'],
    description: 'COACH 旗舰店。楼层未核。想买请用手机搜官方入口，这里不代买。',
    wechat: 'COACH',
    meituan: 'COACH 北城天街',
    taobao: 'COACH 官方',
  },
  {
    n: 7,
    name: 'Vivienne Westwood',
    category: '服装',
    floor: null,
    unitNumber: unverifiedFloorNote('外立面/沿街'),
    floorUnverified: true,
    tags: ['服装', '沿街'],
    description: 'Vivienne Westwood。楼层未核。想买请用手机搜官方入口。',
    wechat: 'Vivienne Westwood',
    meituan: 'Vivienne Westwood 北城天街',
  },
  {
    n: 8,
    name: 'alexander wang',
    category: '服装',
    floor: -1,
    unitNumber: 'X馆 LG-016、LG-017',
    floorUnverified: false,
    tags: ['服装', 'X馆'],
    description: 'alexander wang，X馆 LG-016/017。想买请用手机搜官方入口。',
    wechat: 'alexander wang',
    meituan: 'alexander wang 北城天街',
    verifiedUrl: 'https://www.alexanderwang.com/sg-zh/stores/chongqingparadisewalk',
  },
  {
    n: 9,
    name: 'NIKE STYLE',
    category: '服装',
    floor: null,
    unitNumber: unverifiedFloorNote('B馆焕新引入；不猜层号'),
    floorUnverified: true,
    tags: ['服装', '运动鞋', '球鞋', 'B馆'],
    description: 'NIKE STYLE。楼层未核（B馆）。想买请用手机搜官方入口。',
    wechat: 'Nike',
    meituan: 'NIKE STYLE 北城天街',
    taobao: 'Nike 官方',
  },
  {
    n: 10,
    name: 'adidas Originals',
    category: '服装',
    floor: -1,
    unitNumber: '新馆 LG层11号',
    floorUnverified: false,
    tags: ['服装', '运动鞋', '球鞋', '新馆'],
    // mapdoor 店址页仅作楼层交叉参考，不入库、不作 verified 购买入口
    description: 'adidas Originals，新馆 LG层11号。想买请用手机搜官方入口。第三方店址页不作购买跳转。',
    wechat: 'adidas',
    meituan: 'adidas Originals 北城天街',
    taobao: 'adidas 官方',
  },
  {
    n: 11,
    name: 'DESCENTE（迪桑特）明日世界概念店',
    category: '服装',
    floor: null,
    unitNumber: unverifiedFloorNote('B馆'),
    floorUnverified: true,
    tags: ['服装', '运动鞋', '球鞋', 'B馆'],
    description: 'DESCENTE 迪桑特明日世界概念店。楼层未核（B馆）。想买请用手机搜官方入口。',
    wechat: 'DESCENTE',
    meituan: 'DESCENTE 北城天街',
  },
  {
    n: 12,
    name: 'mont-bell',
    category: '服装',
    floor: null,
    unitNumber: unverifiedFloorNote('B馆'),
    floorUnverified: true,
    tags: ['服装', 'B馆'],
    description: 'mont-bell。楼层未核（B馆）。想买请用手机搜官方入口。',
    wechat: 'mont-bell',
    meituan: 'mont-bell 北城天街',
  },
  {
    n: 13,
    name: 'KEEN',
    category: '服装',
    floor: -1,
    unitNumber: 'B2馆-LG016',
    floorUnverified: false,
    tags: ['服装', '运动鞋', '球鞋', 'B2馆'],
    description: 'KEEN，B2馆-LG016。想买请用手机搜官方入口。无店级公开 https。',
    wechat: 'KEEN',
    meituan: 'KEEN 北城天街',
  },
  {
    n: 14,
    name: 'HOUDINI',
    category: '服装',
    floor: null,
    unitNumber: unverifiedFloorNote('B馆'),
    floorUnverified: true,
    tags: ['服装', 'B馆'],
    description: 'HOUDINI。楼层未核（B馆）。想买请用手机搜官方入口。',
    wechat: 'HOUDINI',
    meituan: 'HOUDINI 北城天街',
  },
  {
    n: 15,
    name: 'Discovery',
    category: '服装',
    floor: null,
    unitNumber: unverifiedFloorNote('B馆'),
    floorUnverified: true,
    tags: ['服装', 'B馆'],
    description: 'Discovery。楼层未核（B馆）。想买请用手机搜官方入口。',
    wechat: 'Discovery Expedition',
    meituan: 'Discovery 北城天街',
  },
  {
    n: 16,
    name: 'HEAD（头号玩家俱乐部）',
    category: '其他',
    floor: null,
    unitNumber: unverifiedFloorNote('B馆'),
    floorUnverified: true,
    tags: ['运动', '运动鞋', '球鞋', 'B馆'],
    description: 'HEAD 头号玩家俱乐部（运动装备/体验）。楼层未核（B馆）。想买请用手机搜官方入口。',
    wechat: 'HEAD',
    meituan: 'HEAD 北城天街',
  },
  {
    n: 17,
    name: 'FILA F-BOX',
    category: '服装',
    floor: null,
    unitNumber: unverifiedFloorNote('B馆；第三方层号冲突不采'),
    floorUnverified: true,
    tags: ['服装', '运动鞋', '球鞋', 'B馆'],
    description: 'FILA F-BOX。楼层未核（B馆）。想买请用手机搜官方入口。',
    wechat: 'FILA',
    meituan: 'FILA 北城天街',
    taobao: 'FILA 官方',
  },
  {
    n: 18,
    name: 'Champion（重庆北城天街店）',
    category: '服装',
    floor: 1,
    unitNumber: 'L1+L2（馆别未核 · 来源：Phase23 清单）',
    floorUnverified: true,
    tags: ['服装', '运动鞋', '球鞋'],
    description: 'Champion，报道称两层；馆别未核。想买请用手机搜官方入口。',
    wechat: 'Champion',
    meituan: 'Champion 北城天街',
  },
  {
    n: 19,
    name: 'COVEN GARDEN',
    category: '服装',
    floor: null,
    unitNumber: unverifiedFloorNote('B馆时装集群'),
    floorUnverified: true,
    tags: ['服装', 'B馆'],
    description: 'COVEN GARDEN。楼层未核（B馆）。想买请用手机搜官方入口。',
    wechat: 'COVEN GARDEN',
    meituan: 'COVEN GARDEN 北城天街',
  },
  {
    n: 20,
    name: 'ERDOS 鄂尔多斯',
    category: '服装',
    floor: null,
    unitNumber: unverifiedFloorNote('B馆'),
    floorUnverified: true,
    tags: ['服装', 'B馆'],
    description: 'ERDOS 鄂尔多斯。楼层未核（B馆）。想买请用手机搜官方入口。',
    wechat: '鄂尔多斯',
    meituan: '鄂尔多斯 北城天街',
    taobao: '鄂尔多斯官方',
  },
  {
    n: 21,
    name: 'ECHOLAC 爱可乐',
    category: '其他',
    floor: null,
    unitNumber: unverifiedFloorNote('B馆'),
    floorUnverified: true,
    tags: ['箱包', 'B馆'],
    description: 'ECHOLAC 爱可乐（箱包）。楼层未核（B馆）。想买请用手机搜官方入口。',
    wechat: 'ECHOLAC',
    meituan: 'ECHOLAC 北城天街',
  },
  {
    n: 22,
    name: 'UOOYAA',
    category: '服装',
    floor: null,
    unitNumber: unverifiedFloorNote('B馆'),
    floorUnverified: true,
    tags: ['服装', 'B馆'],
    description: 'UOOYAA。楼层未核（B馆）。想买请用手机搜官方入口。',
    wechat: 'UOOYAA',
    meituan: 'UOOYAA 北城天街',
  },
  {
    n: 23,
    name: '喜茶（北城天街 / 灵感茶室）',
    category: '茶饮',
    floor: -1,
    unitNumber: 'A馆 LG（第三方地址库；铺位需二次核 · 来源：Phase23 清单）',
    floorUnverified: true,
    tags: ['茶饮', 'A馆'],
    description: '喜茶灵感茶室。铺位需二次核。想买请用手机搜官方入口，这里不代买。',
    wechat: '喜茶',
    meituan: '喜茶 北城天街',
  },
  {
    n: 24,
    name: '去茶山（城市旗舰店）',
    category: '茶饮',
    floor: null,
    unitNumber: unverifiedFloorNote('榕树广场 / B馆餐饮社交区'),
    floorUnverified: true,
    tags: ['茶饮'],
    description: '去茶山城市旗舰店。楼层未核。想买请用手机搜官方入口，这里不代买。无核实外链。',
    wechat: '去茶山',
    meituan: '去茶山 北城天街',
  },
  {
    n: 25,
    name: '星巴克（北城天街跨层概念店）',
    category: '其他',
    floor: null,
    unitNumber: unverifiedFloorNote('多源楼层冲突（官网X馆-LG / 龙湖榕树广场跨层 / 第三方3楼或A馆-LG），不以单源定层'),
    floorUnverified: true,
    tags: ['咖啡'],
    description: '星巴克跨层概念店（咖啡）。楼层未核，不猜。想买请用手机搜官方入口。',
    wechat: '星巴克',
    meituan: '星巴克 北城天街',
  },
  {
    n: 26,
    name: '一只酸奶牛（北城天街店）',
    category: '茶饮',
    floor: null,
    unitNumber: unverifiedFloorNote(''),
    floorUnverified: true,
    tags: ['茶饮'],
    description: '一只酸奶牛。楼层未核。想买请用手机搜官方入口。',
    wechat: '一只酸奶牛',
    meituan: '一只酸奶牛 北城天街',
  },
  {
    n: 27,
    name: 'American Vintage（北城天街购物广场店）',
    category: '服装',
    floor: -1,
    unitNumber: 'X馆 LG-015',
    floorUnverified: false,
    tags: ['服装', 'X馆'],
    description: 'American Vintage，X馆 LG-015。想买请用手机搜官方入口。',
    wechat: 'American Vintage',
    meituan: 'American Vintage 北城天街',
    verifiedUrl: 'https://www.americanvintage-store.com/us/en/store?id=377',
  },
  {
    n: 28,
    name: 'DAZZLE（龙湖重庆北城天街店）',
    category: '服装',
    floor: null,
    unitNumber: unverifiedFloorNote('工商/地图层号冲突不采'),
    floorUnverified: true,
    tags: ['服装'],
    description: 'DAZZLE。楼层未核。想买请用手机搜官方入口。',
    wechat: 'DAZZLE',
    meituan: 'DAZZLE 北城天街',
  },
  {
    n: 29,
    name: 'BONELESS（重庆北城天街店）',
    category: '服装',
    floor: null,
    unitNumber: unverifiedFloorNote(''),
    floorUnverified: true,
    tags: ['服装'],
    description: 'BONELESS。楼层未核。想买请用手机搜官方入口。',
    wechat: 'BONELESS',
    meituan: 'BONELESS 北城天街',
  },
  {
    n: 30,
    name: '影石 Insta360（重庆北城天街店）',
    category: '数码',
    floor: null,
    unitNumber: unverifiedFloorNote(''),
    floorUnverified: true,
    tags: ['数码'],
    description: '影石 Insta360。楼层未核。想买请用手机搜官方入口，不要用他店地址。',
    wechat: '影石',
    meituan: 'Insta360 北城天街',
    taobao: '影石官方旗舰',
  },
  {
    n: 31,
    name: '野兽派（北城天街店）',
    category: '其他',
    floor: null,
    unitNumber: unverifiedFloorNote('早期 B1 层号年代久且改造中，不采'),
    floorUnverified: true,
    tags: ['香氛'],
    description: '野兽派（香氛/花艺零售）。楼层未核。想买请用手机搜官方入口。',
    wechat: '野兽派',
    meituan: '野兽派 北城天街',
    taobao: '野兽派旗舰',
  },
  {
    n: 32,
    name: '点都德（龙湖北城天街店）',
    category: '其他',
    floor: 4,
    unitNumber: 'X馆 4F',
    floorUnverified: false,
    tags: ['餐饮', '粤点', 'X馆'],
    description: '点都德（餐饮·粤点），X馆 4F。想买请用手机搜官方入口，这里不代买。无店级公开 https。',
    wechat: '点都德',
    meituan: '点都德 北城天街',
  },
  {
    n: 33,
    name: '谭英雄·非遗鱼头火锅（北城天街店）',
    category: '其他',
    floor: null,
    unitNumber: unverifiedFloorNote(''),
    floorUnverified: true,
    tags: ['餐饮', '火锅'],
    description: '谭英雄非遗鱼头火锅。楼层未核。想买请用手机搜官方入口，这里不代买。',
    wechat: '谭英雄',
    meituan: '谭英雄 北城天街',
  },
  {
    n: 34,
    name: 'POP MART 泡泡玛特（北城天街购物广场店）',
    category: '其他',
    floor: null,
    unitNumber: unverifiedFloorNote('地图曾标 B1；B1 于 2026-04 报道称改造围挡，在营状态需二次核实'),
    floorUnverified: true,
    tags: ['潮玩'],
    description: '泡泡玛特。楼层未核，B1 改造风险，需运营二次核实。无核实外链。',
    wechat: '泡泡玛特',
    meituan: '泡泡玛特 北城天街',
    taobao: '泡泡玛特旗舰',
  },
];

export function beichengGenericId(n: number): string {
  return `a3700000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
}

export function beichengAgentId(n: number): string {
  return `c3700000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
}

export function beichengMobileEntries(shop: BeichengShopSeed): MobileEntry[] {
  const rows: MobileEntry[] = [];
  if (shop.verifiedUrl) {
    rows.push({
      platform: 'app',
      label: '已核验门店页',
      search_hint: shop.wechat || shop.name,
      url: shop.verifiedUrl,
      verified: true,
    });
  }
  if (shop.wechat) rows.push(entry('wechat_mp', `微信搜：${shop.wechat}`, shop.wechat));
  if (shop.meituan) rows.push(entry('meituan', `美团搜：${shop.meituan}`, shop.meituan));
  if (shop.taobao) rows.push(entry('taobao', `淘宝搜：${shop.taobao}`, shop.taobao));
  return rows;
}

export function beichengFaq(shop: BeichengShopSeed): Array<{ q: string; a: string }> {
  const floorAnswer = shop.floorUnverified
    ? `楼层未核。清单区位：${shop.unitNumber}。请到现场或美团再确认。`
    : `在${shop.unitNumber}。`;
  const hints = [shop.wechat && `微信搜「${shop.wechat}」`, shop.meituan && `美团搜「${shop.meituan}」`]
    .filter(Boolean)
    .join('，或');
  return [
    { q: '在几楼', a: floorAnswer },
    { q: '卖什么', a: shop.description },
    { q: '怎么去买', a: `${hints || '用手机搜店名'}。没有核实过的链接我不会编。` },
    { q: '营业时间', a: `每天 ${HOURS}。` },
  ];
}
