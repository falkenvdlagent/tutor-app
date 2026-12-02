import { readEnv } from "../config.js";
import { loadSettings, type Settings } from "../settings.js";
import { migrate } from "../db/migrations.js";
import { openPostgresDatabase } from "../db/postgres.js";
import type { Database } from "../db/database.js";
import type { SafeLogger } from "../conversation/engine.js";

export interface CliContext {
  db: Database;
  settings: Settings;
}

/**
 * Operator commands open the same database the assistant uses. They log only
 * event names and counts, never a phone number or message text.
 */
export async function openCliContext(): Promise<CliContext> {
  const env = readEnv();
  const settings = await loadSettings(env.SETTINGS_PATH);
  if (!env.DATABASE_URL && settings.mode !== "test") {
    throw new Error("DATABASE_URL is required when the assistant is live; the local PGlite store is only for test mode");
  }
  const db = env.DATABASE_URL
    ? openPostgresDatabase(env.DATABASE_URL)
    : await (await import("../db/pglite.js")).openPgliteDatabase(env.PGLITE_DIR ?? "./.data/pglite");
  await migrate(db);
  return { db, settings };
}

export const consoleLogger: SafeLogger = {
  info(fields) {
    process.stdout.write(`${JSON.stringify(fields)}\n`);
  },
  warn(fields) {
    process.stdout.write(`${JSON.stringify({ level: "warn", ...fields })}\n`);
  },
  error(fields) {
    process.stderr.write(`${JSON.stringify({ level: "error", ...fields })}\n`);
  },
};
