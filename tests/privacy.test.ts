import { afterEach, describe, expect, it } from "vitest";
import { PARENT_PHONE, createHarness, type Harness } from "./helpers/harness.js";
import { enrolFamily } from "./helpers/family.js";

let harness: Harness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const allowedTables = [
  "consent_event",
  "conversation_state",
  "enquiry",
  "message_log",
  "parent",
  "processed_message",
  "schema_migrations",
  "student",
  "teacher_notification",
];

describe("stored data", () => {
  it("keeps only the student fields the plan allows", async () => {
    harness = await createHarness();
    const columns = await harness.db.query<{ column_name: string }>(
      `select column_name from information_schema.columns
        where table_name = 'student' order by column_name`,
    );

    expect(columns.rows.map((row) => row.column_name)).toEqual([
      "created_at",
      "first_name",
      "id",
      "parent_id",
      "school_year",
      "subjects",
    ]);
  });

  it("has no table for payments, cards or health data", async () => {
    harness = await createHarness();
    const tables = await harness.db.query<{ table_name: string }>(
      `select table_name from information_schema.tables
        where table_schema = 'public' order by table_name`,
    );
    expect(tables.rows.map((row) => row.table_name).sort()).toEqual([...allowedTables].sort());

    const sensitiveColumn = await harness.db.query<{ table_name: string; column_name: string }>(
      `select table_name, column_name from information_schema.columns
        where table_schema = 'public'
          and (column_name like '%surname%' or column_name like '%apellido%'
               or column_name like '%school_name%' or column_name like '%colegio%'
               or column_name like '%health%' or column_name like '%salud%'
               or column_name like '%card%' or column_name like '%iban%'
               or column_name like '%payment%' or column_name like '%nota%')`,
    );
    expect(sensitiveColumn.rows).toEqual([]);
  });
});

describe("delivery ledger", () => {
  it("keeps a hash of the message id, never the id or its phone number", async () => {
    harness = await createHarness();
    await harness.deliver({ from: PARENT_PHONE, body: "hola", id: "wamid.HBgLMzQ2MDA1NTU2NjYVAgARGBI5" });

    const rows = await harness.db.query<{ message_key: string }>("select message_key from processed_message");
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]?.message_key).toMatch(/^[0-9a-f]{64}$/);
    expect(rows.rows[0]?.message_key).not.toContain("34600555666");
  });
});

describe("logs", () => {
  it("carry no message text and no full phone number", async () => {
    harness = await createHarness();
    const secretText = "Quiero matricular a Lucas el martes a las siete";

    await harness.deliver({ from: PARENT_PHONE, body: "hola" });
    await enrolFamily(harness, PARENT_PHONE);
    await harness.deliver({ from: PARENT_PHONE, body: secretText });

    const output = harness.logger.lines.join("\n");
    expect(output.length).toBeGreaterThan(0);
    expect(output).not.toContain(secretText);
    expect(output).not.toContain(PARENT_PHONE);
    expect(output).not.toContain(PARENT_PHONE.replace("+", ""));
  });
});
