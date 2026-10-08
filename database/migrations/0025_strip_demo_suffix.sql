-- C21h: 去掉已有菜名末尾的「（演示）」/「(演示)」；演示提示仍只在页面顶部写一次
UPDATE "menu_items"
SET "name" = regexp_replace(regexp_replace("name", '（演示）$', ''), '\(演示\)$', '')
WHERE "name" LIKE '%（演示）' OR "name" LIKE '%(演示)';
