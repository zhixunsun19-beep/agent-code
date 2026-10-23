# Phase 22 · 华新三层真实商家与加固（C36a–C36f）

只做连接：不支付、不订位、不下单。想买或想订时，引导商家手机入口（微信小程序 / 美团 / 淘宝·天猫 / 抖音）。没有核实过的白名单链接就不编网址。商场名仍是华新商场。挂起项（C21h、C22f、Phase 11 买票）不动。

| 卡 | 内容 |
|---|---|
| C36a | `generic_merchants.mobile_entries`；旧 `external_url` 迁成一条；非白名单 url 400 |
| C36b | 华新商场 36 家重庆演示店（C14、R11 没有手机入口） |
| C36c | 按楼层 / 品类 / 标签发现；eval 楼层题 |
| C36d | 想买 / 想订仍硬拒，引导文案读 `mobile_entries` |
| C36e | 前端外链白名单对齐后端；访客编号不进 localStorage；写入侧丢掉注入句（原 Phase 20「以后再说 #22」） |
| C36f | `pnpm demo:huaxin-floors`、攻击用例、`eval:mall` 入口题 |

## 以后再说

Phase 20 的 #22 已划掉。#21 / #21b / #23 不动。
