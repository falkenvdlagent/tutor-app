import { mkdir, open, readFile, readdir, rename, rm, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { BufferJSON, initAuthCreds, proto, type AuthenticationState, type SignalDataTypeMap, type SignalKeyStore } from "baileys";

/**
 * The linked device's keys are the whole of the tutor's WhatsApp, so this store
 * follows Baileys' multi-file layout (`creds.json` and `<type>-<id>.json`) but
 * writes each file to a temporary one, flushes it to disk and renames it into
 * place. A power cut then leaves either the old file or the new one, never a
 * half-written key that would silently invalidate the link.
 */
export interface AuthStore {
  state: AuthenticationState;
  saveCreds(): Promise<void>;
}

/** Baileys' own naming: a slash or colon would otherwise leave the folder. */
function fileName(file: string): string {
  return file.replace(/\//g, "__").replace(/:/g, "-");
}

/** One write at a time per file: two writes to one path must not interleave. */
const queues = new Map<string, Promise<unknown>>();

function serialise<T>(path: string, work: () => Promise<T>): Promise<T> {
  const previous = queues.get(path) ?? Promise.resolve();
  const next = previous.then(work, work);
  // The queue is forgotten once it drains, so a long-lived assistant does not
  // keep one entry per key it has ever written.
  const settled = next.catch(() => undefined).finally(() => {
    if (queues.get(path) === settled) queues.delete(path);
  });
  queues.set(path, settled);
  return next;
}

async function writeAtomic(path: string, contents: string): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  const handle = await open(temporary, "w", 0o600);
  try {
    await handle.writeFile(contents, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

export async function readAuthState(folder: string): Promise<AuthStore> {
  const info = await stat(folder).catch(() => null);
  if (info && !info.isDirectory()) {
    throw new Error(`WHATSAPP_AUTH_DIR is not a folder: ${folder}`);
  }
  await mkdir(folder, { recursive: true, mode: 0o700 });

  const readData = async (file: string): Promise<unknown> => {
    try {
      const raw = await readFile(join(folder, fileName(file)), "utf8");
      return JSON.parse(raw, BufferJSON.reviver);
    } catch {
      return null;
    }
  };

  const writeData = async (data: unknown, file: string): Promise<void> => {
    const path = join(folder, fileName(file));
    const contents = JSON.stringify(data, BufferJSON.replacer);
    await serialise(path, () => writeAtomic(path, contents));
  };

  const removeData = async (file: string): Promise<void> => {
    const path = join(folder, fileName(file));
    await serialise(path, () => unlink(path).catch(() => undefined));
  };

  const creds = ((await readData("creds.json")) as AuthenticationState["creds"]) ?? initAuthCreds();

  const keys: SignalKeyStore = {
    get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
      const result: { [id: string]: SignalDataTypeMap[T] } = {};
      await Promise.all(
        ids.map(async (id) => {
          let value = await readData(`${type}-${id}.json`);
          if (type === "app-state-sync-key" && value) {
            value = proto.Message.AppStateSyncKeyData.fromObject(value as proto.Message.IAppStateSyncKeyData);
          }
          result[id] = value as SignalDataTypeMap[T];
        }),
      );
      return result;
    },
    set: async (data) => {
      const tasks: Promise<void>[] = [];
      for (const category of Object.keys(data)) {
        const bucket = (data as Record<string, Record<string, unknown>>)[category] ?? {};
        for (const id of Object.keys(bucket)) {
          const value = bucket[id];
          tasks.push(value ? writeData(value, `${category}-${id}.json`) : removeData(`${category}-${id}.json`));
        }
      }
      await Promise.all(tasks);
    },
  };

  return {
    state: { creds, keys },
    saveCreds: () => writeData(creds, "creds.json"),
  };
}

/** True when a link has already been made and its keys are on disk. */
export async function hasSession(folder: string): Promise<boolean> {
  try {
    const creds = JSON.parse(await readFile(join(folder, "creds.json"), "utf8"), BufferJSON.reviver) as {
      registered?: boolean;
      me?: { id?: string };
    };
    return creds.registered === true && Boolean(creds.me?.id);
  } catch {
    return false;
  }
}

/** Empties the folder of the files the store writes, so no key outlives the link. */
export async function wipeSession(folder: string): Promise<void> {
  // Only the store's own files go: WHATSAPP_AUTH_DIR can point at a folder that
  // holds more than these keys, and nothing else in it belongs to the store.
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  await Promise.all(
    entries
      .filter((entry) => entry.isFile() && isStoreFile(entry.name))
      .map((entry) => rm(join(folder, entry.name), { force: true })),
  );
}

/** creds.json, a <type>-<id>.json key file, and the temporary file a write makes beside one. */
function isStoreFile(name: string): boolean {
  return name.endsWith(".json") || /\.json\.[0-9a-f-]+\.tmp$/i.test(name);
}
