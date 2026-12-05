import type { Database } from "../db/database.js";
import type { InboundEvent } from "./inbound.js";
import type { SafeLogger } from "../conversation/engine.js";
import { beginInbound, completeInbound, deliveryKey, type DeliveryState } from "../data/messages.js";

export interface DeliveryOutcome {
  state: DeliveryState;
  handled: boolean;
}

/**
 * Claim, store, handle, complete. The webhook and the linked device share this
 * loop so a replayed delivery is treated the same whichever route brought it:
 * the claim and the stored message are one statement, and the delivery is only
 * marked finished once its handler succeeded.
 */
export async function deliverInbound(
  db: Database,
  event: InboundEvent,
  handle: (event: InboundEvent) => Promise<void>,
  logger: SafeLogger,
): Promise<DeliveryOutcome> {
  const state = await beginInbound(db, {
    whatsappMessageId: event.whatsappMessageId,
    phone: event.from,
    kind: event.kind,
    text: event.text,
  });

  if (state === "duplicate") {
    logger.info({ event: "duplicate_delivery" }, "ignored a message already answered");
    return { state, handled: false };
  }
  if (state === "retry") {
    logger.info({ event: "delivery_retried" }, "retrying a delivery that was not finished");
  }

  await handle(event);
  await completeInbound(db, event.whatsappMessageId);
  return { state, handled: true };
}

/**
 * Messages that were stored but never finished, oldest first. The linked device
 * receives each message once and nothing resends it the way Meta's webhook
 * retries do, so the assistant replays them itself whenever the link opens.
 */
export async function unfinishedInbound(db: Database, since: Date): Promise<InboundEvent[]> {
  const rows = await db.query<{
    whatsapp_message_id: string;
    contact_phone: string;
    kind: string;
    text: string | null;
    created_at: Date;
  }>(
    `select whatsapp_message_id, contact_phone, kind, text, created_at
       from message_log
      where direction = 'in'
        and kind in ('text', 'button', 'unsupported')
        and whatsapp_message_id is not null
        and created_at >= $1
      order by created_at asc`,
    [since],
  );
  if (rows.rows.length === 0) return [];

  const keys = rows.rows.map((row) => deliveryKey(row.whatsapp_message_id));
  const pending = await db.query<{ message_key: string }>(
    "select message_key from processed_message where processed_at is null and message_key = any($1::text[])",
    [keys],
  );
  const unfinished = new Set(pending.rows.map((row) => row.message_key));

  return rows.rows
    .filter((row) => unfinished.has(deliveryKey(row.whatsapp_message_id)))
    .map((row) => ({
      whatsappMessageId: row.whatsapp_message_id,
      from: row.contact_phone,
      timestamp: String(Math.floor(new Date(row.created_at).getTime() / 1000)),
      kind: row.kind as InboundEvent["kind"],
      text: row.text,
      buttonId: null,
      unsupportedType: null,
    }));
}
