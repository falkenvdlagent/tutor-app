import makeWASocket, { Browsers, makeCacheableSignalKeyStore } from "baileys";
import type { WAMessage } from "baileys";
import type { SafeLogger } from "../../conversation/engine.js";
import { readAuthState, type AuthStore } from "./auth-state.js";

export interface ConnectionUpdate {
  connection?: "connecting" | "open" | "close";
  lastDisconnect?: { error?: { output?: { statusCode?: number } }; date?: Date };
  qr?: string;
}

export interface UpsertPayload {
  messages: WAMessage[];
  type: string;
}

/**
 * The part of a Baileys socket this adapter uses. Keeping it narrow lets the
 * tests stand in for the WhatsApp connection at exactly this boundary, and
 * leaves one cast, below, where the real socket meets it.
 */
export interface BaileysEvents {
  "connection.update": ConnectionUpdate;
  "creds.update": undefined;
  "messages.upsert": UpsertPayload;
}

export interface BaileysSocket {
  ev: {
    on<E extends keyof BaileysEvents>(event: E, handler: (payload: BaileysEvents[E]) => void): void;
  };
  sendMessage(jid: string, content: { text: string }): Promise<{ key?: { id?: string | null } | null } | undefined>;
  requestPairingCode(phone: string): Promise<string>;
  logout(message?: string): Promise<void>;
  end(error?: Error): Promise<void>;
  /** Maps a hidden-number chat id to the phone jid, when WhatsApp has told us. */
  signalRepository: { lidMapping: { getPNForLID(lid: string): Promise<string | null> } };
}

interface BaileysLogger {
  level: string;
  child(obj: Record<string, unknown>): BaileysLogger;
  trace(obj: unknown, msg?: string): void;
  debug(obj: unknown, msg?: string): void;
  info(obj: unknown, msg?: string): void;
  warn(obj: unknown, msg?: string): void;
  error(obj: unknown, msg?: string): void;
}

/**
 * Baileys logs message jids, phone numbers and text at every level. The
 * assistant keeps its own logs, which name events only, so everything Baileys
 * emits is reduced to an event name and nothing else.
 */
function eventNameLogger(sink: SafeLogger): BaileysLogger {
  const write = (level: "info" | "warn" | "error") => sink[level]({ event: `baileys_${level}` }, "baileys log");
  return {
    level: "warn",
    child: () => eventNameLogger(sink),
    trace: () => undefined,
    debug: () => undefined,
    info: () => write("info"),
    warn: () => write("warn"),
    error: () => write("error"),
  };
}

export interface OpenSocketOptions {
  authDir: string;
  logger: SafeLogger;
  ignoreJid: (jid: string) => boolean;
}

export interface OpenSocketResult {
  socket: BaileysSocket;
  saveCreds: () => Promise<void>;
  store: AuthStore;
}

export async function openBaileysSocket(options: OpenSocketOptions): Promise<OpenSocketResult> {
  const store = await readAuthState(options.authDir);
  const logger = eventNameLogger(options.logger);

  const socket = makeWASocket({
    auth: {
      creds: store.state.creds,
      keys: makeCacheableSignalKeyStore(store.state.keys, logger),
    },
    logger,
    // The tutor's phone keeps its own notifications: the assistant never shows
    // the account as online.
    markOnlineOnConnect: false,
    syncFullHistory: false,
    shouldSyncHistoryMessage: () => false,
    shouldIgnoreJid: options.ignoreJid,
    browser: Browsers.appropriate("Chrome"),
    connectTimeoutMs: 60_000,
    defaultQueryTimeoutMs: 60_000,
  });

  socket.ev.on("creds.update", () => {
    void store.saveCreds();
  });

  return { socket: socket as unknown as BaileysSocket, saveCreds: store.saveCreds, store };
}
