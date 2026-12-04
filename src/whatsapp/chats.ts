import type { Settings } from "../settings.js";

/**
 * The one place that decides whether a chat may reach the engine and the
 * database. Test mode keeps the milestone 1 allow-list; live mode serves the
 * tutor's own chats and the numbers listed in `chats.numbers`.
 * Everything else is left untouched: not decrypted, not stored, not logged
 * with its number, and no read receipt.
 */
export function servesChat(settings: Settings, phone: string): boolean {
  if (settings.teacherPhones.includes(phone)) return true;
  if (settings.mode === "test") return settings.allowedTestNumbers.includes(phone);
  return settings.chats.numbers.includes(phone);
}

/** A WhatsApp user JID such as 34600555666@s.whatsapp.net, in E.164. */
export function phoneFromUserJid(jid: string | null | undefined): string | null {
  if (!jid) return null;
  const digits = jid.split("@")[0]?.split(":")[0] ?? "";
  if (!/^\d{7,15}$/.test(digits)) return null;
  return `+${digits}`;
}
