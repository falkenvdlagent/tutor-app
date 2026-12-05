import type { Database } from "../../db/database.js";
import type { Settings } from "../../settings.js";
import type { SafeLogger } from "../../conversation/engine.js";
import { handleInbound, type EngineDeps } from "../../conversation/engine.js";
import type { ReplyButton, WhatsAppSender } from "../sender.js";
import type { InboundEvent } from "../inbound.js";
import { phoneFromUserJid, servesChat } from "../chats.js";
import { deliverInbound, unfinishedInbound } from "../delivery.js";
import { findParentByPhone } from "../../data/parents.js";
import { hadTutorMessageWithin, recordTutorMessage } from "../../data/messages.js";
import { es } from "../../i18n/es.js";
import { isIgnoredJid, mapInbound, messageText, phoneForChat, epochSeconds } from "./inbound.js";
import { openBaileysSocket, type BaileysSocket, type ConnectionUpdate, type UpsertPayload } from "./socket.js";
import { wipeSession } from "./auth-state.js";

const SEND_TIMEOUT_MS = 60_000;
/** A link down longer than this fails /healthz, so the heartbeat emails. */
const DOWN_ALERT_MS = 5 * 60 * 1000;
const RECONNECT_INITIAL_MS = 1_000;
const RECONNECT_MAX_MS = 60_000;
const REPLAY_WINDOW_MS = 24 * 60 * 60 * 1000;
/** After the tutor types by hand in a chat, the assistant leaves it to them. */
const TUTOR_QUIET_HOURS = 12;
const SENT_ID_MEMORY = 200;

export type LinkStopReason = "logged-out" | "connection-replaced" | "stopped";

export interface Health {
  ok: boolean;
  reason?: string;
}

export interface BaileysRouteOptions {
  db: Database;
  settings: Settings;
  logger: SafeLogger;
  authDir: string;
  now?: () => Date;
  /** Overridable so a test does not sit through the real waits. */
  sendTimeoutMs?: number;
  downAlertMs?: number;
  reconnectInitialMs?: number;
  reconnectMaxMs?: number;
  openSocket?: (options: {
    authDir: string;
    logger: SafeLogger;
    ignoreJid: (jid: string) => boolean;
  }) => Promise<{ socket: BaileysSocket; saveCreds: () => Promise<void> }>;
}

interface Waiter {
  resolve: () => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * The linked-device route: the tutor's own WhatsApp number driven through
 * Baileys. It owns the connection, the health answer for /healthz, the chat
 * rule and the delivery replay, and it is the WhatsAppSender the engine sends
 * through.
 */
export class BaileysRoute {
  private socket: BaileysSocket | null = null;
  private state: "connecting" | "open" | "stopped" = "connecting";
  private stopReason: LinkStopReason | null = null;
  private downSince: Date | null;
  private reconnectDelayMs: number;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private waiters: Waiter[] = [];
  private readonly sentIds: string[] = [];
  /** Inbound work is queued rather than raced: one message at a time. */
  private inflight: Promise<void> = Promise.resolve();

  private readonly sendTimeoutMs: number;
  private readonly downAlertMs: number;
  private readonly reconnectInitialMs: number;
  private readonly reconnectMaxMs: number;

  constructor(private readonly options: BaileysRouteOptions) {
    this.sendTimeoutMs = options.sendTimeoutMs ?? SEND_TIMEOUT_MS;
    this.downAlertMs = options.downAlertMs ?? DOWN_ALERT_MS;
    this.reconnectInitialMs = options.reconnectInitialMs ?? RECONNECT_INITIAL_MS;
    this.reconnectMaxMs = options.reconnectMaxMs ?? RECONNECT_MAX_MS;
    this.reconnectDelayMs = this.reconnectInitialMs;
    this.downSince = this.now();
  }

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  /** The engine sends through this, so the route is the single door too. */
  readonly sender: WhatsAppSender = {
    sendText: (to, text) => this.sendText(to, text),
    sendButtons: (to, body, buttons) => this.sendButtons(to, body, buttons),
    sendTemplate: () => this.rejectTemplates(),
  };

  async start(): Promise<void> {
    this.downSince = this.now();
    await this.connect();
  }

  /** The engine's dependencies, with summaries as plain text on this route. */
  engineDeps(): Omit<EngineDeps, "sender"> & { sender: WhatsAppSender } {
    return {
      db: this.options.db,
      settings: this.options.settings,
      sender: this.sender,
      logger: this.options.logger,
      teacherSummaryMode: "direct",
      ...(this.options.now ? { now: this.options.now } : {}),
    };
  }

  health(): Health {
    if (this.state === "stopped") {
      return { ok: false, reason: this.stopReason ?? "stopped" };
    }
    if (this.state === "open") {
      return { ok: true };
    }
    if (this.downSince && this.now().getTime() - this.downSince.getTime() > this.downAlertMs) {
      return { ok: false, reason: "link-down" };
    }
    return { ok: true };
  }

  async stop(): Promise<void> {
    this.stopReason = "stopped";
    await this.whenIdle();
    this.shutDown();
  }

  /** Resolves once the work already taken from the link has finished. */
  async whenIdle(): Promise<void> {
    await this.inflight;
  }

  private async connect(): Promise<void> {
    const factory = this.options.openSocket ?? openBaileysSocket;
    const { socket } = await factory({
      authDir: this.options.authDir,
      logger: this.options.logger,
      ignoreJid: (jid) => this.ignoreJid(jid),
    });
    this.socket = socket;
    // The link's own state is applied as each update arrives, never queued
    // behind inbound work: a send waiting for the link must see it open, and a
    // drop must reach the health answer and the next send at once. Only the
    // work an update starts, such as the replay, joins the inbound queue.
    socket.ev.on("connection.update", (update) => {
      this.onConnectionUpdate(update);
    });
    socket.ev.on("messages.upsert", (payload) => {
      this.inflight = this.inflight.then(() => this.onUpsert(payload)).catch(() => {
        this.options.logger.warn({ event: "whatsapp_inbound_failed" }, "a message from the link could not be handled");
      });
    });
  }

  private onConnectionUpdate(update: ConnectionUpdate): void {
    if (this.state === "stopped") return;

    if (update.connection === "open") {
      this.state = "open";
      this.downSince = null;
      this.reconnectDelayMs = this.reconnectInitialMs;
      this.options.logger.info({ event: "whatsapp_link_open" }, "the tutor's phone is linked");
      for (const waiter of this.waiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.resolve();
      }
      this.enqueue(() => this.replayUnfinished());
      return;
    }

    if (update.connection === "close") {
      const statusCode = update.lastDisconnect?.error?.output?.statusCode;
      this.state = "connecting";
      this.downSince ??= this.now();

      if (statusCode === 401) {
        // WhatsApp logged the device out: the keys are dead, and keeping them
        // would make the next start look linked when it is not.
        this.stopReason = "logged-out";
        this.shutDown();
        this.enqueue(async () => {
          await wipeSession(this.options.authDir);
          this.options.logger.warn(
            { event: "whatsapp_logged_out" },
            "WhatsApp logged the device out; the session was wiped",
          );
        });
        return;
      }
      if (statusCode === 440) {
        // Another device took the connection over; reconnecting would fight it.
        this.stopReason = "connection-replaced";
        this.shutDown();
        this.options.logger.warn(
          { event: "whatsapp_connection_replaced" },
          "another session replaced the link; not reconnecting",
        );
        return;
      }

      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(delay * 2, this.reconnectMaxMs);
    this.options.logger.info({ event: "whatsapp_reconnect_scheduled", delayMs: delay }, "reconnecting to WhatsApp");
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.state === "stopped") return;
      void this.connect().catch(() => {
        this.options.logger.warn({ event: "whatsapp_reconnect_failed" }, "a reconnect attempt failed");
        this.scheduleReconnect();
      });
    }, delay);
  }

  /** One piece of work at a time on the inbound queue, logged when it fails. */
  private enqueue(work: () => Promise<void>): void {
    this.inflight = this.inflight.then(work).catch(() => {
      this.options.logger.warn({ event: "whatsapp_link_update_failed" }, "a link update could not be handled");
    });
  }

  /** Empties the waiters and closes the socket without reconnecting. */
  private shutDown(): void {
    this.state = "stopped";
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const error = new Error("the WhatsApp link is not available");
    for (const waiter of this.waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      void socket.end(undefined).catch(() => undefined);
    }
  }

  private waitForOpen(): Promise<void> {
    if (this.state === "open") return Promise.resolve();
    if (this.state === "stopped") {
      return Promise.reject(new Error("the WhatsApp link is not available"));
    }
    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          this.waiters = this.waiters.filter((candidate) => candidate !== waiter);
          reject(new Error("the WhatsApp link did not open in time"));
        }, this.sendTimeoutMs),
      };
      this.waiters.push(waiter);
    });
  }

  private async sendText(to: string, text: string): Promise<void> {
    await this.waitForOpen();
    const socket = this.socket;
    if (!socket) throw new Error("the WhatsApp link is not available");
    const sent = await socket.sendMessage(jidFor(to), { text });
    this.rememberSent(sent?.key?.id ?? null);
  }

  /**
   * Baileys cannot send the Cloud API's reply buttons, so the choices travel as
   * a numbered list and the engine accepts the number or the label back.
   */
  private async sendButtons(to: string, body: string, buttons: readonly ReplyButton[]): Promise<void> {
    await this.sendText(to, es.numberedChoices(body, buttons.map((button) => button.title)));
  }

  private rejectTemplates(): Promise<void> {
    return Promise.reject(new Error("the Baileys route sends no templates; teacher summaries travel as text"));
  }

  private rememberSent(id: string | null): void {
    if (!id) return;
    this.sentIds.push(id);
    if (this.sentIds.length > SENT_ID_MEMORY) this.sentIds.shift();
  }

  /**
   * Baileys drops a chat here before it is decrypted, so a family's chat outside
   * the configured list never reaches the engine, the database or a read
   * receipt. Two exceptions pass on purpose: a hidden-number chat, which cannot
   * be judged until its phone id is looked up, and the tutor's own messages,
   * which come from the linked account and are read so the quiet window can
   * start; both are left alone after the mapping unless the chat is served.
   */
  private ignoreJid(jid: string): boolean {
    if (isIgnoredJid(jid)) return true;
    if (jid.endsWith("@lid")) return false;
    const phone = phoneFromUserJid(jid);
    if (!phone) return false;
    return !servesChat(this.options.settings, phone);
  }

  private lidLookup = async (lidJid: string): Promise<string | null> => {
    const socket = this.socket;
    if (!socket) return null;
    try {
      return await socket.signalRepository.lidMapping.getPNForLID(lidJid);
    } catch {
      return null;
    }
  };

  private async onUpsert(payload: UpsertPayload): Promise<void> {
    // Baileys hands over a message that reached WhatsApp while this device was
    // disconnected as an append, the same type it uses for anything it did not
    // take live. A family who wrote during a restart, deploy or drop must still
    // be answered; the mapping leaves anything more than a day old alone. Tutor
    // messages never pass through that mapping, so they keep their own time.
    if (payload.type !== "notify" && payload.type !== "append") return;

    // The tutor's own messages in the batch go first, so a chat they answered
    // by hand during the gap stays quiet for the family's messages after it.
    const tutorTyped = (message: import("baileys").WAMessage): boolean => message.key?.fromMe === true;
    const ordered = [
      ...payload.messages.filter((message) => tutorTyped(message)),
      ...payload.messages.filter((message) => !tutorTyped(message)),
    ];

    for (const message of ordered) {
      try {
        await this.handleMessage(message);
      } catch {
        this.options.logger.warn({ event: "whatsapp_message_failed" }, "a message from the link could not be handled");
      }
    }
  }

  private async handleMessage(message: import("baileys").WAMessage): Promise<void> {
    const id = message.key?.id;
    const chatJid = message.key?.remoteJid;
    if (!id || !chatJid || isIgnoredJid(chatJid)) return;

    // The assistant's own sends come back as fromMe echoes; they are not the
    // tutor typing and must never silence a chat.
    if (this.sentIds.includes(id)) return;

    if (message.key?.fromMe === true) {
      await this.handleTutorMessage(message, chatJid, id);
      return;
    }

    const mapped = await mapInbound(message, this.lidLookup, this.now());
    if ("skipped" in mapped) {
      this.options.logger.info({ event: "whatsapp_message_ignored", reason: mapped.skipped }, "left a message alone");
      return;
    }

    const event = mapped.mapped;
    if (!servesChat(this.options.settings, event.from)) {
      this.options.logger.info({ event: "chat_not_served" }, "left a chat outside the configured list untouched");
      return;
    }

    await this.deliver(event);
  }

  private async handleTutorMessage(
    message: import("baileys").WAMessage,
    chatJid: string,
    id: string,
  ): Promise<void> {
    const phone = await phoneForChat(chatJid, message.key?.remoteJidAlt, this.lidLookup);
    if (!phone) {
      this.options.logger.info({ event: "tutor_message_without_number" }, "left a message with no phone number");
      return;
    }

    const parsed = messageText(message);
    const text = parsed?.type === "conversation" || parsed?.type === "extendedTextMessage" ? parsed.text : null;

    if (this.options.settings.teacherPhones.includes(phone)) {
      // The tutor's own chat with themselves: only LISTO reaches the teacher
      // flow; their other notes are theirs.
      if (text && text.trim().toUpperCase() === "LISTO") {
        await this.deliver({
          whatsappMessageId: id,
          from: phone,
          timestamp: "",
          kind: "text",
          text: "LISTO",
          buttonId: null,
          unsupportedType: null,
        });
      }
      return;
    }

    if (!servesChat(this.options.settings, phone)) return;

    const parent = await findParentByPhone(this.options.db, phone);
    const sentSeconds = epochSeconds(message.messageTimestamp);
    await recordTutorMessage(this.options.db, {
      phone,
      parentId: parent?.id ?? null,
      whatsappMessageId: id,
      sentAt: sentSeconds === null ? null : new Date(sentSeconds * 1000),
    });
    this.options.logger.info({ event: "tutor_quiet_window_started" }, "left a chat to the tutor after they wrote in it");
  }

  private async deliver(event: InboundEvent): Promise<void> {
    // The window is measured as of when the family wrote, so a message that
    // waited in a late batch is judged by its own time, not the batch's.
    const wroteSeconds = Number(event.timestamp);
    const wroteAt = Number.isFinite(wroteSeconds) && wroteSeconds > 0 ? new Date(wroteSeconds * 1000) : this.now();
    if (await hadTutorMessageWithin(this.options.db, event.from, TUTOR_QUIET_HOURS, wroteAt)) {
      // Stored as the chat log, never answered: the tutor is talking to them.
      await deliverInbound(this.options.db, event, async () => undefined, this.options.logger);
      return;
    }
    await deliverInbound(
      this.options.db,
      event,
      (inbound) => handleInbound(this.engineDeps(), inbound),
      this.options.logger,
    );
  }

  private async replayUnfinished(): Promise<void> {
    const since = new Date(this.now().getTime() - REPLAY_WINDOW_MS);
    const pending = await unfinishedInbound(this.options.db, since).catch(() => [] as InboundEvent[]);
    if (pending.length === 0) return;
    this.options.logger.info({ event: "deliveries_replayed", count: pending.length }, "replaying unfinished deliveries");
    for (const event of pending) {
      if (!servesChat(this.options.settings, event.from)) continue;
      await this.deliver(event).catch(() => {
        this.options.logger.warn({ event: "delivery_replay_failed" }, "an unfinished delivery could not be replayed");
      });
    }
  }
}

/** E.164 to WhatsApp's user jid; the route only ever answers known numbers. */
export function jidFor(phone: string): string {
  return `${phone.replace(/\D/g, "")}@s.whatsapp.net`;
}
