# Phase 33：品类发现扩覆盖

## 改动

- C47a：为北城种子中 7 家实际运动鞋 / 球鞋候选补齐明确标签；未点名发现会合并种子中全部已发布匹配店，保留店名与已有楼层，并剥离 `external_url` / `mobile_entries[].url`。
- C47b：咖啡发现复用同一路径；当前已发布种子仅匹配星巴克一家，因此按实际种子返回 1 家且不编链。
- C47c：`eval:mall` 70 → 71，新增运动鞋扩覆盖题，锁定 7 家种子匹配、至少 3 家下限、回复无 http(s) 与商户购买 URL 为空；原冠军漏链攻击题和正向 Champion 题保留。

## C47d 别称小步

现有别称已覆盖耐克、阿迪 / 阿迪达斯 / 三叶草、迪桑特、海德、斐乐、Champion 等明确问法；本卡无额外安全别称，跳过。未加入猛犸象、Jordan 或裸「冠军」新映射。

## 收口

- 测数：本包 837 测（Phase 32 为 832，新增 5）；`apps/api` 646 → 651；`eval:mall` 70/70 → 71/71；`demo:beicheng` 8/8。
- 运动鞋命中：NIKE STYLE、adidas Originals、DESCENTE（迪桑特）明日世界概念店、KEEN、HEAD（头号玩家俱乐部）、FILA F-BOX、Champion（重庆北城天街店），共 7 家。
- 咖啡结论：按当前已发布种子仅星巴克一家；未编造第二家。
- 边界：猛犸象→mont-bell、#30 floors preview、#38 裸「冠军」再收、#39 CI Node20、Phase11 / C22f / C21h 均未动；未新增支付、预约、下单接口；未猜楼层、未编 https；mapdoor 未作 verified。
