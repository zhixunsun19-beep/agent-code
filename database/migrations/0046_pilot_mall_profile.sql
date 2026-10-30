-- C37a：启用商场改为重庆试点占位名（清单未到前不用真商场名）
-- Phase24 清理：0049_pilot_mall_name_cleanup.sql 仅把仍为占位的名称改成龙湖·北城天街，不重写本文件历史步骤。
UPDATE "malls"
SET
  "name" = '试点商场（重庆）',
  "address" = '重庆市（试点占位，真实地址以商家清单为准）',
  "description" = '试点商场导览台：可查店、楼层与步行时间，不替商家下单、不编外链。'
WHERE "id" = 'a2000000-0000-4000-8000-000000000001';
--> statement-breakpoint
UPDATE "agents"
SET "name" = '试点商场（重庆）'
WHERE "id" = 'c2000000-0000-4000-8000-000000000099'
  AND "kind" = 'venue'
  AND "business_type"::text = 'mall';
