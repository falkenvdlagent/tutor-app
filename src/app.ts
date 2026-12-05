import Fastify, { type FastifyInstance } from "fastify";
import type { Database } from "./db/database.js";
import type { Settings } from "./settings.js";
import type { WhatsAppSender } from "./whatsapp/sender.js";
import { verifySignature } from "./whatsapp/signature.js";
import { parseInbound } from "./whatsapp/inbound.js";
import { deliverInbound } from "./whatsapp/delivery.js";
import { handleInbound, type EngineDeps, type SafeLogger } from "./conversation/engine.js";

export interface WebhookCredentials {
  appSecret: string;
  verifyToken: string;
}

export interface BuildAppOptions {
  db: Database;
  settings: Settings;
  sender: WhatsAppSender;
  /**
   * Only the Cloud API route has a webhook. The linked-device route dials out,
   * so it starts without these values and without the /webhook routes.
   */
  credentials?: WebhookCredentials;
  /** Asked by /healthz; the linked-device route reports a dead link here. */
  health?: () => { ok: boolean; reason?: string };
  /** Injected in tests to capture log output without a log server. */
  logger?: SafeLogger;
  logLevel?: string;
  rateLimitPerMinute?: number;
  now?: () => Date;
}

class RateLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();

  constructor(private readonly limit: number) {}

  allow(key: string, now: number): boolean {
    if (this.hits.size > 10_000) {
      for (const [existing, value] of this.hits) {
        if (value.resetAt <= now) this.hits.delete(existing);
      }
    }
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now) {
      this.hits.set(key, { count: 1, resetAt: now + 60_000 });
      return true;
    }
    entry.count += 1;
    return entry.count <= this.limit;
  }
}

export function buildApp(options: BuildAppOptions): FastifyInstance {
  const app = Fastify({
    logger: options.logger ? false : { level: options.logLevel ?? "info" },
    disableRequestLogging: true,
  });

  const logger: SafeLogger = options.logger ?? app.log;
  const deps: EngineDeps = {
    db: options.db,
    settings: options.settings,
    sender: options.sender,
    logger,
    ...(options.now ? { now: options.now } : {}),
  };
  const limiter = new RateLimiter(options.rateLimitPerMinute ?? 120);

  /**
   * In test mode only the invented numbers listed in the settings file are
   * served, so a real number that finds the test webhook is never stored or
   * answered. Live mode serves every parent, plus the teachers either way.
   */
  const serves = (phone: string): boolean =>
    options.settings.teacherPhones.includes(phone) ||
    options.settings.mode === "live" ||
    options.settings.allowedTestNumbers.includes(phone);

  // The signature covers the exact bytes Meta sent, so the raw body is kept
  // beside the parsed one.
  app.addContentTypeParser("application/json", { parseAs: "buffer" }, (request, body, done) => {
    (request as typeof request & { rawBody?: Buffer }).rawBody = body as Buffer;
    try {
      done(null, JSON.parse((body as Buffer).toString("utf8")));
    } catch (error) {
      done(error as Error, undefined);
    }
  });

  /*
   * Errors are logged by name only: Fastify's default handler serialises the
   * request, and the request body of this route is a family's chat message.
   */
  app.setErrorHandler((error: Error & { statusCode?: number }, _request, reply) => {
    const statusCode = error.statusCode;
    const status = statusCode && statusCode >= 400 && statusCode < 500 ? statusCode : 500;
    if (status >= 500) {
      logger.error({ event: "request_failed", error: error.name }, "request failed");
    }
    reply.code(status).send({ error: status === 500 ? "internal error" : error.name });
  });

  app.get("/healthz", async (_request, reply) => {
    const health = options.health?.() ?? { ok: true };
    if (!health.ok) {
      reply.code(503).send({ status: "unavailable", reason: health.reason ?? "unavailable" });
      return;
    }
    reply.send({ status: "ok" });
  });

  const credentials = options.credentials;
  if (!credentials) {
    // The linked-device route needs no inbound address at all.
    return app;
  }

  app.get("/webhook", async (request, reply) => {
    const query = request.query as Record<string, string | undefined>;
    if (query["hub.mode"] !== "subscribe" || query["hub.verify_token"] !== credentials.verifyToken) {
      reply.code(403).send({ error: "verification failed" });
      return;
    }
    reply.type("text/plain").send(query["hub.challenge"] ?? "");
  });

  app.post("/webhook", async (request, reply) => {
    const rawBody = (request as typeof request & { rawBody?: Buffer }).rawBody ?? Buffer.alloc(0);
    const signature = request.headers["x-hub-signature-256"];
    const header = Array.isArray(signature) ? signature[0] : signature;

    if (!verifySignature(rawBody, header, credentials.appSecret)) {
      logger.warn({ event: "webhook_signature_rejected" }, "rejected a webhook request with a bad signature");
      reply.code(403).send({ error: "invalid signature" });
      return;
    }

    // Counted after the signature check: the tunnel puts every request behind
    // one address, so unsigned junk must not spend the budget real deliveries
    // need.
    if (!limiter.allow(request.ip, Date.now())) {
      reply.code(429).send({ error: "too many requests" });
      return;
    }

    const events = parseInbound(request.body);
    for (const event of events) {
      if (!serves(event.from)) {
        logger.info({ event: "number_not_allowlisted" }, "ignored a number outside the test allow-list");
        continue;
      }

      await deliverInbound(options.db, event, (inbound) => handleInbound(deps, inbound), logger);
    }

    reply.code(200).send({ received: events.length });
  });

  return app;
}
