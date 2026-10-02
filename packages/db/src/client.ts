import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';

import * as schema from './schema';

/**
 * 建立一个 drizzle 实例。
 *
 * @param url PostgreSQL 连接串，例如 postgres://user:pass@localhost:5432/db
 * @returns drizzle 实例（`db.$client` 是底层的 postgres.js 连接，可用 `await db.$client.end()` 关闭）
 */
export function createDb(url: string) {
  const client = postgres(url, { max: 1 });
  return drizzle(client, { schema });
}

export type Db = ReturnType<typeof createDb>;
