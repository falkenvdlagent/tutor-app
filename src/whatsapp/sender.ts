export interface ReplyButton {
  id: string;
  title: string;
}

/**
 * The single door to WhatsApp. Receiving is normalised in inbound.ts; every
 * send goes through this interface, so a different route later replaces one
 * module and nothing else.
 */
export interface WhatsAppSender {
  sendText(to: string, text: string): Promise<void>;
  sendButtons(to: string, body: string, buttons: readonly ReplyButton[]): Promise<void>;
  sendTemplate(to: string, name: string, language: string, bodyParams: readonly string[]): Promise<void>;
}
