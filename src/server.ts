import { readEnv, readWhatsAppCredentials } from "./config.js";
import { loadSettings } from "./settings.js";
import { migrate } from "./db/migrations.js";
import { openPostgresDatabase } from "./db/postgres.js";
import { CloudApiSender } from "./whatsapp/cloud-api.js";
import { buildApp } from "./app.js";

async function main(): Promise<void> {
  const env = readEnv();
  const settings = await loadSettings(env.SETTINGS_PATH);
  const credentials = readWhatsAppCredentials(env);

  if (!credentials) {
    throw new Error(
      "WhatsApp credentials are missing: set WHATSAPP_APP_SECRET, WHATSAPP_VERIFY_TOKEN, " +
        "WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID (see .env.example)",
    );
  }

  if (!env.DATABASE_URL && settings.mode !== "test") {
    throw new Error("DATABASE_URL is required when the assistant is live; the local PGlite store is only for test mode");
  }

  const db = env.DATABASE_URL
    ? openPostgresDatabase(env.DATABASE_URL)
    : await (await import("./db/pglite.js")).openPgliteDatabase(env.PGLITE_DIR ?? "./.data/pglite");
  await migrate(db);

  const sender = new CloudApiSender({
    apiBaseUrl: credentials.apiBaseUrl,
    phoneNumberId: credentials.phoneNumberId,
    accessToken: credentials.accessToken,
  });

  const app = buildApp({
    db,
    settings,
    sender,
    credentials,
    logLevel: env.LOG_LEVEL,
    rateLimitPerMinute: env.RATE_LIMIT_PER_MINUTE,
  });

  const stop = async (): Promise<void> => {
    await app.close();
    await db.close();
  };
  process.on("SIGTERM", () => void stop());
  process.on("SIGINT", () => void stop());

  await app.listen({ port: env.PORT, host: env.HOST });
  app.log.info({ event: "assistant_started", mode: settings.mode }, "assistant listening");
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "unknown failure";
  process.stderr.write(`assistant failed to start: ${message}\n`);
  process.exitCode = 1;
});
