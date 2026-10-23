-- C36a：薄店家手机入口（平台 + 搜什么；url 可选且必须过白名单）
ALTER TABLE "generic_merchants" ADD COLUMN "mobile_entries" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
-- 只有旧 external_url、且是 https 时，迁成一条手机入口。javascript:/data: 不迁。
UPDATE "generic_merchants"
SET "mobile_entries" = jsonb_build_array(
  jsonb_build_object(
    'platform',
    CASE
      WHEN "external_url" ILIKE '%meituan.com%' THEN 'meituan'
      WHEN "external_url" ILIKE '%douyin.com%' OR "external_url" ILIKE '%iesdouyin.com%' THEN 'douyin'
      WHEN "external_url" ILIKE '%taobao.com%' OR "external_url" ILIKE '%tmall.com%' OR "external_url" ILIKE '%tb.cn%' THEN 'taobao'
      ELSE 'wechat_mp'
    END,
    'label', '店铺外链',
    'search_hint', "name",
    'url', "external_url"
  )
)
WHERE "external_url" IS NOT NULL
  AND btrim("external_url") <> ''
  AND "external_url" ~* '^https://'
  AND "mobile_entries" = '[]'::jsonb;
