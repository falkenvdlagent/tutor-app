import { afterEach, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  APP_SECRET,
  PARENT_PHONE,
  VERIFY_TOKEN,
  countRows,
  createHarness,
  metaPayload,
  sign,
  type Harness,
} from "./helpers/harness.js";
import { es } from "../src/i18n/es.js";

let harness: Harness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

describe("webhook handshake", () => {
  it("echoes the challenge only for the configured verify token", async () => {
    harness = await createHarness();

    const accepted = await harness.app.inject({
      method: "GET",
      url: `/webhook?hub.mode=subscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=abc123`,
    });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.body).toBe("abc123");

    const refused = await harness.app.inject({
      method: "GET",
      url: "/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=abc123",
    });
    expect(refused.statusCode).toBe(403);
  });
});

describe("webhook signature", () => {
  it("rejects a wrong signature, a missing signature and a tampered body before processing", async () => {
    harness = await createHarness();
    const payload = metaPayload({ from: PARENT_PHONE, body: "hola" });

    const wrong = await harness.deliverPayload(payload, { signature: sign(JSON.stringify(payload), "other-secret") });
    expect(wrong).toBe(403);

    const missing = await harness.app.inject({
      method: "POST",
      url: "/webhook",
      payload: JSON.stringify(payload),
      headers: { "content-type": "application/json" },
    });
    expect(missing.statusCode).toBe(403);

    const tampered = await harness.app.inject({
      method: "POST",
      url: "/webhook",
      payload: JSON.stringify({ ...payload, extra: true }),
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": sign(JSON.stringify(payload)),
      },
    });
    expect(tampered.statusCode).toBe(403);

    expect(harness.sender.sent).toHaveLength(0);
    expect(await countRows(harness.db, "message_log")).toBe(0);
    expect(await countRows(harness.db, "processed_message")).toBe(0);
  });

  it("accepts a correctly signed body", async () => {
    harness = await createHarness();
    const status = await harness.deliver({ from: PARENT_PHONE, body: "hola" });

    expect(status).toBe(200);
    expect(harness.sender.lastTo(PARENT_PHONE)?.text).toBe(es.welcome(harness.settings.businessName));
  });
});

describe("repeated delivery", () => {
  it("processes the same WhatsApp message id once", async () => {
    harness = await createHarness();
    const message = { from: PARENT_PHONE, body: "hola", id: "wamid.repeated-1" };

    expect(await harness.deliver(message)).toBe(200);
    expect(await harness.deliver(message)).toBe(200);

    expect(harness.sender.sentTo(PARENT_PHONE)).toHaveLength(1);
    const inbound = await harness.db.query<{ count: number | string }>(
      "select count(*) as count from message_log where direction = 'in'",
    );
    expect(Number(inbound.rows[0]?.count)).toBe(1);
  });
});

describe("webhook body handling", () => {
  it("ignores status callbacks and answers 200", async () => {
    harness = await createHarness();
    const status = await harness.deliverPayload({
      object: "whatsapp_business_account",
      entry: [
        {
          id: "102290129340398",
          changes: [
            {
              field: "messages",
              value: {
                messaging_product: "whatsapp",
                metadata: { display_phone_number: "34600000000", phone_number_id: "123456789" },
                statuses: [{ id: "wamid.status-1", status: "delivered", timestamp: "1764670000" }],
              },
            },
          ],
        },
      ],
    });

    expect(status).toBe(200);
    expect(harness.sender.sent).toHaveLength(0);
    expect(await countRows(harness.db, "processed_message")).toBe(0);
  });

  it("does not spend the rate-limit budget on unsigned requests", async () => {
    harness = await createHarness({}, { rateLimitPerMinute: 1 });
    const payload = metaPayload({ from: PARENT_PHONE, body: "hola" });

    const unsigned = await harness.app.inject({
      method: "POST",
      url: "/webhook",
      payload: JSON.stringify(payload),
      headers: { "content-type": "application/json" },
    });
    expect(unsigned.statusCode).toBe(403);

    const signed = await harness.deliver({ from: PARENT_PHONE, body: "hola" });
    expect(signed).toBe(200);
  });

  it("refuses requests over the rate limit without processing them", async () => {
    harness = await createHarness({}, { rateLimitPerMinute: 1 });

    const first = await harness.deliver({ from: PARENT_PHONE, body: "hola", id: "wamid.rate-1" });
    const second = await harness.deliver({ from: PARENT_PHONE, body: "hola", id: "wamid.rate-2" });

    expect(first).toBe(200);
    expect(second).toBe(429);
    expect(await countRows(harness.db, "processed_message")).toBe(1);
  });
});

describe("Meta payloads", () => {
  it("serves a documented payload whose sender has no plus", async () => {
    harness = await createHarness();
    const fixture: unknown = JSON.parse(
      readFileSync(fileURLToPath(new URL("./fixtures/meta-text-message.json", import.meta.url)), "utf8"),
    );

    expect(await harness.deliverPayload(fixture)).toBe(200);
    expect(harness.sender.lastTo(PARENT_PHONE)?.kind).toBe("buttons");

    const parents = await harness.db.query<{ phone: string }>("select phone from parent");
    expect(parents.rows).toEqual([{ phone: PARENT_PHONE }]);
  });
});

describe("signature helper", () => {
  it("rejects a forged header with the right length", async () => {
    const { verifySignature } = await import("../src/whatsapp/signature.js");
    const body = Buffer.from(JSON.stringify({ hello: "world" }));
    const forged = `sha256=${createHmac("sha256", "other").update(body).digest("hex")}`;

    expect(verifySignature(body, forged, APP_SECRET)).toBe(false);
    expect(verifySignature(body, sign(body.toString()), APP_SECRET)).toBe(true);
    expect(verifySignature(body, undefined, APP_SECRET)).toBe(false);
  });
});
