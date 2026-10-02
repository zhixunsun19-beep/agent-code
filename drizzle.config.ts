import { config } from 'dotenv';
import { defineConfig } from 'drizzle-kit';

// 从仓库根目录的 .env 读取 DATABASE_URL
config();

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error('缺少 DATABASE_URL：请先在仓库根目录执行 `cp .env.example .env`');
}

export default defineConfig({
  schema: './packages/db/src/schema.ts',
  out: './database/migrations',
  dialect: 'postgresql',
  dbCredentials: {
    url: databaseUrl,
  },
  strict: true,
  verbose: true,
});
