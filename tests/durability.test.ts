import { afterEach, describe, expect, it } from "vitest";
import { PARENT_PHONE, countRows, createHarness, type Harness } from "./helpers/harness.js";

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
    expect(await countRows(harness.db, "processed_message")).toBe(1);
  });

  it("does not answer twice when the failed message is delivered again", async () => {
    harness = await createHarness();
    harness.sender.failNextSend = true;

    expect(await harness.deliver({ from: PARENT_PHONE, body: "hola", id: "wamid.durable-2" })).toBe(500);
    expect(await harness.deliver({ from: PARENT_PHONE, body: "hola", id: "wamid.durable-2" })).toBe(200);

    expect(harness.sender.sent).toHaveLength(0);
    expect(await countRows(harness.db, "message_log")).toBe(1);
  });
});
