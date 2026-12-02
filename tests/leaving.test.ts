import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import {
  OTHER_PARENT_PHONE,
  PARENT_PHONE,
  TEACHER_ONE,
  countRows,
  createHarness,
  type Harness,
} from "./helpers/harness.js";
import { enrolFamily } from "./helpers/family.js";
import { es, buttonLabels } from "../src/i18n/es.js";
import { buttonIds } from "../src/conversation/buttons.js";
import { purgeLeftFamilies } from "../src/jobs/purge.js";

let harness: Harness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

async function chooseLeave(current: Harness, phone: string, buttonId: string): Promise<void> {
  await current.deliver({ from: phone, body: "BAJA" });
  await current.deliver({
    from: phone,
    buttonId,
    buttonTitle: buttonId === buttonIds.leaveArchive ? buttonLabels.keepArchive : buttonLabels.deleteEverything,
  });
}

describe("STOP", () => {
  it("records the opt-out, confirms once and still answers a direct message", async () => {
    harness = await createHarness();
    await harness.deliver({ from: PARENT_PHONE, body: "STOP" });

    const parents = await harness.db.query<{ opted_out_at: Date | null }>(
      "select opted_out_at from parent where phone = $1",
      [PARENT_PHONE],
    );
    expect(parents.rows[0]?.opted_out_at).toBeTruthy();
    expect(harness.sender.lastTo(PARENT_PHONE)?.text).toBe(es.stopped);

    await harness.deliver({ from: PARENT_PHONE, body: "¿cuánto cuesta?" });
    expect(harness.sender.lastTo(PARENT_PHONE)?.kind).toBe("buttons");
  });
});

describe("leaving a family", () => {
  it("asks once after BAJA and stores the archive choice with its wording", async () => {
    harness = await createHarness();
    await enrolFamily(harness, PARENT_PHONE);

    await harness.deliver({ from: PARENT_PHONE, body: "BAJA" });
    const question = harness.sender.lastTo(PARENT_PHONE);
    expect(question?.text).toBe(es.leavingQuestion(harness.settings.leaveChoiceDays));
    expect(question?.buttons).toEqual([
      { id: buttonIds.leaveArchive, title: buttonLabels.keepArchive },
      { id: buttonIds.leaveDelete, title: buttonLabels.deleteEverything },
    ]);

    const left = await harness.db.query<{ status: string; left_at: Date | null }>(
      "select status, left_at from parent where phone = $1",
      [PARENT_PHONE],
    );
    expect(left.rows[0]?.status).toBe("left");
    expect(left.rows[0]?.left_at).toBeTruthy();

    await harness.deliver({ from: PARENT_PHONE, buttonId: buttonIds.leaveArchive });
    expect(harness.sender.lastTo(PARENT_PHONE)?.text).toBe(es.archiveKept);

    const archived = await harness.db.query<{ status: string; choice_at: Date | null }>(
      "select status, choice_at from parent where phone = $1",
      [PARENT_PHONE],
    );
    expect(archived.rows[0]?.status).toBe("archived");
    expect(archived.rows[0]?.choice_at).toBeTruthy();

    const consent = await harness.db.query<{ purpose: string; granted: boolean; wording_version: string }>(
      "select purpose, granted, wording_version from consent_event where purpose = 'archive'",
    );
    expect(consent.rows).toEqual([
      { purpose: "archive", granted: true, wording_version: harness.settings.privacyNoticeVersion },
    ]);

    // Read-only: the family cannot start a new enrolment, and deleting the
    // archive stays available.
    expect(await countRows(harness.db, "student")).toBe(1);
    await harness.deliver({ from: PARENT_PHONE, body: "Inscribir" });
    expect(harness.sender.lastTo(PARENT_PHONE)?.text).toBe(es.archivedNotice);
  });

  it("deletes every family row when the parent chooses Borrar todo", async () => {
    harness = await createHarness();
    // A teacher inside the 24-hour window receives the summary, which is
    // family data written to the chat log.
    await harness.deliver({ from: TEACHER_ONE, body: "hola" });
    await enrolFamily(harness, PARENT_PHONE);
    await harness.deliver({ from: OTHER_PARENT_PHONE, body: "hola" });

    await chooseLeave(harness, PARENT_PHONE, buttonIds.leaveDelete);
    expect(harness.sender.lastTo(PARENT_PHONE)?.text).toBe(es.familyDeleted);

    for (const table of ["student", "enquiry", "consent_event", "conversation_state"]) {
      expect(await countRows(harness.db, table)).toBe(0);
    }
    const parents = await harness.db.query<{ phone: string }>("select phone from parent");
    expect(parents.rows.map((row) => row.phone)).toEqual([OTHER_PARENT_PHONE]);

    const messages = await harness.db.query<{ count: number | string }>(
      "select count(*) as count from message_log where contact_phone = $1",
      [PARENT_PHONE],
    );
    expect(Number(messages.rows[0]?.count)).toBe(0);

    // The summary sent to the teacher is gone too, and the delivery ledger
    // keeps no message id that embeds the family's number.
    const summaries = await harness.db.query<{ count: number | string }>(
      "select count(*) as count from message_log where text like '%Lucas%'",
    );
    expect(Number(summaries.rows[0]?.count)).toBe(0);
    const ledger = await harness.db.query<{ message_key: string }>("select message_key from processed_message");
    expect(ledger.rows.length).toBeGreaterThan(0);
    for (const row of ledger.rows) {
      expect(row.message_key).toMatch(/^[0-9a-f]{64}$/);
      expect(row.message_key).not.toContain("34600555666");
    }

    // The other parent's chat is untouched.
    const otherMessages = await harness.db.query<{ count: number | string }>(
      "select count(*) as count from message_log where contact_phone = $1",
      [OTHER_PARENT_PHONE],
    );
    expect(Number(otherMessages.rows[0]?.count)).toBeGreaterThan(0);
  });

  it("does not recreate an erased family when an earlier failed message is redelivered", async () => {
    harness = await createHarness();
    const staleId = "wamid.stale-before-erasure";

    // The parent's first message arrives while sending is broken, so its
    // delivery stays unfinished and Meta will send it again later.
    harness.sender.failNextSend = true;
    expect(await harness.deliver({ from: PARENT_PHONE, body: "hola", id: staleId })).toBe(500);
    expect(await countRows(harness.db, "parent")).toBe(1);

    await chooseLeave(harness, PARENT_PHONE, buttonIds.leaveDelete);
    expect(harness.sender.lastTo(PARENT_PHONE)?.text).toBe(es.familyDeleted);
    const sendsBefore = harness.sender.sentTo(PARENT_PHONE).length;

    // Meta's late redelivery must be treated as already handled.
    expect(await harness.deliver({ from: PARENT_PHONE, body: "hola", id: staleId })).toBe(200);
    expect(await countRows(harness.db, "parent")).toBe(0);
    expect(await countRows(harness.db, "message_log")).toBe(0);
    expect(harness.sender.sentTo(PARENT_PHONE)).toHaveLength(sendsBefore);

    const key = createHash("sha256").update(staleId).digest("hex");
    const settled = await harness.db.query<{ processed_at: Date | null }>(
      "select processed_at from processed_message where message_key = $1",
      [key],
    );
    expect(settled.rows[0]?.processed_at).toBeTruthy();
  });

  it("deletes an archived family when the parent asks for BORRAR", async () => {
    harness = await createHarness();
    await enrolFamily(harness, PARENT_PHONE);
    await chooseLeave(harness, PARENT_PHONE, buttonIds.leaveArchive);

    await harness.deliver({ from: PARENT_PHONE, body: "BORRAR" });
    expect(harness.sender.lastTo(PARENT_PHONE)?.text).toBe(es.leavingQuestion(harness.settings.leaveChoiceDays));
    await harness.deliver({ from: PARENT_PHONE, buttonId: buttonIds.leaveDelete });

    expect(harness.sender.lastTo(PARENT_PHONE)?.text).toBe(es.familyDeleted);
    expect(await countRows(harness.db, "parent")).toBe(0);
    expect(await countRows(harness.db, "student")).toBe(0);
  });
});

describe("daily purge", () => {
  it("deletes only families that left and never answered within the window", async () => {
    harness = await createHarness();
    const stale = "+34600555666";
    const recent = "+34600777888";
    const archived = "+34600888999";

    await enrollThreeFamilies(harness, stale, recent, archived);

    await harness.db.query(
      "update parent set status = 'left', left_at = now() - interval '40 days', choice_at = null where phone = $1",
      [stale],
    );
    await harness.db.query("update parent set status = 'left', left_at = now() - interval '2 days' where phone = $1", [
      recent,
    ]);
    await harness.db.query("update parent set status = 'archived', left_at = now() - interval '40 days' where phone = $1", [
      archived,
    ]);

    await harness.db.query(
      "insert into processed_message (message_key, received_at) values ($1, now() - interval '9 days')",
      ["a".repeat(64)],
    );

    const deleted = await purgeLeftFamilies({ db: harness.db, settings: harness.settings, logger: harness.logger });

    expect(deleted).toBe(1);
    const ledger = await harness.db.query<{ count: number | string }>(
      "select count(*) as count from processed_message where message_key = $1",
      ["a".repeat(64)],
    );
    expect(Number(ledger.rows[0]?.count)).toBe(0);
    const remaining = await harness.db.query<{ phone: string }>("select phone from parent order by phone");
    expect(remaining.rows.map((row) => row.phone)).toEqual([recent, archived]);
    expect(await countRows(harness.db, "student")).toBe(2);
  });
});

async function enrollThreeFamilies(
  current: Harness,
  first: string,
  second: string,
  third: string,
): Promise<void> {
  current.settings.allowedTestNumbers.push(first, second, third);
  for (const phone of [first, second, third]) {
    await enrolFamily(current, phone);
  }
}
