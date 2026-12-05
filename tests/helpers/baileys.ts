import { randomUUID } from "node:crypto";
import { proto } from "baileys";
import type { WAMessage } from "baileys";
import type {
  BaileysEvents,
  BaileysSocket,
  ConnectionUpdate,
  UpsertPayload,
} from "../../src/whatsapp/baileys/socket.js";

export const PARENT_PHONE = "+34600555666";
export const PARENT_JID = "34600555666@s.whatsapp.net";
export const TUTOR_PHONE = "+34600111222";
export const TUTOR_JID = "34600111222@s.whatsapp.net";
export const HIDDEN_NUMBER_LID = "99887766554433@lid";

export interface MessageInput {
  id?: string;
  chatJid?: string;
  remoteJidAlt?: string;
  fromMe?: boolean;
  content: proto.IMessage;
  /** Seconds since the epoch, as WhatsApp sends it. */
  timestamp?: number;
}

/**
 * A message in the shape Baileys hands to `messages.upsert`, built through
 * Baileys' own protobuf encoder so the adapter reads what WhatsApp really
 * sends rather than a hand-written stand-in of it.
 */
export function waMessage(input: MessageInput): WAMessage {
  return {
    key: {
      id: input.id ?? randomUUID(),
      remoteJid: input.chatJid ?? PARENT_JID,
      fromMe: input.fromMe ?? false,
      ...(input.remoteJidAlt ? { remoteJidAlt: input.remoteJidAlt } : {}),
    },
    message: proto.Message.fromObject(input.content),
    messageTimestamp: input.timestamp ?? Math.floor(Date.now() / 1000),
  } as WAMessage;
}

export function textContent(text: string): proto.IMessage {
  return proto.Message.fromObject({ conversation: text });
}

export function extendedTextContent(text: string): proto.IMessage {
  return proto.Message.fromObject({ extendedTextMessage: { text } });
}

export function imageContent(): proto.IMessage {
  return proto.Message.fromObject({ imageMessage: { mimetype: "image/jpeg", caption: "" } });
}

export function reactionContent(): proto.IMessage {
  return proto.Message.fromObject({ reactionMessage: { text: "👍", key: { id: "another-message" } } });
}

export function editContent(): proto.IMessage {
  return proto.Message.fromObject({
    protocolMessage: { type: proto.Message.ProtocolMessage.Type.REVOKE, key: { id: "another-message" } },
  });
}

export interface SentByStandIn {
  jid: string;
  text: string;
  id: string;
}

/**
 * Stands in for the WhatsApp connection at the socket boundary: the adapter and
 * the engine above it, the database and the HTTP surface are the real ones.
 */
export class StandInSocket implements BaileysSocket {
  readonly sent: SentByStandIn[] = [];
  readonly lidMapping = new Map<string, string>();
  ended = false;
  loggedOut = false;
  pairingCodeRequestedFor: string | null = null;
  failSends = false;
  /** The stand-in asks to pair before it lets a code be requested, as WhatsApp does. */
  askedToPair = false;
  /** Accepts the code after it is asked for: saves the keys and restarts the socket. */
  pairAfterPairingCode = false;

  private readonly listeners = new Map<keyof BaileysEvents, ((payload: never) => void)[]>();
  private nextSendId = 1;

  readonly ev = {
    on: <E extends keyof BaileysEvents>(event: E, handler: (payload: BaileysEvents[E]) => void): void => {
      const existing = this.listeners.get(event) ?? [];
      existing.push(handler as (payload: never) => void);
      this.listeners.set(event, existing);
    },
  };

  readonly signalRepository = {
    lidMapping: {
      getPNForLID: async (lid: string): Promise<string | null> => this.lidMapping.get(lid) ?? null,
    },
  };

  async sendMessage(jid: string, content: { text: string }): Promise<{ key: { id: string } }> {
    if (this.failSends) throw new Error("stand-in send failure");
    const id = `sent-${this.nextSendId++}`;
    this.sent.push({ jid, text: content.text, id });
    return { key: { id } };
  }

  async requestPairingCode(phone: string): Promise<string> {
    if (!this.askedToPair) throw new Error("Connection Closed");
    this.pairingCodeRequestedFor = phone;
    if (this.pairAfterPairingCode) {
      // setImmediate, not a timer: the caller registers its listener on the
      // lines after this promise resolves, and must see the restart.
      setImmediate(() => this.close(515));
    }
    return "ABCD1234";
  }

  async logout(): Promise<void> {
    this.loggedOut = true;
  }

  async end(): Promise<void> {
    this.ended = true;
  }

  /** The phone confirmed the link. */
  open(): void {
    this.emit("connection.update", { connection: "open" });
  }

  /** WhatsApp opens the socket and offers to pair, which is when a code may be asked for. */
  askToPair(): void {
    this.askedToPair = true;
    this.emit("connection.update", { qr: "2@pairing-ref" });
  }

  /** WhatsApp closed the connection, with the code it gave. */
  close(statusCode?: number): void {
    this.emit(
      "connection.update",
      statusCode === undefined
        ? { connection: "close" }
        : { connection: "close", lastDisconnect: { error: { output: { statusCode } } } },
    );
  }

  notify(message: WAMessage): void {
    this.emit("messages.upsert", { messages: [message], type: "notify" });
  }

  /** A batch of messages that reached WhatsApp while the link was down. */
  offline(...messages: WAMessage[]): void {
    this.emit("messages.upsert", { messages, type: "append" });
  }

  private emit<E extends keyof BaileysEvents>(event: E, payload: BaileysEvents[E]): void {
    for (const handler of this.listeners.get(event) ?? []) {
      (handler as (value: BaileysEvents[E]) => void)(payload);
    }
  }
}

export type { ConnectionUpdate, UpsertPayload };
