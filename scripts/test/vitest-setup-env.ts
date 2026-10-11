/**
 * vitest setupFiles：在每个测试文件 import 之前把 DATABASE_URL 换成测试库。
 * 测试文件里的 dotenv config() 不会覆盖已有变量，所以开发库永远碰不到。
 */
import { assertIsTestDatabase, resolveTestDatabaseUrl } from "./test-db-url";

const { testUrl, devUrl } = resolveTestDatabaseUrl();
assertIsTestDatabase(testUrl, devUrl);
process.env.AGENTCODE_DEV_DATABASE_URL = devUrl ?? "";
process.env.DATABASE_URL = testUrl;
