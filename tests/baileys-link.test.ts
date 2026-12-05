import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { linkPhone, unlinkPhone } from "../src/whatsapp/baileys/link.js";
import { hasSession } from "../src/whatsapp/baileys/auth-state.js";
import { captureLogger } from "./helpers/harness.js";
import { StandInSocket, TUTOR_PHONE } from "./helpers/baileys.js";

let folder: string | undefined;

afterEach(async () => {
  if (folder) await rm(folder, { recursive: true, force: true });
  folder = undefined;
});

async function freshFolder(): Promise<string> {
  folder = await mkdtemp(join(tmpdir(), "tutoring-link-"));
  return folder;
}

const logger = captureLogger();

async function saveRegisteredCreds(authDir: string): Promise<void> {
  await writeFile(
    join(authDir, "creds.json"),
    JSON.stringify({ registered: true, me: { id: "34600111222:1@s.whatsapp.net" } }),
  );
}

describe("linking and unlinking the tutor's phone", () => {
  it("asks for the code once WhatsApp offers to pair, and reads the restart as linked", async () => {
    const authDir = await freshFolder();
    const socket = new StandInSocket();
    const lines: string[] = [];

    socket.pairAfterPairingCode = true;
    await linkPhone({
      authDir,
      phone: TUTOR_PHONE,
      logger,
      write: (line) => lines.push(line),
      timeoutMs: 2000,
      openSocket: async () => {
        setImmediate(() => socket.askToPair());
        return { socket, saveCreds: async () => saveRegisteredCreds(authDir) };
      },
    });

    expect(socket.pairingCodeRequestedFor).toBe("34600111222");
    expect(lines[0]).toBe("Pairing code: ABCD1234");
    expect(lines.at(-1)).toContain("Linked.");
    expect(await hasSession(authDir)).toBe(true);
    expect(socket.ended).toBe(true);
  });

  it("clears creds left unregistered by an earlier attempt before it starts", async () => {
    const authDir = await freshFolder();
    await writeFile(
      join(authDir, "creds.json"),
      JSON.stringify({ registered: false, me: { id: "34600111222:1@s.whatsapp.net" } }),
    );
    const socket = new StandInSocket();
    socket.pairAfterPairingCode = true;
    let atOpen: string[] = [];

    await linkPhone({
      authDir,
      phone: TUTOR_PHONE,
      logger,
      write: () => undefined,
      openSocket: async () => {
        atOpen = await readdir(authDir);
        setImmediate(() => socket.askToPair());
        return { socket, saveCreds: async () => saveRegisteredCreds(authDir) };
      },
    });

    expect(atOpen).toEqual([]);
    expect(await hasSession(authDir)).toBe(true);
  });

  it("refuses to link over an existing session", async () => {
    const authDir = await freshFolder();
    await writeFile(join(authDir, "creds.json"), JSON.stringify({ registered: true, me: { id: "34600000001:1@s.whatsapp.net" } }));
    let opened = false;

    await expect(
      linkPhone({
        authDir,
        phone: TUTOR_PHONE,
        logger,
        write: () => undefined,
        openSocket: async () => {
          opened = true;
          throw new Error("must not open a socket");
        },
      }),
    ).rejects.toThrow("already exists");
    expect(opened).toBe(false);
  });

  it("gives up when the phone does not confirm the code, without asking for one too early", async () => {
    const authDir = await freshFolder();
    const socket = new StandInSocket();

    await expect(
      linkPhone({
        authDir,
        phone: TUTOR_PHONE,
        logger,
        write: () => undefined,
        timeoutMs: 20,
        openSocket: async () => ({ socket }),
      }),
    ).rejects.toThrow("did not confirm the code in time");
    expect(socket.pairingCodeRequestedFor).toBe(null);
    expect(socket.ended).toBe(true);
  });

  it("says at once when WhatsApp closes the link before offering a pairing code", async () => {
    const authDir = await freshFolder();
    const socket = new StandInSocket();

    await expect(
      linkPhone({
        authDir,
        phone: TUTOR_PHONE,
        logger,
        write: () => undefined,
        openSocket: async () => {
          setImmediate(() => socket.close(405));
          return { socket };
        },
      }),
    ).rejects.toThrow("before it offered a pairing code (code 405)");
    expect(socket.ended).toBe(true);
  });

  it("logs the device out on WhatsApp's side and wipes the keys", async () => {
    const authDir = await freshFolder();
    await writeFile(join(authDir, "creds.json"), JSON.stringify({ registered: true, me: { id: "34600000001:1@s.whatsapp.net" } }));
    const socket = new StandInSocket();
    const lines: string[] = [];

    await unlinkPhone({
      authDir,
      logger,
      write: (line) => lines.push(line),
      timeoutMs: 50,
      openSocket: async () => {
        setImmediate(() => socket.open());
        return { socket };
      },
    });

    expect(socket.loggedOut).toBe(true);
    expect(await readdir(authDir)).toEqual([]);
    expect(lines[0]).toContain("Logged the device out");
  });

  it("still wipes the keys when WhatsApp cannot be reached, and says what to do on the phone", async () => {
    const authDir = await freshFolder();
    await writeFile(join(authDir, "creds.json"), JSON.stringify({ registered: true, me: { id: "34600000001:1@s.whatsapp.net" } }));
    const socket = new StandInSocket();
    const lines: string[] = [];

    await expect(
      unlinkPhone({
        authDir,
        logger,
        write: (line) => lines.push(line),
        timeoutMs: 20,
        openSocket: async () => ({ socket }),
      }),
    ).rejects.toThrow("did not open in time");

    expect(await readdir(authDir)).toEqual([]);
    expect(lines.join("\n")).toContain("Remove the device on the phone");
  });

  it("says there is nothing to unlink when no session exists", async () => {
    const authDir = await freshFolder();
    const lines: string[] = [];

    await unlinkPhone({ authDir, logger, write: (line) => lines.push(line) });

    expect(lines[0]).toContain("nothing to unlink");
  });
});
