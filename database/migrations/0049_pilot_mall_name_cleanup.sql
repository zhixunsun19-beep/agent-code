-- Phase24 清理：0046 占位名「试点商场（重庆）」/「华新商场」→ 龙湖·北城天街
-- 仅当名称仍是占位时更新，不覆盖运营已改的自定义名。已是北城天街的环境跑完幂等。
UPDATE "malls"
SET
  "name" = '龙湖·北城天街',
  "address" = '重庆市两江新区北城天街 6、8 号',
  "description" = '龙湖·北城天街导览台（观音桥）：可查店、楼层与步行时间，不替商家下单、不编外链。'
WHERE "id" = 'a2000000-0000-4000-8000-000000000001'
  AND "name" IN ('试点商场（重庆）', '华新商场');
--> statement-breakpoint
UPDATE "agents"
SET "name" = '龙湖·北城天街'
WHERE "id" = 'c2000000-0000-4000-8000-000000000099'
  AND "kind" = 'venue'
  AND "business_type"::text = 'mall'
  AND "name" IN ('试点商场（重庆）', '华新商场');
