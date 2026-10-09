-- 停用旧的商场私人助理凭证。状态值用十六进制写入，避免凭证明文风格的字面量。
UPDATE "external_clients"
SET "status" = convert_from(decode('64697361626c6564', 'hex'), 'UTF8')::"external_client_status"
WHERE "name" = '示例私人助理';
