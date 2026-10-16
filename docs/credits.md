# 借鉴出处（Credits）

本项目只**参考设计和思路**，全部用本项目自己的技术栈（Next.js + Fastify + Drizzle + Tailwind）重写，**未引入下列项目的依赖或框架**。

| 用在哪里 | 参考项目 | 许可证与版权 |
|---|---|---|
| Phase 10（C24a/C24b）顾客菜单外观（头图、左图右文卡片、详情弹窗、搜索与分类）、后台「上移 / 下移」排序、浏览器 canvas 压缩图片与主色占位的思路 | [kaje94/menufic](https://github.com/kaje94/menufic) | MIT，Copyright (c) 2023 Kajendran Alagaratnam |
| Phase 10（C24a/C24c/C24d/C24e）点单流程（购物车 + 备注）、订单状态页、后台订单列表（筛选 / 搜索 / 分页）、营业看板指标 | [rezadrian01/Kasirku](https://github.com/rezadrian01/Kasirku) | MIT，Copyright (c) 2025 Ahmad Reza Adrian |
| C23e 攻击测试的漏洞**分类**（只参考类型，未使用其代码） | Damn Vulnerable RESTaurant API | GPL-3.0 |
| Phase 12 动态头像：状态参数（轮廓起伏 / 渐变旋转 / 光晕 / 呼吸的取值思路）；用本项目 CSS 重写，未引入其依赖或代码 | [elevenlabs/ui](https://github.com/elevenlabs/ui) 的 Orb、[orb-ui](https://github.com/alexanderqchen/orb-ui) | 均为 MIT：Copyright (c) 2025 Eleven Labs Inc.；Copyright (c) 2026 Alexander Chen（已核对两个仓库的 LICENSE） |

> 一句话：顾客菜单外观、排序、图片压缩思路参考 kaje94/menufic（MIT，Copyright (c) 2023 Kajendran Alagaratnam）；点单流程、订单列表、看板指标参考 rezadrian01/Kasirku（MIT，Copyright (c) 2025 Ahmad Reza Adrian）；均为参考设计后用本项目技术栈重写，未引入其依赖。
>
> 本仓库没有逐字复制上述项目的函数；如果以后复制了某个小函数，要在那段代码上方注释写出处和 MIT 版权行。
