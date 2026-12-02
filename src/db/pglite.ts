import { PGlite } from "@electric-sql/pglite";
import type { Database, QueryResultRow } from "./database.js";

/**
 * PostgreSQL compiled to WebAssembly, for tests and for running the assistant
 * on a machine without a database server. It is the same SQL engine as the
 * production database, so the queries themselves are identical.
 */
export async function openPgliteDatabase(dataDir?: string): Promise<Database> {
  const pglite = dataDir ? new PGlite(dataDir) : new PGlite();

  return {
    async query<R = QueryResultRow>(
      sql: string,
      params: readonly unknown[] = [],
    ): Promise<{ rows: R[] }> {
      const result = await pglite.query(sql, params as unknown[]);
      return { rows: result.rows as unknown as R[] };
    },
    async exec(sql: string): Promise<void> {
      await pglite.exec(sql);
    },
    async close(): Promise<void> {
      await pglite.close();
    },
  };
}
