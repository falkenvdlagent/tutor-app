import { getContentType, isJidBroadcast, isJidGroup, isJidNewsletter, isJidStatusBroadcast, normalizeMessageContent } from "baileys";
import type { WAMessage } from "baileys";
import type { InboundEvent } from "../inbound.js";
import { phoneFromUserJid } from "../chats.js";

export type SkippedInbound =
  | "not-a-user-chat"
  | "no-phone-number"
  | "no-content"
  | "reaction-or-edit"
  | "older-than-a-day";

export type MappedInbound = { mapped: InboundEvent } | { skipped: SkippedInbound };

const PHONE_JID_SUFFIX = "@s.whatsapp.net";

/** True for groups, status updates, broadcasts and channels: never answered. */
export function isIgnoredJid(jid: string): boolean {
  return (
    jid === "status@broadcast" ||
    isJidGroup(jid) === true ||
    isJidStatusBroadcast(jid) ||
    isJidNewsletter(jid) === true ||
    isJidBroadcast(jid) === true
  );
}

/**
 * The sender's number for a chat jid. WhatsApp increasingly opens chats under a
 * hidden-number id (LID) with no phone in it; the phone jid comes either beside
 * it on the message key or from the stored LID mapping. A chat that offers
 * neither is left for the tutor instead of guessed.
 */
export async function phoneForChat(
  chatJid: string,
  alternativeJid: string | null | undefined,
  lookupLid: (lidJid: string) => Promise<string | null>,
): Promise<string | null> {
  const fromChat = chatJid.endsWith(PHONE_JID_SUFFIX) ? phoneFromUserJid(chatJid) : null;
  if (fromChat) return fromChat;

  const fromAlternative =
    alternativeJid && alternativeJid.endsWith(PHONE_JID_SUFFIX) ? phoneFromUserJid(alternativeJid) : null;
  if (fromAlternative) return fromAlternative;

  if (chatJid.endsWith("@lid")) {
    const mapped = await lookupLid(chatJid);
    return mapped ? phoneFromUserJid(mapped) : null;
  }

  return null;
}

export function epochSeconds(timestamp: WAMessage["messageTimestamp"]): number | null {
  if (timestamp === null || timestamp === undefined) return null;
  if (typeof timestamp === "number") return timestamp;
  if (typeof timestamp === "string") return Number(timestamp);
  if (typeof timestamp === "object" && "toNumber" in timestamp) {
    return Number((timestamp as { toNumber(): number }).toNumber());
  }
  return null;
}

/**
 * The text of one Baileys message, or null when it carries none. A reaction and
 * an edit (protocolMessage) are named so the caller can drop them silently.
 */
export function messageText(message: WAMessage): { type: string; text: string | null } | null {
  const content = normalizeMessageContent(message.message ?? undefined);
  if (!content) return null;
  const type = getContentType(content);
  if (!type) return null;
  if (type === "conversation") {
    return { type, text: content.conversation ?? null };
  }
  if (type === "extendedTextMessage") {
    return { type, text: content.extendedTextMessage?.text ?? null };
  }
  return { type, text: null };
}

/**
 * One Baileys message as the engine's event, or why it is left alone. A live
 * message and a late one from a batch both reach here; a reaction, an edit or a
 * deletion is dropped silently, while a photo, a voice note or anything else
 * the assistant cannot read becomes "unsupported" so the family still gets an
 * answer.
 */
export async function mapInbound(
  message: WAMessage,
  lookupLid: (lidJid: string) => Promise<string | null>,
  now: Date,
): Promise<MappedInbound> {
  const id = message.key?.id;
  const chatJid = message.key?.remoteJid;
  if (!id || !chatJid) return { skipped: "no-content" };
  if (isIgnoredJid(chatJid)) return { skipped: "not-a-user-chat" };

  const phone = await phoneForChat(chatJid, message.key?.remoteJidAlt, lookupLid);
  if (!phone) return { skipped: "no-phone-number" };

  const parsed = messageText(message);
  if (!parsed) return { skipped: "no-content" };
  const { type } = parsed;
  if (type === "reactionMessage" || type === "protocolMessage") {
    return { skipped: "reaction-or-edit" };
  }

  const timestamp = epochSeconds(message.messageTimestamp);
  if (timestamp !== null && now.getTime() - timestamp * 1000 > 24 * 60 * 60 * 1000) {
    return { skipped: "older-than-a-day" };
  }

  const text = parsed.text;

  return {
    mapped: {
      whatsappMessageId: id,
      from: phone,
      timestamp: String(timestamp ?? ""),
      kind: text === null ? "unsupported" : "text",
      text,
      buttonId: null,
      unsupportedType: text === null ? type : null,
    },
  };
}
