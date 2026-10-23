-- C36a：薄店家手机入口（平台 + 搜什么；url 可选且必须过白名单）
ALTER TABLE "generic_merchants" ADD COLUMN "mobile_entries" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
-- 只有旧 external_url 已是白名单 https 时才迁。javascript:、data:、别的域名、带账号或非 443 端口不迁。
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
  AND btrim("external_url") ~* '^https://([a-z0-9-]+\.)*(weixin\.qq\.com|wxaurl\.cn|douyin\.com|iesdouyin\.com|meituan\.com|taobao\.com|tb\.cn|tmall\.com)(:443)?([/?#]|$)'
  AND "mobile_entries" = '[]'::jsonb;
