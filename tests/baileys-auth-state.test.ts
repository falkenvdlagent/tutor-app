import { afterEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasSession, readAuthState, wipeSession } from "../src/whatsapp/baileys/auth-state.js";

let folder: string | undefined;

afterEach(async () => {
  if (folder) await rm(folder, { recursive: true, force: true });
  folder = undefined;
});

async function freshFolder(): Promise<string> {
  folder = await mkdtemp(join(tmpdir(), "tutoring-store-"));
  return folder;
}

describe("the linked device's key store", () => {
  it("keeps creds and keys in Baileys' multi-file layout and reads them back", async () => {
    const dir = await freshFolder();
    const store = await readAuthState(dir);

    await store.saveCreds();
    await store.state.keys.set({ session: { abcd: { registrationId: 1 } } });

    const files = (await readdir(dir)).sort();
    expect(files).toEqual(["creds.json", "session-abcd.json"]);

    const reread = await readAuthState(dir);
    const keys = await reread.state.keys.get("session", ["abcd"]);
    expect(keys).toEqual({ abcd: { registrationId: 1 } });
    expect(reread.state.creds.registrationId).toBe(store.state.creds.registrationId);
  });

  it("never leaves a half-written file behind", async () => {
    // A key write is a temporary file, a flush and a rename; a reader must see
    // either the previous file or the new one, never a truncated one.
    const dir = await freshFolder();
    const store = await readAuthState(dir);

    await Promise.all(Array.from({ length: 20 }, (_, index) => store.state.keys.set({ session: { k: { index } } })));

    const files = await readdir(dir);
    expect(files).toEqual(["session-k.json"]);
    expect(JSON.parse(await readFile(join(dir, "session-k.json"), "utf8"))).toHaveProperty("index");
  });

  it("reports a session only once the phone has registered it", async () => {
    const dir = await freshFolder();
    expect(await hasSession(dir)).toBe(false);

    await writeFile(join(dir, "creds.json"), JSON.stringify({ registered: true, me: { id: "34600000001:1@s.whatsapp.net" } }));
    expect(await hasSession(dir)).toBe(true);
  });

  it("wipes every file so no key outlives the link", async () => {
    const dir = await freshFolder();
    const store = await readAuthState(dir);
    await store.saveCreds();

    await wipeSession(dir);

    expect(await readdir(dir)).toEqual([]);
  });

  it("leaves the folder's other files alone, so a shared folder keeps its data", async () => {
    const dir = await freshFolder();
    const store = await readAuthState(dir);
    await store.saveCreds();
    await writeFile(join(dir, "notes.txt"), "not the store's");
    await mkdir(join(dir, "pglite"));

    await wipeSession(dir);

    expect((await readdir(dir)).sort()).toEqual(["notes.txt", "pglite"]);
  });

  it("refuses a path that is a file, so keys never land in the wrong place", async () => {
    const dir = await freshFolder();
    const path = join(dir, "not-a-folder");
    await writeFile(path, "x");

    await expect(readAuthState(path)).rejects.toThrow("WHATSAPP_AUTH_DIR is not a folder");
  });
});
