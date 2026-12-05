import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { openPgliteDatabase } from "../src/db/pglite.js";
import { migrate } from "../src/db/migrations.js";
import type { Database } from "../src/db/database.js";
import { BaileysRoute, type BaileysRouteOptions } from "../src/whatsapp/baileys/route.js";
import { deliveryKey } from "../src/data/messages.js";
import { es } from "../src/i18n/es.js";
import type { Settings } from "../src/settings.js";
import { countRows, captureLogger, testSettings, type CapturedLogger } from "./helpers/harness.js";
import {
  HIDDEN_NUMBER_LID,
  PARENT_JID,
  PARENT_PHONE,
  StandInSocket,
  TUTOR_JID,
  TUTOR_PHONE,
  textContent,
  waMessage,
} from "./helpers/baileys.js";

interface Running {
  db: Database;
  socket: StandInSocket;
  logger: CapturedLogger;
  route: BaileysRoute;
  authDir: string;
  connections: () => number;
}

let running: Running | undefined;

afterEach(async () => {
  await running?.route.stop();
  await running?.db.close();
  if (running) await rm(running.authDir, { recursive: true, force: true });
  running = undefined;
});

async function startRoute(
  settings: Partial<Settings> = {},
  options: Partial<BaileysRouteOptions> = {},
  onConnect?: (count: number) => void,
): Promise<Running> {
  const db = await openPgliteDatabase();
  await migrate(db);
  const socket = new StandInSocket();
  const logger = captureLogger();
  const authDir = await mkdtemp(join(tmpdir(), "tutoring-auth-"));
  let connections = 0;
  const route = new BaileysRoute({
    ...options,
    db,
    settings: testSettings({
      mode: "live",
      teacherPhones: [TUTOR_PHONE],
      allowedTestNumbers: [],
      chats: { numbers: [PARENT_PHONE] },
      ...settings,
    }),
    logger,
    authDir,
    openSocket: async () => {
      connections += 1;
      onConnect?.(connections);
      return { socket, saveCreds: async () => undefined };
    },
  });
  await route.start();
  running = { db, socket, logger, route, authDir, connections: () => connections };
  return running;
}

async function textsSent(socket: StandInSocket): Promise<string[]> {
  return socket.sent.map((message) => message.text);
}

/** Waits for a condition the route reaches on its own, without a fixed sleep. */
async function until(check: () => Promise<boolean>, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error("the route never reached the expected state");
}

describe("the linked-device route", () => {
  it("answers a listed family with the choices spelled out as numbers", async () => {
    const { socket, route, db } = await startRoute();
    socket.open();
    await route.whenIdle();

    socket.notify(waMessage({ id: "m1", content: textContent("hola") }));
    await route.whenIdle();

    expect(socket.sent).toHaveLength(1);
    expect(socket.sent[0]?.jid).toBe(PARENT_JID);
    expect(socket.sent[0]?.text).toBe(
      es.numberedChoices("¡Hola! Soy el asistente de las clases de Clases de Prueba. ¿Qué quieres hacer?", [
        "Horarios",
        "Tarifas",
        "Inscribir",
      ]),
    );
    expect(await countRows(db, "message_log")).toBe(2);
  });

  it("leaves a chat outside the captain's list untouched and unlogged", async () => {
    const { socket, route, db } = await startRoute();

    socket.notify(
      waMessage({ id: "m2", chatJid: "34600777888@s.whatsapp.net", content: textContent("hola") }),
    );
    await route.whenIdle();

    expect(socket.sent).toHaveLength(0);
    expect(await countRows(db, "message_log")).toBe(0);
    expect(await countRows(db, "parent")).toBe(0);
    expect(running?.logger.lines.join("\n")).not.toContain("600777888");
    expect(running?.logger.lines.join("\n")).toContain("chat_not_served");
  });

  it("resolves a hidden-number chat to its phone before deciding", async () => {
    const { socket, route } = await startRoute();
    socket.lidMapping.set(HIDDEN_NUMBER_LID, PARENT_JID);
    socket.open();
    await route.whenIdle();

    socket.notify(waMessage({ id: "m3", chatJid: HIDDEN_NUMBER_LID, content: textContent("horarios") }));
    await route.whenIdle();

    expect(await textsSent(socket)).toEqual([es.hours(testSettings().hours)]);
  });

  it("goes quiet in a chat once the tutor writes in it, and speaks again after twelve hours", async () => {
    const { socket, route, db } = await startRoute();
    socket.open();
    await route.whenIdle();

    socket.notify(waMessage({ id: "t1", content: textContent("te llamo yo"), fromMe: true }));
    await route.whenIdle();

    const tutorRows = await db.query<{ kind: string; text: string | null }>(
      "select kind, text from message_log where kind = 'tutor'",
    );
    expect(tutorRows.rows).toEqual([{ kind: "tutor", text: null }]);

    socket.notify(waMessage({ id: "m4", content: textContent("hola") }));
    await route.whenIdle();

    expect(socket.sent).toHaveLength(0);
    expect(await countRows(db, "message_log")).toBe(2);

    await db.query("update message_log set created_at = now() - interval '13 hours' where kind = 'tutor'");
    socket.notify(waMessage({ id: "m5", content: textContent("horarios") }));
    await route.whenIdle();

    expect(socket.sent).toHaveLength(1);
    expect(socket.sent[0]?.text).toBe(es.hours(testSettings().hours));
  });

  it("does not mistake the assistant's own reply for the tutor typing", async () => {
    const { socket, route } = await startRoute();
    socket.open();
    await route.whenIdle();

    socket.notify(waMessage({ id: "m6", content: textContent("hola") }));
    await route.whenIdle();
    const sentId = socket.sent[0]?.id ?? "";
    expect(sentId).not.toBe("");

    socket.notify(waMessage({ id: sentId, content: textContent("..."), fromMe: true }));
    await route.whenIdle();

    socket.notify(waMessage({ id: "m7", content: textContent("horarios") }));
    await route.whenIdle();

    expect(socket.sent).toHaveLength(2);
    expect(socket.sent[1]?.text).toBe(es.hours(testSettings().hours));
  });

  it("sends LISTO from the tutor's own chat into the teacher flow", async () => {
    const { socket, route } = await startRoute();
    socket.open();
    await route.whenIdle();

    socket.notify(waMessage({ id: "t2", chatJid: TUTOR_JID, content: textContent("apunta el lunes"), fromMe: true }));
    await route.whenIdle();
    expect(socket.sent).toHaveLength(0);

    socket.notify(waMessage({ id: "t3", chatJid: TUTOR_JID, content: textContent("LISTO"), fromMe: true }));
    await route.whenIdle();

    expect(await textsSent(socket)).toEqual([es.teacherNothingPending]);
  });

  it("replays a delivery left unfinished when the link opens, and only within the last day", async () => {
    const { socket, route, db } = await startRoute();

    const insertClaim = async (id: string, ageHours: number): Promise<void> => {
      await db.query(
        "insert into message_log (id, direction, contact_phone, whatsapp_message_id, kind, text, created_at) values ($1, 'in', $2, $3, 'text', 'hola', now() - make_interval(hours => $4))",
        [randomUUID(), PARENT_PHONE, id, ageHours],
      );
      await db.query("insert into processed_message (message_key) values ($1)", [deliveryKey(id)]);
    };
    await insertClaim("unfinished-recent", 1);
    await insertClaim("unfinished-stale", 25);
    // Answered already: a finished delivery must never be replayed.
    await insertClaim("answered-earlier", 2);
    await db.query("update processed_message set processed_at = now() where message_key = $1", [
      deliveryKey("answered-earlier"),
    ]);

    socket.open();
    await route.whenIdle();

    expect(socket.sent).toHaveLength(1);
    expect(running?.logger.lines.join("\n")).toContain("deliveries_replayed");
  });

  it("fails a send when the link has not opened within its wait", async () => {
    const { route } = await startRoute({}, { sendTimeoutMs: 30 });

    await expect(route.sender.sendText(PARENT_PHONE, "hola")).rejects.toThrow(
      "the WhatsApp link did not open in time",
    );
  });

  it("lets a reply wait inside a handler for a link that reopens", async () => {
    const { socket, route, db } = await startRoute({}, { sendTimeoutMs: 5000, reconnectInitialMs: 60_000 });
    socket.open();
    await route.whenIdle();

    socket.close(500);
    socket.notify(waMessage({ id: "m10", content: textContent("hola") }));
    // The handler is mid-reply when the link comes back: the open must reach
    // the waiting send, not queue behind the handler that is waiting for it.
    await until(async () => (await countRows(db, "message_log")) === 1);
    socket.open();
    await route.whenIdle();

    expect(socket.sent).toHaveLength(1);
    expect(socket.sent[0]?.jid).toBe(PARENT_JID);
    // The waiting handler itself answered: a reply produced by the replay on
    // open would mean the send timed out and the test proves nothing.
    const lines = running?.logger.lines.join("\n") ?? "";
    expect(lines).not.toContain("deliveries_replayed");
    expect(lines).not.toContain("delivery_retried");
  });

  it("measures the tutor's quiet window from when they wrote, not from the batch's arrival", async () => {
    const { socket, route } = await startRoute();
    socket.open();
    await route.whenIdle();

    const nowSeconds = Math.floor(Date.now() / 1000);
    socket.offline(
      waMessage({ id: "t12", content: textContent("te llamo yo"), fromMe: true, timestamp: nowSeconds - 13 * 3600 }),
      // Half an hour after the tutor wrote: inside the twelve hours, so stored and not answered.
      waMessage({ id: "m12", content: textContent("horarios"), timestamp: nowSeconds - 12 * 3600 - 1800 }),
      // Long after the tutor's last word: the window is over and the family gets an answer.
      waMessage({ id: "m13", content: textContent("horarios"), timestamp: nowSeconds - 30 * 60 }),
    );
    await route.whenIdle();

    expect(await textsSent(socket)).toHaveLength(1);
  });

  it("wipes the session and reports unhealthy when WhatsApp logs the device out", async () => {
    const { socket, route, authDir } = await startRoute();
    await writeFile(join(authDir, "creds.json"), "{}");
    socket.open();
    await route.whenIdle();

    socket.close(401);
    await route.whenIdle();

    expect(await readdir(authDir)).toEqual([]);
    expect(route.health()).toEqual({ ok: false, reason: "logged-out" });
    expect(socket.ended).toBe(true);
  });

  it("stops reconnecting when another session takes the link over", async () => {
    const { socket, route } = await startRoute({}, { reconnectInitialMs: 1 });

    socket.open();
    await route.whenIdle();
    socket.close(440);
    await route.whenIdle();

    expect(route.health()).toEqual({ ok: false, reason: "connection-replaced" });
  });

  it("reconnects after an ordinary drop and turns unhealthy once it is down for five minutes", async () => {
    let clock = new Date("2026-12-04T18:00:00Z");
    let reconnected: () => void = () => undefined;
    const reconnectHappened = new Promise<void>((resolve) => {
      reconnected = resolve;
    });

    const { socket, route, connections: connectionCount } = await startRoute(
      {},
      { now: () => clock, reconnectInitialMs: 1, reconnectMaxMs: 2, downAlertMs: 5 * 60 * 1000 },
      (count) => {
        if (count === 2) reconnected();
      },
    );

    socket.open();
    await route.whenIdle();
    expect(route.health()).toEqual({ ok: true });

    socket.close(500);
    await reconnectHappened;
    expect(connectionCount()).toBe(2);
    expect(route.health()).toEqual({ ok: true });

    clock = new Date(clock.getTime() + 6 * 60 * 1000);
    expect(route.health()).toEqual({ ok: false, reason: "link-down" });
  });

  it("sends the teacher the summary as plain text at once, though a template is configured", async () => {
    const { socket, route } = await startRoute({
      teacherPhones: [TUTOR_PHONE],
      teacherTemplate: { name: "resumen_consulta", language: "es" },
    });
    socket.open();
    await route.whenIdle();

    for (const [index, answer] of ["inscribir", "Marta García", "Lucas", "3.º de ESO", "Matemáticas", "martes por la tarde", "1"].entries()) {
      socket.notify(waMessage({ id: `s${index}`, content: textContent(answer) }));
    }
    await route.whenIdle();

    const toTutor = socket.sent.filter((message) => message.jid === TUTOR_JID);
    expect(toTutor).toHaveLength(1);
    expect(toTutor[0]?.text).toContain("Nueva consulta");
    expect(toTutor[0]?.text).toContain("Consentimiento: sí");
    const rows = await running?.db.query<{ status: string }>("select status from teacher_notification");
    expect(rows?.rows).toEqual([{ status: "sent" }]);
  });

  it("answers a message that reached WhatsApp while the link was down", async () => {
    const { socket, route, db } = await startRoute();
    socket.open();
    await route.whenIdle();

    socket.offline(waMessage({ id: "o1", content: textContent("hola") }));
    await route.whenIdle();

    expect(await textsSent(socket)).toHaveLength(1);
    expect(await countRows(db, "message_log")).toBe(2);
  });

  it("lets the tutor's own message in the same batch silence the chat", async () => {
    const { socket, route, db } = await startRoute();
    socket.open();
    await route.whenIdle();

    socket.offline(
      waMessage({ id: "m11", content: textContent("hola") }),
      waMessage({ id: "t11", content: textContent("te llamo yo"), fromMe: true }),
    );
    await route.whenIdle();

    expect(socket.sent).toHaveLength(0);
    const tutorRows = await db.query<{ kind: string }>("select kind from message_log where kind = 'tutor'");
    expect(tutorRows.rows).toEqual([{ kind: "tutor" }]);
  });

  it("answers the unsupported reply when a family sends a photo", async () => {
    const { socket, route } = await startRoute();
    socket.open();
    await route.whenIdle();
    // A first contact gets the menu whatever it sends; a family already in the
    // conversation gets the unsupported answer.
    socket.notify(waMessage({ id: "m8a", content: textContent("hola") }));
    await route.whenIdle();
    socket.sent.length = 0;

    socket.notify(waMessage({ id: "m8", content: { imageMessage: { mimetype: "image/jpeg" } } }));
    await route.whenIdle();

    const sent = await textsSent(socket);
    expect(sent[0]).toBe(es.unsupportedType);
  });
});
