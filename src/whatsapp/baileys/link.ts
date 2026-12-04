import type { SafeLogger } from "../../conversation/engine.js";
import { hasSession, wipeSession } from "./auth-state.js";
import { openBaileysSocket, type BaileysSocket } from "./socket.js";

/** Narrow on purpose: linking needs the socket and nothing else. */
type OpenSocket = (options: {
  authDir: string;
  logger: SafeLogger;
  ignoreJid: (jid: string) => boolean;
}) => Promise<{ socket: BaileysSocket }>;

export interface LinkOptions {
  authDir: string;
  /** The tutor's number in E.164. */
  phone: string;
  logger: SafeLogger;
  write: (line: string) => void;
  timeoutMs?: number;
  openSocket?: OpenSocket;
}

export interface UnlinkOptions {
  authDir: string;
  logger: SafeLogger;
  write: (line: string) => void;
  timeoutMs?: number;
  openSocket?: OpenSocket;
}

const LINK_TIMEOUT_MS = 3 * 60 * 1000;
const UNLINK_TIMEOUT_MS = 30_000;

/** Resolves when the phone confirms the code; explains a rejection or a timeout. */
function waitForLink(socket: BaileysSocket, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("the phone did not confirm the code in time; run the command again"));
    }, timeoutMs);

    socket.ev.on("connection.update", (update) => {
      if (update.connection === "open") {
        clearTimeout(timer);
        resolve();
        return;
      }
      if (update.connection === "close") {
        const statusCode = update.lastDisconnect?.error?.output?.statusCode;
        if (statusCode === 401) {
          clearTimeout(timer);
          reject(new Error("the phone rejected the code; run the command again for a new one"));
        }
      }
    });
  });
}

function waitForOpen(socket: BaileysSocket, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("the link did not open in time")), timeoutMs);
    socket.ev.on("connection.update", (update) => {
      if (update.connection === "open") {
        clearTimeout(timer);
        resolve();
        return;
      }
      if (update.connection === "close") {
        const statusCode = update.lastDisconnect?.error?.output?.statusCode;
        if (statusCode === 401 || statusCode === 440) {
          clearTimeout(timer);
          reject(new Error("the link is already gone"));
        }
      }
    });
  });
}

/**
 * Links the tutor's own number as a linked device, the way WhatsApp Web does.
 * A pairing code, not a QR code: it can be typed from a plain terminal and
 * needs no phone camera. It refuses to run over an existing session, which
 * would replace a working link without anyone noticing.
 */
export async function linkPhone(options: LinkOptions): Promise<void> {
  if (!/^\+[1-9]\d{6,14}$/.test(options.phone)) {
    throw new Error("usage: npm run whatsapp:link -- +34600000000");
  }
  if (await hasSession(options.authDir)) {
    throw new Error(`a WhatsApp session already exists in ${options.authDir}; run npm run whatsapp:unlink first`);
  }

  const openSocket = options.openSocket ?? openBaileysSocket;
  const { socket } = await openSocket({
    authDir: options.authDir,
    logger: options.logger,
    ignoreJid: () => false,
  });

  const code = await socket.requestPairingCode(options.phone.replace(/\D/g, ""));
  options.write(`Pairing code: ${code}`);
  options.write("On the tutor's phone: WhatsApp, Linked devices, Link a device, Link with phone number instead.");

  try {
    await waitForLink(socket, options.timeoutMs ?? LINK_TIMEOUT_MS);
    options.write("Linked. The session is saved; the assistant can start.");
  } finally {
    await socket.end(undefined).catch(() => undefined);
  }
}

/**
 * Logs the device out on WhatsApp's side and wipes the keys. Run it with the
 * assistant stopped: a running assistant would reconnect and re-register.
 * When WhatsApp cannot be reached the local keys still go, so no key outlives
 * the link, and the tutor removes the device on the phone instead.
 */
export async function unlinkPhone(options: UnlinkOptions): Promise<void> {
  if (!(await hasSession(options.authDir))) {
    options.write(`No WhatsApp session in ${options.authDir}; nothing to unlink.`);
    await wipeSession(options.authDir);
    return;
  }

  const openSocket = options.openSocket ?? openBaileysSocket;
  const { socket } = await openSocket({
    authDir: options.authDir,
    logger: options.logger,
    ignoreJid: () => false,
  });

  try {
    await waitForOpen(socket, options.timeoutMs ?? UNLINK_TIMEOUT_MS);
    await socket.logout();
    options.write("Logged the device out on WhatsApp's side and wiped the session.");
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown failure";
    options.write(`Could not log out on WhatsApp's side (${message}).`);
    options.write("The local session is wiped. Remove the device on the phone: WhatsApp, Linked devices, Log out.");
    throw error;
  } finally {
    await socket.end(undefined).catch(() => undefined);
    await wipeSession(options.authDir);
  }
}
