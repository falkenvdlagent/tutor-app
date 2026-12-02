import { Pool } from "pg";
import type { Database, QueryResultRow } from "./database.js";

/**
 * Production database: a real PostgreSQL server addressed by DATABASE_URL.
 */
export function openPostgresDatabase(connectionString: string): Database {
  const pool = new Pool({ connectionString, max: 10 });

  return {
    async query<R = QueryResultRow>(
      sql: string,
      params: readonly unknown[] = [],
    ): Promise<{ rows: R[] }> {
      const result = await pool.query(sql, params as unknown[]);
      return { rows: result.rows as unknown as R[] };
    },
    async exec(sql: string): Promise<void> {
      await pool.query(sql);
    },
    async close(): Promise<void> {
      await pool.end();
    },
  };
}
