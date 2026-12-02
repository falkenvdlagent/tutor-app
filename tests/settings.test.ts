import { describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadSettings, SettingsError } from "../src/settings.js";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));

describe("settings file", () => {
  it("loads the shipped Spanish settings the teacher edits", async () => {
    const settings = await loadSettings(join(repositoryRoot, "settings", "assistant.es.json"));

    expect(settings.mode).toBe("test");
    expect(settings.hours.length).toBeGreaterThan(0);
    expect(settings.rates.length).toBeGreaterThan(0);
    expect(settings.privacyNotice).toContain("datos");
    expect(settings.privacyNoticeVersion).toBeTruthy();
    expect(settings.teacherPhones.length).toBeGreaterThan(0);
  });

  it("refuses a phone number that is not international", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tutoring-settings-"));
    const path = join(dir, "assistant.es.json");
    await writeFile(
      path,
      JSON.stringify({
        mode: "test",
        businessName: "Clases",
        hours: ["Lunes"],
        rates: [{ label: "ESO", detail: "15 €" }],
        teacherPhones: ["600111222"],
        allowedTestNumbers: [],
        leaveChoiceDays: 30,
        privacyNoticeVersion: "v1",
        privacyNotice: "Aviso",
        teacherTemplate: null,
      }),
    );

    await expect(loadSettings(path)).rejects.toBeInstanceOf(SettingsError);
    await rm(dir, { recursive: true, force: true });
  });
});
