import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openPgliteDatabase } from "../src/db/pglite.js";
import { migrate } from "../src/db/migrations.js";
import { randomUUID } from "node:crypto";

const repositoryRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));

let dataDir: string | undefined;

beforeAll(() => {
  execFileSync(process.execPath, ["node_modules/typescript/bin/tsc", "-p", "tsconfig.json"], {
    cwd: repositoryRoot,
    stdio: "ignore",
  });
});

afterEach(async () => {
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
    dataDir = undefined;
  }
});

function runPurgeScript(settingsPath: string): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolvePromise) => {
    const child = spawn(process.execPath, [join(repositoryRoot, "dist", "cli", "purge-left-families.js")], {
      cwd: repositoryRoot,
      env: {
        ...process.env,
        PGLITE_DIR: dataDir,
        DATABASE_URL: "",
        SETTINGS_PATH: settingsPath,
      },
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("close", (code) => resolvePromise({ code, stderr }));
  });
}

function runDeleteScript(phone: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolvePromise) => {
    const child = spawn(
      process.execPath,
      [join(repositoryRoot, "dist", "cli", "delete-family.js"), "--phone", phone],
      {
        cwd: repositoryRoot,
        env: {
          ...process.env,
          PGLITE_DIR: dataDir,
          DATABASE_URL: "",
          SETTINGS_PATH: join(repositoryRoot, "settings", "assistant.es.json"),
        },
      },
    );

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("close", (code) => resolvePromise({ code, stdout, stderr }));
  });
}

describe("delete-family script", () => {
  it("deletes one family completely and leaves the other untouched", async () => {
    dataDir = await mkdtemp(join(tmpdir(), "tutoring-delete-"));
    const target = "+34600555666";
    const kept = "+34600777888";

    const db = await openPgliteDatabase(dataDir);
    await migrate(db);
    for (const phone of [target, kept]) {
      const parentId = randomUUID();
      await db.query("insert into parent (id, phone, name, status) values ($1, $2, $3, 'active')", [
        parentId,
        phone,
        "Familia de prueba",
      ]);
      const studentId = randomUUID();
      await db.query(
        "insert into student (id, parent_id, first_name, school_year, subjects) values ($1, $2, 'Lucas', '3.º de ESO', 'Matemáticas')",
        [studentId, parentId],
      );
      await db.query("insert into enquiry (id, parent_id, student_id, preferred_times) values ($1, $2, $3, 'martes')", [
        randomUUID(),
        parentId,
        studentId,
      ]);
      await db.query(
        "insert into consent_event (id, parent_id, purpose, granted, wording_version) values ($1, $2, 'enrolment', true, 'v1')",
        [randomUUID(), parentId],
      );
      await db.query(
        "insert into message_log (id, parent_id, direction, contact_phone, kind, text) values ($1, $2, 'in', $3, 'text', 'hola')",
        [randomUUID(), parentId, phone],
      );
    }
    await db.close();

    const result = await runDeleteScript(target);
    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('"removed":true');
    expect(result.stdout).not.toContain(target);

    const reopened = await openPgliteDatabase(dataDir);
    const parents = await reopened.query<{ phone: string }>("select phone from parent");
    expect(parents.rows.map((row) => row.phone)).toEqual([kept]);
    const students = await reopened.query<{ count: number | string }>("select count(*) as count from student");
    expect(Number(students.rows[0]?.count)).toBe(1);
    const messages = await reopened.query<{ count: number | string }>("select count(*) as count from message_log");
    expect(Number(messages.rows[0]?.count)).toBe(1);
    await reopened.close();
  });

  it("refuses the local store in live mode instead of reporting a purge of nothing", async () => {
    dataDir = await mkdtemp(join(tmpdir(), "tutoring-live-"));
    const shipped = JSON.parse(
      await readFile(join(repositoryRoot, "settings", "assistant.es.json"), "utf8"),
    ) as Record<string, unknown>;
    const settingsPath = join(dataDir, "live-settings.json");
    await writeFile(settingsPath, JSON.stringify({ ...shipped, mode: "live" }));

    const result = await runPurgeScript(settingsPath);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("DATABASE_URL is required");
  });
});
