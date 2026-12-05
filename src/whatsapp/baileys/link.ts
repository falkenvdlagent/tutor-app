import type { SafeLogger } from "../../conversation/engine.js";
import { hasSession, wipeSession } from "./auth-state.js";
import { openBaileysSocket, type BaileysSocket, type ConnectionUpdate } from "./socket.js";

/** Narrow on purpose: linking needs the socket and the creds write, nothing else. */
type OpenSocket = (options: {
  authDir: string;
  logger: SafeLogger;
  ignoreJid: (jid: string) => boolean;
}) => Promise<{ socket: BaileysSocket; saveCreds?: () => Promise<void> }>;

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
/** WhatsApp ends the socket with this code once the phone accepts a code. */
const RESTART_REQUIRED = 515;

interface PairingOptions {
  socket: BaileysSocket;
  saveCreds?: () => Promise<void>;
  authDir: string;
  phone: string;
  write: (line: string) => void;
  timeoutMs: number;
}

/**
 * One pairing attempt. Baileys can only send the pairing request once the
 * socket has opened and asked to pair, and after the phone accepts a code
 * WhatsApp closes that socket with 515 instead of opening it, so the saved
 * keys, not an open event, are the proof that the link exists.
 */
function pairWithCode(options: PairingOptions): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let codeRequested = false;
    let settled = false;

    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };

    const timer = setTimeout(() => {
      finish(new Error("the phone did not confirm the code in time; run the command again"));
    }, options.timeoutMs);

    const confirmSaved = async (): Promise<void> => {
      await options.saveCreds?.().catch(() => undefined);
      if (await hasSession(options.authDir)) {
        finish();
        return;
      }
      finish(new Error("the phone confirmed the code but the session was not saved; run the command again"));
    };

    options.socket.ev.on("connection.update", (update: ConnectionUpdate) => {
      if (settled) return;

      if (update.connection === "open") {
        finish();
        return;
      }

      if (update.connection === "close") {
        const statusCode = update.lastDisconnect?.error?.output?.statusCode;
        if (!codeRequested) {
          // A socket that closed before it offered to pair can never pair, so
          // say so now, with the code WhatsApp gave, instead of timing out.
          const named = statusCode === undefined ? "no code given" : `code ${statusCode}`;
          finish(
            new Error(
              `WhatsApp closed the link before it offered a pairing code (${named}); check the network and run the command again`,
            ),
          );
          return;
        }
        if (statusCode === 401) {
          finish(new Error("the phone rejected the code; run the command again for a new one"));
          return;
        }
        if (statusCode === RESTART_REQUIRED) {
          void confirmSaved();
          return;
        }
        finish(new Error("WhatsApp closed the link before the phone confirmed the code; run the command again"));
        return;
      }

      if (update.qr && !codeRequested) {
        codeRequested = true;
        options.socket.requestPairingCode(options.phone).then(
          (code) => {
            options.write(`Pairing code: ${code}`);
            options.write(
              "On the tutor's phone: WhatsApp, Linked devices, Link a device, Link with phone number instead.",
            );
          },
          () => finish(new Error("the pairing code could not be requested; run the command again")),
        );
      }
    });
  });
}

/**
 * Linking the tutor's own number as a linked device, the way WhatsApp Web does.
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
  // A failed attempt leaves creds behind with registered false; the next start
  // would log in with them instead of registering a new code.
  await wipeSession(options.authDir);

  const openSocket = options.openSocket ?? openBaileysSocket;
  const { socket, saveCreds } = await openSocket({
    authDir: options.authDir,
    logger: options.logger,
    ignoreJid: () => false,
  });

  try {
    await pairWithCode({
      socket,
      ...(saveCreds ? { saveCreds } : {}),
      authDir: options.authDir,
      phone: options.phone.replace(/\D/g, ""),
      write: options.write,
      timeoutMs: options.timeoutMs ?? LINK_TIMEOUT_MS,
    });
  } finally {
    await socket.end(undefined).catch(() => undefined);
  }
  options.write("Linked. The session is saved; the assistant can start.");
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
