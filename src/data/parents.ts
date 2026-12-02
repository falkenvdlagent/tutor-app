import { randomUUID } from "node:crypto";
import type { Database } from "../db/database.js";
import type { Parent, ParentStatus } from "../domain/types.js";

export type { Parent } from "../domain/types.js";

interface ParentRow {
  id: string;
  phone: string;
  name: string | null;
  locale: string;
  status: ParentStatus;
  opted_out_at: Date | null;
  left_at: Date | null;
  choice_at: Date | null;
}

function toParent(row: ParentRow): Parent {
  return {
    id: row.id,
    phone: row.phone,
    name: row.name,
    locale: row.locale,
    status: row.status,
    optedOutAt: row.opted_out_at,
    leftAt: row.left_at,
    choiceAt: row.choice_at,
  };
}

export async function findParentByPhone(db: Database, phone: string): Promise<Parent | null> {
  const result = await db.query<ParentRow>("select * from parent where phone = $1", [phone]);
  const row = result.rows[0];
  return row ? toParent(row) : null;
}

export async function ensureParent(db: Database, phone: string): Promise<Parent> {
  await db.query(
    `insert into parent (id, phone) values ($1, $2)
     on conflict (phone) do nothing`,
    [randomUUID(), phone],
  );
  const parent = await findParentByPhone(db, phone);
  if (!parent) {
    throw new Error("parent was not created");
  }
  return parent;
}

export async function setParentName(db: Database, parentId: string, name: string): Promise<void> {
  await db.query("update parent set name = $2, updated_at = now() where id = $1", [parentId, name]);
}

export async function markOptOut(db: Database, parentId: string): Promise<void> {
  await db.query(
    "update parent set opted_out_at = now(), updated_at = now() where id = $1 and opted_out_at is null",
    [parentId],
  );
}

export async function markLeft(db: Database, parentId: string): Promise<void> {
  await db.query(
    `update parent
        set status = 'left', left_at = now(), choice_at = null, updated_at = now()
      where id = $1`,
    [parentId],
  );
}

export async function markArchived(db: Database, parentId: string): Promise<void> {
  await db.query(
    `update parent
        set status = 'archived', choice_at = now(), updated_at = now()
      where id = $1`,
    [parentId],
  );
}

/**
 * Removes a family in one statement: the parent delete cascades to students,
 * enquiries, consent records, conversation state and their messages, and the
 * leading delete covers messages logged before the parent row existed.
 *
 * Unfinished deliveries from before the deletion are marked finished in the
 * same statement, so Meta's later redelivery of one of them cannot recreate
 * the family after the parent was told nothing is stored.
 */
export async function deleteFamily(db: Database, parentId: string): Promise<{ removed: boolean; phone: string | null }> {
  const result = await db.query<{ phone: string | null; removed: number }>(
    `with target as (select id, phone from parent where id = $1),
          inbound as (
            select whatsapp_message_id from message_log
             where contact_phone = (select phone from target)
               and direction = 'in'
               and whatsapp_message_id is not null
          ),
          settled as (
            update processed_message
               set processed_at = now()
             where processed_at is null
               and message_key in (
                 select encode(sha256(convert_to(whatsapp_message_id, 'UTF8')), 'hex') from inbound
               )
            returning 1
          ),
          dropped_messages as (
            delete from message_log
             where contact_phone = (select phone from target)
            returning 1
          ),
          deleted as (delete from parent where id = $1 returning phone)
     select (select phone from target) as phone,
            (select count(*)::int from deleted) as removed`,
    [parentId],
  );
  const row = result.rows[0];
  const removed = Number(row?.removed ?? 0) > 0;
  return { removed, phone: row?.phone ?? null };
}

export async function listLeftWithoutChoice(db: Database, cutoff: Date): Promise<Parent[]> {
  const result = await db.query<ParentRow>(
    `select * from parent
      where status = 'left' and choice_at is null and left_at is not null and left_at < $1
      order by left_at`,
    [cutoff],
  );
  return result.rows.map(toParent);
}
