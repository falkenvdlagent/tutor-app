import { createHash, randomUUID } from "node:crypto";
import type { Database } from "../db/database.js";

export interface InboundMessage {
  whatsappMessageId: string;
  phone: string;
  kind: string;
  text: string | null;
}

export interface OutboundMessage {
  phone: string;
  parentId: string | null;
  kind: string;
  text: string | null;
}

/** Meta embeds the sender's number in a message id, so only its hash is kept. */
export function deliveryKey(whatsappMessageId: string): string {
  return createHash("sha256").update(whatsappMessageId).digest("hex");
}

export type DeliveryState = "new" | "retry" | "duplicate";

/**
 * Claims the delivery, stores the message and returns what to do with it, all
 * before any processing. The claim and the stored message are one statement,
 * so a crash cannot leave one without the other. A claimed delivery with no
 * completion marker is a retry: Meta sends it again after our failure.
 */
export async function beginInbound(db: Database, message: InboundMessage): Promise<DeliveryState> {
  const key = deliveryKey(message.whatsappMessageId);
  const claimed = await db.query<{ claimed: number | string }>(
    `with claim as (
       insert into processed_message (message_key) values ($1)
       on conflict (message_key) do nothing
       returning message_key
     ),
     logged as (
       insert into message_log (id, direction, contact_phone, whatsapp_message_id, kind, text)
       select $2, 'in', $3, $4, $5, $6 from claim
       returning id
     )
     select count(*) as claimed from claim`,
    [key, randomUUID(), message.phone, message.whatsappMessageId, message.kind, message.text],
  );

  if (Number(claimed.rows[0]?.claimed) === 1) {
    return "new";
  }

  const existing = await db.query<{ processed_at: Date | null }>(
    "select processed_at from processed_message where message_key = $1",
    [key],
  );
  return existing.rows[0]?.processed_at ? "duplicate" : "retry";
}

/** Marks a delivery finished, so its next delivery is ignored. */
export async function completeInbound(db: Database, whatsappMessageId: string): Promise<void> {
  await db.query("update processed_message set processed_at = now() where message_key = $1", [
    deliveryKey(whatsappMessageId),
  ]);
}

export async function recordOutbound(db: Database, message: OutboundMessage): Promise<void> {
  await db.query(
    `insert into message_log (id, parent_id, direction, contact_phone, kind, text)
     values ($1, $2, 'out', $3, $4, $5)`,
    [randomUUID(), message.parentId, message.phone, message.kind, message.text],
  );
}

export async function hadInboundSince(db: Database, phone: string, since: Date): Promise<boolean> {
  const result = await db.query<{ present: number }>(
    `select 1 as present from message_log
      where contact_phone = $1 and direction = 'in' and created_at >= $2
      limit 1`,
    [phone, since],
  );
  return result.rows.length > 0;
}

/**
 * The tutor typing by hand in a family's chat. A kind of its own with no text,
 * so the chat log shows that the assistant went quiet there without keeping
 * what the tutor wrote. The row carries the time WhatsApp says the tutor sent
 * it: a message that arrives late in a batch must give the chat its twelve
 * hours from when it was sent, not from when the link came back.
 */
export async function recordTutorMessage(db: Database, message: {
  phone: string;
  parentId: string | null;
  whatsappMessageId: string;
  sentAt: Date | null;
}): Promise<void> {
  await db.query(
    `insert into message_log (id, parent_id, direction, contact_phone, whatsapp_message_id, kind, text, created_at)
     values ($1, $2, 'in', $3, $4, 'tutor', null, coalesce($5, now()))
     on conflict (whatsapp_message_id) where whatsapp_message_id is not null do nothing`,
    [randomUUID(), message.parentId, message.phone, message.whatsappMessageId, message.sentAt],
  );
}

/**
 * True while the assistant is giving the tutor's own messages the floor, judged
 * as of the moment the family wrote: a message that waited in a late batch is
 * answered or left alone by when it was sent, not when the batch arrived. Both
 * sides use WhatsApp's time: each tutor row carries when the tutor sent it and
 * the wanted time is when the family wrote, each falling back to the local clock
 * when the message has none, so a late message never stretches the window from
 * the link's return.
 */
export async function hadTutorMessageWithin(
  db: Database,
  phone: string,
  hours: number,
  wantedAt: Date,
): Promise<boolean> {
  const result = await db.query<{ present: number }>(
    `select 1 as present from message_log
      where contact_phone = $1 and kind = 'tutor' and created_at >= $3::timestamptz - make_interval(hours => $2)
      limit 1`,
    [phone, hours, wantedAt],
  );
  return result.rows.length > 0;
}

/**
 * Drops delivery ids older than Meta's retry window. A delivery older than
 * that is never retried, so forgetting it cannot produce a second reply.
 */
export async function pruneDeliveryLedger(db: Database, before: Date): Promise<number> {
  const result = await db.query<{ message_key: string }>(
    "delete from processed_message where received_at < $1 returning message_key",
    [before],
  );
  return result.rows.length;
}
