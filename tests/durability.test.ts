import { afterEach, describe, expect, it } from "vitest";
import { PARENT_PHONE, createHarness, type Harness } from "./helpers/harness.js";
import { es } from "../src/i18n/es.js";

let harness: Harness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

describe("durability", () => {
  it("stores an incoming message before processing, even when the reply fails", async () => {
    harness = await createHarness();
    harness.sender.failNextSend = true;

    const status = await harness.deliver({ from: PARENT_PHONE, body: "hola", id: "wamid.durable-1" });
    expect(status).toBe(500);

    const stored = await harness.db.query<{ direction: string; text: string }>(
      "select direction, text from message_log where whatsapp_message_id = $1",
      ["wamid.durable-1"],
    );
    expect(stored.rows).toEqual([{ direction: "in", text: "hola" }]);

    const claim = await harness.db.query<{ processed_at: Date | null }>(
      "select processed_at from processed_message",
    );
    expect(claim.rows).toHaveLength(1);
    expect(claim.rows[0]?.processed_at).toBeNull();
  });

  it("answers the stored message when Meta delivers it again, once", async () => {
    harness = await createHarness();
    harness.sender.failNextSend = true;
    const message = { from: PARENT_PHONE, body: "hola", id: "wamid.durable-2" };

    expect(await harness.deliver(message)).toBe(500);
    expect(await harness.deliver(message)).toBe(200);

    expect(harness.sender.sentTo(PARENT_PHONE)).toHaveLength(1);
    expect(harness.sender.lastTo(PARENT_PHONE)?.text).toBe(es.welcome(harness.settings.businessName));
    const inbound = await harness.db.query<{ count: number | string }>(
      "select count(*) as count from message_log where direction = 'in'",
    );
    expect(Number(inbound.rows[0]?.count)).toBe(1);

    // A third delivery after the answer is ignored.
    expect(await harness.deliver(message)).toBe(200);
    expect(harness.sender.sentTo(PARENT_PHONE)).toHaveLength(1);

    const claim = await harness.db.query<{ processed_at: Date | null }>(
      "select processed_at from processed_message",
    );
    expect(claim.rows[0]?.processed_at).toBeTruthy();
  });

  it("does not leave a parent mid-enrolment without the question they need", async () => {
    harness = await createHarness();
    const message = { from: PARENT_PHONE, body: "Inscribir", id: "wamid.durable-3" };
    harness.sender.failNextSend = true;

    expect(await harness.deliver(message)).toBe(500);
    expect(await harness.deliver(message)).toBe(200);
    expect(harness.sender.lastTo(PARENT_PHONE)?.text).toBe(es.askParentName);

    // The question was also saved as the conversation step, so the answer
    // continues the enrolment instead of starting again.
    await harness.deliver({ from: PARENT_PHONE, body: "Marta García" });
    expect(harness.sender.lastTo(PARENT_PHONE)?.text).toBe(es.askStudentName);
  });
});
