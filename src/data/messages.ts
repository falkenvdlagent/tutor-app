import { randomUUID } from "node:crypto";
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

/**
 * Records the delivery id first and the message itself second, before any
 * processing. Returns false for a delivery the assistant has already seen.
 */
export async function beginInbound(db: Database, message: InboundMessage): Promise<boolean> {
  const claimed = await db.query<{ whatsapp_message_id: string }>(
    `insert into processed_message (whatsapp_message_id) values ($1)
     on conflict (whatsapp_message_id) do nothing
     returning whatsapp_message_id`,
    [message.whatsappMessageId],
  );
  if (claimed.rows.length === 0) {
    return false;
  }

  await db.query(
    `insert into message_log (id, direction, contact_phone, whatsapp_message_id, kind, text)
     values ($1, 'in', $2, $3, $4, $5)`,
    [randomUUID(), message.phone, message.whatsappMessageId, message.kind, message.text],
  );
  return true;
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
