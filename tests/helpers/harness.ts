import { createHmac } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { openPgliteDatabase } from "../../src/db/pglite.js";
import { migrate } from "../../src/db/migrations.js";
import { buildApp } from "../../src/app.js";
import type { Database } from "../../src/db/database.js";
import type { Settings } from "../../src/settings.js";
import type { SafeLogger } from "../../src/conversation/engine.js";
import type { ReplyButton, WhatsAppSender } from "../../src/whatsapp/sender.js";

export const APP_SECRET = "test-app-secret";
export const VERIFY_TOKEN = "test-verify-token";
export const PARENT_PHONE = "+34600555666";
export const OTHER_PARENT_PHONE = "+34600777888";
export const TEACHER_ONE = "+34600111222";
export const TEACHER_TWO = "+34600333444";

export function testSettings(overrides: Partial<Settings> = {}): Settings {
  return {
    mode: "test",
    businessName: "Clases de Prueba",
    hours: ["Lunes a viernes, 17:00–20:00", "Sábados, 10:00–12:00"],
    rates: [
      { label: "Primaria", detail: "11 € por hora" },
      { label: "ESO", detail: "14 € por hora" },
    ],
    teacherPhones: [TEACHER_ONE, TEACHER_TWO],
    allowedTestNumbers: [PARENT_PHONE, OTHER_PARENT_PHONE],
    chats: { numbers: [] },
    leaveChoiceDays: 30,
    privacyNoticeVersion: "aviso-de-prueba-1",
    privacyNotice: "Aviso de privacidad inventado para las pruebas.",
    teacherTemplate: null,
    ...overrides,
  };
}

export interface SentMessage {
  to: string;
  kind: "text" | "buttons" | "template";
  text: string | null;
  buttons?: ReplyButton[];
  template?: { name: string; language: string; params: string[] };
}

export class FakeSender implements WhatsAppSender {
  readonly sent: SentMessage[] = [];
  failNextSend = false;
  readonly failFor = new Set<string>();

  private record(message: SentMessage): void {
    if (this.failNextSend) {
      this.failNextSend = false;
      throw new Error("stand-in sender failure");
    }
    if (this.failFor.has(message.to)) {
      throw new Error("stand-in sender failure for this recipient");
    }
    this.sent.push(message);
  }

  async sendText(to: string, text: string): Promise<void> {
    this.record({ to, kind: "text", text });
  }

  async sendButtons(to: string, body: string, buttons: readonly ReplyButton[]): Promise<void> {
    this.record({ to, kind: "buttons", text: body, buttons: [...buttons] });
  }

  async sendTemplate(
    to: string,
    name: string,
    language: string,
    bodyParams: readonly string[],
  ): Promise<void> {
    this.record({ to, kind: "template", text: null, template: { name, language, params: [...bodyParams] } });
  }

  sentTo(phone: string): SentMessage[] {
    return this.sent.filter((message) => message.to === phone);
  }

  lastTo(phone: string): SentMessage | undefined {
    return this.sentTo(phone).at(-1);
  }
}

export interface CapturedLogger extends SafeLogger {
  lines: string[];
}

export function captureLogger(): CapturedLogger {
  const lines: string[] = [];
  const push = (fields: Record<string, unknown>, message?: string): void => {
    lines.push(JSON.stringify(fields) + (message ? ` ${message}` : ""));
  };
  return {
    lines,
    info: push,
    warn: push,
    error: push,
  };
}

export interface MetaMessageInput {
  from: string;
  body?: string;
  buttonId?: string;
  buttonTitle?: string;
  type?: string;
  id?: string;
  timestamp?: string;
}

export function metaPayload(message: MetaMessageInput): Record<string, unknown> {
  const id = message.id ?? `wamid.${Math.random().toString(36).slice(2)}`;
  // Meta sends the sender as digits without a plus.
  const from = message.from.replace(/^\+/, "");
  const base = {
    from,
    id,
    timestamp: message.timestamp ?? "1764670000",
  };

  let messageObject: Record<string, unknown>;
  if (message.buttonId) {
    messageObject = {
      ...base,
      type: "interactive",
      interactive: {
        type: "button_reply",
        button_reply: { id: message.buttonId, title: message.buttonTitle ?? "" },
      },
    };
  } else if (message.type && message.type !== "text") {
    messageObject = { ...base, type: message.type, [message.type]: { id: "media-id" } };
  } else {
    messageObject = { ...base, type: "text", text: { body: message.body ?? "" } };
  }

  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "102290129340398",
        changes: [
          {
            value: {
              messaging_product: "whatsapp",
              metadata: { display_phone_number: "34600000000", phone_number_id: "123456789" },
              contacts: [{ profile: { name: "Contacto de prueba" }, wa_id: from }],
              messages: [messageObject],
            },
            field: "messages",
          },
        ],
      },
    ],
  };
}

export function sign(rawBody: string, secret = APP_SECRET): string {
  return `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
}

export interface Harness {
  app: FastifyInstance;
  db: Database;
  sender: FakeSender;
  settings: Settings;
  logger: CapturedLogger;
  deliver(message: MetaMessageInput, options?: { signature?: string; rawBody?: string }): Promise<number>;
  deliverPayload(payload: unknown, options?: { signature?: string }): Promise<number>;
  close(): Promise<void>;
}

export async function createHarness(
  overrides: Partial<Settings> = {},
  options: { rateLimitPerMinute?: number } = {},
): Promise<Harness> {
  const db = await openPgliteDatabase();
  await migrate(db);
  const sender = new FakeSender();
  const logger = captureLogger();
  const settings = testSettings(overrides);
  const app = buildApp({
    db,
    settings,
    sender,
    credentials: { appSecret: APP_SECRET, verifyToken: VERIFY_TOKEN },
    logger,
    rateLimitPerMinute: options.rateLimitPerMinute ?? 1000,
  });
  await app.ready();

  const deliverPayload = async (payload: unknown, options?: { signature?: string }): Promise<number> => {
    const rawBody = JSON.stringify(payload);
    const response = await app.inject({
      method: "POST",
      url: "/webhook",
      payload: rawBody,
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": options?.signature ?? sign(rawBody),
      },
    });
    return response.statusCode;
  };

  return {
    app,
    db,
    sender,
    settings,
    logger,
    deliver: (message, options) => deliverPayload(metaPayload(message), options),
    deliverPayload,
    async close() {
      await app.close();
      await db.close();
    },
  };
}

export async function countRows(db: Database, table: string): Promise<number> {
  const result = await db.query<{ count: number | string }>(`select count(*) as count from ${table}`);
  return Number(result.rows[0]?.count ?? 0);
}
