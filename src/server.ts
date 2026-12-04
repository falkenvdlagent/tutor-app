import { readEnv, readWhatsAppCredentials } from "./config.js";
import { loadSettings } from "./settings.js";
import { migrate } from "./db/migrations.js";
import { openPostgresDatabase } from "./db/postgres.js";
import { CloudApiSender } from "./whatsapp/cloud-api.js";
import { buildApp } from "./app.js";
import { BaileysRoute } from "./whatsapp/baileys/route.js";
import type { SafeLogger } from "./conversation/engine.js";

async function main(): Promise<void> {
  const env = readEnv();
  if (!env.WHATSAPP_ROUTE) {
    throw new Error("WHATSAPP_ROUTE is required: set it to baileys or cloud-api (see .env.example)");
  }
  const settings = await loadSettings(env.SETTINGS_PATH);

  if (!env.DATABASE_URL && settings.mode !== "test") {
    throw new Error("DATABASE_URL is required when the assistant is live; the local PGlite store is only for test mode");
  }

  const db = env.DATABASE_URL
    ? openPostgresDatabase(env.DATABASE_URL)
    : await (await import("./db/pglite.js")).openPgliteDatabase(env.PGLITE_DIR ?? "./.data/pglite");
  await migrate(db);

  if (env.WHATSAPP_ROUTE === "cloud-api") {
    const credentials = readWhatsAppCredentials(env);
    if (!credentials) {
      throw new Error(
        "WhatsApp credentials are missing: set WHATSAPP_APP_SECRET, WHATSAPP_VERIFY_TOKEN, " +
          "WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID (see .env.example)",
      );
    }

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
    app.log.info({ event: "assistant_started", mode: settings.mode, route: "cloud-api" }, "assistant listening");
    return;
  }

  // The linked-device route dials out to WhatsApp: no webhook, no tunnel and no
  // Meta values. A link that is logged out or down makes /healthz answer 503.
  // The route exists before the app, so its log lines are handed to the app's
  // own logger as soon as the app is built.
  let sink: SafeLogger = {
    info: (fields, message) => process.stdout.write(`${JSON.stringify(fields)} ${message ?? ""}\n`),
    warn: (fields, message) => process.stdout.write(`${JSON.stringify({ level: "warn", ...fields })} ${message ?? ""}\n`),
    error: (fields, message) => process.stderr.write(`${JSON.stringify({ level: "error", ...fields })} ${message ?? ""}\n`),
  };
  const routeLogger: SafeLogger = {
    info: (fields, message) => sink.info(fields, message),
    warn: (fields, message) => sink.warn(fields, message),
    error: (fields, message) => sink.error(fields, message),
  };

  const route = new BaileysRoute({
    db,
    settings,
    logger: routeLogger,
    authDir: env.WHATSAPP_AUTH_DIR,
  });

  const app = buildApp({
    db,
    settings,
    sender: route.sender,
    health: () => route.health(),
    logLevel: env.LOG_LEVEL,
    rateLimitPerMinute: env.RATE_LIMIT_PER_MINUTE,
  });

  sink = app.log;

  const stop = async (): Promise<void> => {
    await route.stop();
    await app.close();
    await db.close();
  };
  process.on("SIGTERM", () => void stop());
  process.on("SIGINT", () => void stop());

  await route.start();
  await app.listen({ port: env.PORT, host: env.HOST });
  app.log.info(
    { event: "assistant_started", mode: settings.mode, route: "baileys", healthy: route.health().ok },
    "assistant listening",
  );
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "unknown failure";
  process.stderr.write(`assistant failed to start: ${message}\n`);
  process.exitCode = 1;
});
