export interface InboundEvent {
  whatsappMessageId: string;
  from: string;
  timestamp: string;
  kind: "text" | "button" | "unsupported";
  text: string | null;
  buttonId: string | null;
  unsupportedType: string | null;
}

/**
 * Meta delivers a sender as digits without a plus (wa_id "34600555666"),
 * while the settings, the database and the sender all use E.164. Normalising
 * here is the one place the two shapes meet.
 */
function normalisePhone(value: string): string {
  const digits = value.replace(/\D/g, "");
  return digits.length > 0 ? `+${digits}` : value;
}

interface MetaMessage {
  from?: string;
  id?: string;
  timestamp?: string;
  type?: string;
  text?: { body?: string };
  interactive?: {
    type?: string;
    button_reply?: { id?: string; title?: string };
    list_reply?: { id?: string; title?: string };
  };
}

interface MetaWebhook {
  entry?: Array<{
    changes?: Array<{
      value?: {
        messages?: MetaMessage[];
      };
    }>;
  }>;
}

/**
 * Normalises Meta's webhook payload. Status callbacks and anything that is not
 * a customer message are ignored; a message the assistant cannot read becomes
 * "unsupported" so the parent still gets an answer.
 */
export function parseInbound(payload: unknown): InboundEvent[] {
  const webhook = payload as MetaWebhook;
  const events: InboundEvent[] = [];

  for (const entry of webhook.entry ?? []) {
    for (const change of entry.changes ?? []) {
      for (const message of change.value?.messages ?? []) {
        if (!message.id || !message.from) continue;

        const buttonReply = message.interactive?.button_reply ?? message.interactive?.list_reply;
        if (message.type === "interactive" && buttonReply?.id) {
          events.push({
            whatsappMessageId: message.id,
            from: normalisePhone(message.from),
            timestamp: message.timestamp ?? "",
            kind: "button",
            text: buttonReply.title ?? null,
            buttonId: buttonReply.id,
            unsupportedType: null,
          });
          continue;
        }

        if (message.type === "text" && typeof message.text?.body === "string") {
          events.push({
            whatsappMessageId: message.id,
            from: normalisePhone(message.from),
            timestamp: message.timestamp ?? "",
            kind: "text",
            text: message.text.body,
            buttonId: null,
            unsupportedType: null,
          });
          continue;
        }

        events.push({
          whatsappMessageId: message.id,
          from: normalisePhone(message.from),
          timestamp: message.timestamp ?? "",
          kind: "unsupported",
          text: null,
          buttonId: null,
          unsupportedType: message.type ?? "unknown",
        });
      }
    }
  }

  return events;
}
