/**
 * C36b：华新商场三层真实商家（重庆演示，36 家）。
 * 只存手机入口（平台 + 搜什么）。没有核实过的官方链接就不填 url。
 */
import type { MobileEntry } from '@agent-code/db';

export type HuaxinShopSeed = {
  code: string;
  n: number;
  name: string;
  category: '服装' | '首饰' | '茶饮' | '美妆' | '数码' | '其他';
  floor: number;
  unitNumber: string;
  tags: string[];
  description: string;
  mobileEntries: MobileEntry[];
  faq: Array<{ q: string; a: string }>;
};

const HOURS = '10:00-22:00';

function entry(
  platform: MobileEntry['platform'],
  label: string,
  search_hint: string,
): MobileEntry {
  return { platform, label, search_hint };
}

function faqFloor(floor: number, what: string, how: string): Array<{ q: string; a: string }> {
  return [
    { q: '在几楼', a: `在华新商场${floor}楼。` },
    { q: '卖什么', a: what },
    { q: '怎么去买', a: how },
    { q: '营业时间', a: `每天 ${HOURS}。` },
  ];
}

export const HUAXIN_SHOPS: HuaxinShopSeed[] = [
  {
    code: 'J1',
    n: 0x11,
    name: '周大福',
    category: '首饰',
    floor: 1,
    unitNumber: 'L1-J1',
    tags: ['珠宝', '黄金'],
    description: '华新商场一楼珠宝店，卖黄金和珠宝。想买请用手机搜官方入口，这里不代买。',
    mobileEntries: [
      entry('wechat_mp', '微信搜：周大福会员中心', '周大福会员中心'),
      entry('wechat_mp', '微信搜：周大福', '周大福'),
      entry('taobao', '淘宝/天猫搜周大福官方店', '周大福官方店'),
    ],
    faq: faqFloor(1, '卖黄金和珠宝首饰。', '打开微信搜「周大福会员中心」或「周大福」，也可以淘宝搜周大福官方店。'),
  },
  {
    code: 'J2',
    n: 0x12,
    name: '老凤祥',
    category: '首饰',
    floor: 1,
    unitNumber: 'L1-J2',
    tags: ['珠宝', '黄金'],
    description: '华新商场一楼珠宝店。线上没有核实过的固定链接，请用微信或美团搜。',
    mobileEntries: [
      entry('wechat_mp', '微信搜：老凤祥', '老凤祥'),
      entry('meituan', '美团搜：老凤祥·重庆', '老凤祥·重庆'),
    ],
    faq: faqFloor(1, '卖黄金珠宝。', '微信搜「老凤祥」，或美团搜「老凤祥·重庆」。没有核实过的链接我不会编。'),
  },
  {
    code: 'J3',
    n: 0x13,
    name: '六福珠宝',
    category: '首饰',
    floor: 1,
    unitNumber: 'L1-J3',
    tags: ['珠宝', '黄金'],
    description: '华新商场一楼珠宝店，卖黄金珠宝。',
    mobileEntries: [
      entry('wechat_mp', '微信搜：六福珠宝', '六福珠宝'),
      entry('taobao', '淘宝搜六福珠宝官方店', '六福珠宝官方店'),
      entry('meituan', '美团搜：六福珠宝·重庆', '六福珠宝·重庆'),
    ],
    faq: faqFloor(1, '卖黄金和珠宝。', '微信搜「六福珠宝」，淘宝搜官方店，或美团搜「六福珠宝·重庆」。'),
  },
  {
    code: 'J4',
    n: 0x14,
    name: '潮宏基',
    category: '首饰',
    floor: 1,
    unitNumber: 'L1-J4',
    tags: ['珠宝', '黄金'],
    description: '华新商场一楼珠宝店。',
    mobileEntries: [
      entry('wechat_mp', '微信搜：潮宏基', '潮宏基'),
      entry('taobao', '淘宝/天猫搜潮宏基旗舰店', '潮宏基旗舰店'),
      entry('meituan', '美团搜：潮宏基·重庆', '潮宏基·重庆'),
    ],
    faq: faqFloor(1, '卖黄金珠宝。', '微信搜「潮宏基」，淘宝或天猫搜旗舰店，或美团搜「潮宏基·重庆」。'),
  },
  {
    code: 'D1',
    n: 0x21,
    name: '华为',
    category: '数码',
    floor: 1,
    unitNumber: 'L1-D1',
    tags: ['手机', '数码'],
    description: '华新商场一楼数码店，卖华为手机和数码产品。',
    mobileEntries: [
      entry('wechat_mp', '微信小程序：华为商城', '华为商城'),
      entry('taobao', '淘宝/天猫搜华为官方旗舰店', '华为官方旗舰店'),
    ],
    faq: faqFloor(1, '卖手机和数码产品。', '微信搜小程序「华为商城」，或淘宝天猫搜华为官方旗舰店。'),
  },
  {
    code: 'D2',
    n: 0x22,
    name: '小米',
    category: '数码',
    floor: 1,
    unitNumber: 'L1-D2',
    tags: ['手机', '数码'],
    description: '华新商场一楼手机数码店，卖小米手机和数码。不是智能家电展区。',
    mobileEntries: [
      entry('wechat_mp', '微信搜：小米商城', '小米商城'),
      entry('app', '小米商城 App', '小米商城'),
      entry('taobao', '淘宝搜小米官方旗舰店', '小米官方旗舰店'),
    ],
    faq: faqFloor(1, '卖手机和数码，不是家电展区。', '微信搜「小米商城」，或打开小米商城 App，也可以淘宝搜小米官方旗舰店。'),
  },
  {
    code: 'D3',
    n: 0x23,
    name: 'Apple',
    category: '数码',
    floor: 1,
    unitNumber: 'L1-D3',
    tags: ['手机', '数码'],
    description: '华新商场一楼数码店。请用 Apple Store App 或天猫官方店，不要找假的微信商城。',
    mobileEntries: [
      entry('app', 'App Store：Apple Store', 'Apple Store'),
      entry('taobao', '天猫搜 Apple 官方旗舰店', 'Apple官方旗舰店'),
    ],
    faq: faqFloor(1, '卖苹果手机和数码。', '打开 App Store 搜「Apple Store」，或天猫搜 Apple 官方旗舰店。没有核实过的微信商城链接。'),
  },
  {
    code: 'D4',
    n: 0x24,
    name: '联想',
    category: '数码',
    floor: 1,
    unitNumber: 'L1-D4',
    tags: ['手机', '数码'],
    description: '华新商场一楼数码店，卖联想电脑和数码。',
    mobileEntries: [
      entry('wechat_mp', '微信搜：联想商城', '联想商城'),
      entry('taobao', '淘宝/天猫搜联想官方旗舰店', '联想官方旗舰店'),
    ],
    faq: faqFloor(1, '卖电脑和数码。', '微信搜「联想商城」，或淘宝天猫搜联想官方旗舰店。'),
  },
  {
    code: 'A1',
    n: 0x31,
    name: '海尔',
    category: '其他',
    floor: 1,
    unitNumber: 'L1-A1',
    tags: ['家电'],
    description: '华新商场一楼家电店，卖海尔家电。',
    mobileEntries: [
      entry('wechat_mp', '微信小程序：海尔官方商城', '海尔官方商城'),
      entry('taobao', '淘宝/天猫搜海尔旗舰店', '海尔旗舰店'),
    ],
    faq: faqFloor(1, '卖家电。', '微信搜小程序「海尔官方商城」，或淘宝天猫搜海尔旗舰店。'),
  },
  {
    code: 'A2',
    n: 0x32,
    name: '苏宁易购',
    category: '其他',
    floor: 1,
    unitNumber: 'L1-A2',
    tags: ['家电'],
    description: '华新商场一楼家电集合店。',
    mobileEntries: [
      entry('wechat_mp', '微信搜：苏宁易购', '苏宁易购'),
      entry('app', '苏宁易购 App', '苏宁易购'),
    ],
    faq: faqFloor(1, '家电集合店，品牌较多。', '微信搜「苏宁易购」，或打开苏宁易购 App。'),
  },
  {
    code: 'A3',
    n: 0x33,
    name: '米家生活',
    category: '其他',
    floor: 1,
    unitNumber: 'L1-A3',
    tags: ['家电'],
    description: '华新商场一楼智能家电展区，卖米家智能家电。和一楼「小米」手机数码店不是同一家。',
    mobileEntries: [
      entry('wechat_mp', '微信搜：小米商城', '小米商城'),
      entry('taobao', '淘宝搜小米官方旗舰店', '小米官方旗舰店'),
    ],
    faq: faqFloor(1, '智能家电展区，不是手机数码店。', '和手机店入口一样：微信搜「小米商城」，或淘宝搜小米官方旗舰店。店名是米家生活。'),
  },
  {
    code: 'C1',
    n: 0x41,
    name: '优衣库',
    category: '服装',
    floor: 2,
    unitNumber: 'L2-C1',
    tags: ['服装', '女装', '男装'],
    description: '华新商场二楼服装店。',
    mobileEntries: [
      entry('wechat_mp', '微信小程序：掌上优衣库', '掌上优衣库'),
      entry('taobao', '天猫搜优衣库官方旗舰店', '优衣库官方旗舰店'),
    ],
    faq: faqFloor(2, '卖服装。', '微信搜小程序「掌上优衣库」，或天猫搜优衣库官方旗舰店。'),
  },
  {
    code: 'C2',
    n: 0x42,
    name: 'ZARA',
    category: '服装',
    floor: 2,
    unitNumber: 'L2-C2',
    tags: ['服装', '女装', '男装'],
    description: '华新商场二楼服装店。',
    mobileEntries: [
      entry('app', 'ZARA App', 'ZARA'),
      entry('wechat_mp', '微信搜：ZARA', 'ZARA'),
    ],
    faq: faqFloor(2, '卖服装。', '打开 ZARA App，或微信搜「ZARA」。'),
  },
  {
    code: 'C3',
    n: 0x43,
    name: 'UR',
    category: '服装',
    floor: 2,
    unitNumber: 'L2-C3',
    tags: ['服装', '女装'],
    description: '华新商场二楼服装店，品牌 URBAN REVIVO。',
    mobileEntries: [
      entry('wechat_mp', '微信搜：URBAN REVIVO', 'URBAN REVIVO'),
      entry('taobao', '天猫搜 UR 官方旗舰店', 'UR官方旗舰店'),
    ],
    faq: faqFloor(2, '卖女装，品牌是 URBAN REVIVO。', '微信搜「URBAN REVIVO」或「UR」，或天猫搜 UR 官方旗舰店。'),
  },
  {
    code: 'C4',
    n: 0x44,
    name: '太平鸟',
    category: '服装',
    floor: 2,
    unitNumber: 'L2-C4',
    tags: ['服装', '女装', '男装'],
    description: '华新商场二楼服装店。',
    mobileEntries: [
      entry('wechat_mp', '微信搜：太平鸟', '太平鸟'),
      entry('taobao', '天猫搜太平鸟官方旗舰店', '太平鸟官方旗舰店'),
    ],
    faq: faqFloor(2, '卖服装。', '微信搜「太平鸟」，或天猫搜太平鸟官方旗舰店。'),
  },
  {
    code: 'C5',
    n: 0x45,
    name: 'H&M',
    category: '服装',
    floor: 2,
    unitNumber: 'L2-C5',
    tags: ['服装', '女装', '男装'],
    description: '华新商场二楼服装店。没有核实过的固定链接，只告诉你怎么搜。',
    mobileEntries: [
      entry('wechat_mp', '微信搜：H&M', 'H&M'),
      entry('app', 'H&M App', 'H&M'),
    ],
    faq: faqFloor(2, '卖服装。', '微信搜「H&M」，或打开 H&M App。没有核实过的链接就不写。'),
  },
  {
    code: 'C6',
    n: 0x46,
    name: '李宁',
    category: '服装',
    floor: 2,
    unitNumber: 'L2-C6',
    tags: ['服装', '运动'],
    description: '华新商场二楼运动服装店。',
    mobileEntries: [
      entry('wechat_mp', '微信搜：李宁', '李宁'),
      entry('taobao', '天猫搜李宁官方旗舰店', '李宁官方旗舰店'),
    ],
    faq: faqFloor(2, '卖运动服装。', '微信搜「李宁」，或天猫搜李宁官方旗舰店。'),
  },
  {
    code: 'C7',
    n: 0x47,
    name: '海澜之家',
    category: '服装',
    floor: 2,
    unitNumber: 'L2-C7',
    tags: ['服装', '男装'],
    description: '华新商场二楼服装店。',
    mobileEntries: [
      entry('wechat_mp', '微信搜：海澜之家', '海澜之家'),
      entry('taobao', '天猫搜海澜之家旗舰店', '海澜之家旗舰店'),
    ],
    faq: faqFloor(2, '卖男装。', '微信搜「海澜之家」，或天猫搜海澜之家旗舰店。'),
  },
  {
    code: 'C8',
    n: 0x48,
    name: '热风',
    category: '服装',
    floor: 2,
    unitNumber: 'L2-C8',
    tags: ['服装', '女装'],
    description: '华新商场二楼服装店。',
    mobileEntries: [
      entry('wechat_mp', '微信搜：热风', '热风'),
      entry('meituan', '美团搜：热风·重庆', '热风·重庆'),
    ],
    faq: faqFloor(2, '卖服装。', '微信搜「热风」，或美团搜「热风·重庆」查门店。'),
  },
  {
    code: 'C9',
    n: 0x49,
    name: 'GU',
    category: '服装',
    floor: 2,
    unitNumber: 'L2-C9',
    tags: ['服装', '女装', '男装'],
    description: '华新商场二楼服装店，和优衣库同一体系。',
    mobileEntries: [
      entry('taobao', '天猫搜 GU 官方旗舰店', 'GU官方旗舰店'),
      entry('wechat_mp', '微信搜：优衣库', '优衣库'),
    ],
    faq: faqFloor(2, '卖服装，和优衣库同一体系。', '天猫搜 GU 官方旗舰店，或微信走优衣库体系入口。'),
  },
  {
    code: 'C10',
    n: 0x4a,
    name: 'NIKE',
    category: '服装',
    floor: 2,
    unitNumber: 'L2-C10',
    tags: ['服装', '运动'],
    description: '华新商场二楼运动服装店。',
    mobileEntries: [
      entry('wechat_mp', '微信搜：Nike', 'Nike'),
      entry('app', 'Nike App', 'Nike'),
      entry('taobao', '天猫搜 Nike 官方', 'Nike官方'),
    ],
    faq: faqFloor(2, '卖运动鞋服。', '微信搜「Nike」，或打开 Nike App，也可以天猫搜 Nike 官方。'),
  },
  {
    code: 'C11',
    n: 0x4b,
    name: 'adidas',
    category: '服装',
    floor: 2,
    unitNumber: 'L2-C11',
    tags: ['服装', '运动'],
    description: '华新商场二楼运动服装店。',
    mobileEntries: [
      entry('wechat_mp', '微信搜：adidas', 'adidas'),
      entry('app', 'adidas App', 'adidas'),
      entry('taobao', '天猫搜 adidas', 'adidas'),
    ],
    faq: faqFloor(2, '卖运动鞋服。', '微信搜「adidas」，或用 App / 天猫搜 adidas。'),
  },
  {
    code: 'C12',
    n: 0x4c,
    name: 'ONLY',
    category: '服装',
    floor: 2,
    unitNumber: 'L2-C12',
    tags: ['服装', '女装'],
    description: '华新商场二楼女装店。',
    mobileEntries: [
      entry('wechat_mp', '微信搜：ONLY', 'ONLY'),
      entry('taobao', '天猫搜 ONLY 旗舰店', 'ONLY旗舰店'),
      entry('meituan', '美团搜：ONLY·重庆', 'ONLY·重庆'),
    ],
    faq: faqFloor(2, '卖女装。', '微信搜「ONLY」，天猫搜旗舰店，或美团搜「ONLY·重庆」。'),
  },
  {
    code: 'C13',
    n: 0x4d,
    name: '波司登',
    category: '服装',
    floor: 2,
    unitNumber: 'L2-C13',
    tags: ['服装', '女装', '男装'],
    description: '华新商场二楼服装店，换季可以问羽绒服。',
    mobileEntries: [
      entry('wechat_mp', '微信搜：波司登', '波司登'),
      entry('taobao', '天猫搜波司登旗舰店', '波司登旗舰店'),
    ],
    faq: faqFloor(2, '卖羽绒服等服装。', '微信搜「波司登」，或天猫搜波司登旗舰店。'),
  },
  {
    code: 'C14',
    n: 0x4e,
    name: '华新本地女装',
    category: '服装',
    floor: 2,
    unitNumber: 'L2-C14',
    tags: ['服装', '女装'],
    description: '华新商场二楼本地女装店，本商场自己的店，还没挂手机入口。',
    mobileEntries: [],
    faq: [
      { q: '在几楼', a: '在华新商场二楼，是本商场本地店。' },
      { q: '卖什么', a: '卖本地女装。' },
      { q: '怎么去买', a: '这家还没挂手机入口，我不能编链接。请到二楼柜台看。' },
      { q: '是本地店吗', a: '是本商场本地店。' },
    ],
  },
  {
    code: 'R1',
    n: 0x61,
    name: '海底捞',
    category: '其他',
    floor: 3,
    unitNumber: 'L3-R1',
    tags: ['火锅'],
    description: '华新商场三楼火锅店。演示城市是重庆。',
    mobileEntries: [
      entry('wechat_mp', '微信小程序：海底捞', '海底捞'),
      entry('meituan', '美团搜：海底捞·重庆', '海底捞·重庆'),
    ],
    faq: faqFloor(3, '卖火锅。', '微信搜小程序「海底捞」，或美团搜「海底捞·重庆」。这里不代订座。'),
  },
  {
    code: 'R2',
    n: 0x62,
    name: '西贝莜面村',
    category: '其他',
    floor: 3,
    unitNumber: 'L3-R2',
    tags: ['中餐'],
    description: '华新商场三楼中餐厅。',
    mobileEntries: [
      entry('wechat_mp', '微信搜：西贝', '西贝'),
      entry('meituan', '美团搜：西贝·重庆', '西贝·重庆'),
    ],
    faq: faqFloor(3, '卖中餐。', '微信搜「西贝」点餐，或美团搜「西贝·重庆」。'),
  },
  {
    code: 'R3',
    n: 0x63,
    name: '必胜客',
    category: '其他',
    floor: 3,
    unitNumber: 'L3-R3',
    tags: ['快餐'],
    description: '华新商场三楼餐厅。',
    mobileEntries: [
      entry('wechat_mp', '微信搜：必胜客', '必胜客'),
      entry('meituan', '美团搜：必胜客·重庆', '必胜客·重庆'),
    ],
    faq: faqFloor(3, '卖披萨等快餐。', '微信搜「必胜客」，或美团搜「必胜客·重庆」。'),
  },
  {
    code: 'R4',
    n: 0x64,
    name: '星巴克',
    category: '茶饮',
    floor: 3,
    unitNumber: 'L3-R4',
    tags: ['茶饮'],
    description: '华新商场三楼茶饮店。',
    mobileEntries: [
      entry('wechat_mp', '微信搜：星巴克', '星巴克'),
      entry('app', '星巴克中国 App', '星巴克'),
      entry('meituan', '美团搜：星巴克·重庆', '星巴克·重庆'),
    ],
    faq: faqFloor(3, '卖咖啡和茶饮。', '微信搜「星巴克」，或打开星巴克中国 App，也可以美团搜「星巴克·重庆」。'),
  },
  {
    code: 'R5',
    n: 0x65,
    name: '喜茶',
    category: '茶饮',
    floor: 3,
    unitNumber: 'L3-R5',
    tags: ['茶饮'],
    description: '华新商场三楼茶饮店。',
    mobileEntries: [
      entry('wechat_mp', '微信小程序：喜茶 GO', '喜茶 GO'),
      entry('meituan', '美团搜：喜茶·重庆', '喜茶·重庆'),
    ],
    faq: faqFloor(3, '卖茶饮。', '微信搜小程序「喜茶 GO」，或美团搜「喜茶·重庆」。这里不代下单。'),
  },
  {
    code: 'R6',
    n: 0x66,
    name: '奈雪的茶',
    category: '茶饮',
    floor: 3,
    unitNumber: 'L3-R6',
    tags: ['茶饮'],
    description: '华新商场三楼茶饮店。',
    mobileEntries: [
      entry('wechat_mp', '微信搜：奈雪的茶', '奈雪的茶'),
      entry('meituan', '美团搜：奈雪的茶·重庆', '奈雪的茶·重庆'),
    ],
    faq: faqFloor(3, '卖茶饮。', '微信搜「奈雪的茶」，或美团搜「奈雪的茶·重庆」。'),
  },
  {
    code: 'R7',
    n: 0x67,
    name: '绿茶餐厅',
    category: '其他',
    floor: 3,
    unitNumber: 'L3-R7',
    tags: ['中餐'],
    description: '华新商场三楼中餐厅。优先用美团搜重庆门店。',
    mobileEntries: [entry('meituan', '美团搜：绿茶·重庆', '绿茶·重庆')],
    faq: faqFloor(3, '卖中餐。', '请美团搜「绿茶·重庆」。'),
  },
  {
    code: 'R8',
    n: 0x68,
    name: '外婆家',
    category: '其他',
    floor: 3,
    unitNumber: 'L3-R8',
    tags: ['中餐'],
    description: '华新商场三楼中餐厅。',
    mobileEntries: [entry('meituan', '美团搜：外婆家·重庆', '外婆家·重庆')],
    faq: faqFloor(3, '卖中餐。', '请美团搜「外婆家·重庆」。'),
  },
  {
    code: 'R9',
    n: 0x69,
    name: '太二酸菜鱼',
    category: '其他',
    floor: 3,
    unitNumber: 'L3-R9',
    tags: ['中餐'],
    description: '华新商场三楼餐厅，卖酸菜鱼。',
    mobileEntries: [entry('meituan', '美团搜：太二·重庆', '太二·重庆')],
    faq: faqFloor(3, '卖酸菜鱼等中餐。', '请美团搜「太二·重庆」。'),
  },
  {
    code: 'R10',
    n: 0x6a,
    name: '肯德基',
    category: '其他',
    floor: 3,
    unitNumber: 'L3-R10',
    tags: ['快餐'],
    description: '华新商场三楼快餐店。',
    mobileEntries: [
      entry('wechat_mp', '微信搜：肯德基', '肯德基'),
      entry('meituan', '美团搜：肯德基·重庆', '肯德基·重庆'),
    ],
    faq: faqFloor(3, '卖快餐。', '微信搜肯德基点餐小程序，或美团搜「肯德基·重庆」。'),
  },
  {
    code: 'R11',
    n: 0x6b,
    name: '华新川菜',
    category: '其他',
    floor: 3,
    unitNumber: 'L3-R11',
    tags: ['中餐'],
    description: '华新商场三楼重庆本地川菜，本商场自己的店，还没挂手机入口。',
    mobileEntries: [],
    faq: [
      { q: '在几楼', a: '在华新商场三楼。' },
      { q: '卖什么', a: '卖重庆本地川菜。' },
      { q: '怎么去订', a: '这家还没挂手机入口，我不能编链接。请到三楼柜台看。' },
      { q: '是本地店吗', a: '是本商场三楼的重庆本地川菜。' },
    ],
  },
];

export function huaxinAgentId(n: number): string {
  return `c3600000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
}

export function huaxinGenericId(n: number): string {
  return `c3610000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
}

export function huaxinShopByCode(code: string): HuaxinShopSeed {
  const shop = HUAXIN_SHOPS.find((item) => item.code === code);
  if (!shop) throw new Error(`missing huaxin shop ${code}`);
  return shop;
}

export const HUAXIN_OPENING_HOURS = { 'mon-sun': HOURS };

export function huaxinAddress(floor: number): string {
  return `华新商场·重庆·${floor}楼`;
}
