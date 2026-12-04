import { afterEach, describe, expect, it } from "vitest";
import { PARENT_PHONE, countRows, createHarness, type Harness } from "./helpers/harness.js";
import { es } from "../src/i18n/es.js";

let harness: Harness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const answers = ["Marta García", "Lucas", "3.º de ESO", "Matemáticas", "martes por la tarde"];

async function reachConsent(current: Harness): Promise<void> {
  await current.deliver({ from: PARENT_PHONE, body: "hola" });
  await current.deliver({ from: PARENT_PHONE, body: "Inscribir" });
  for (const answer of answers) {
    await current.deliver({ from: PARENT_PHONE, body: answer });
  }
}

/**
 * On the Cloud API the choices arrive as button taps; the same words are what
 * the linked-device route can only send as numbered text. Both must mean the
 * same button, which is what the captain's rule and the engine's prompts rely
 * on once the buttons are gone.
 */
describe("typed choices", () => {
  it("takes the number of an offered option as that option", async () => {
    harness = await createHarness();
    await harness.deliver({ from: PARENT_PHONE, body: "hola" });

    await harness.deliver({ from: PARENT_PHONE, body: "2" });

    expect(harness.sender.lastTo(PARENT_PHONE)?.text).toBe(es.rates(harness.settings.rates));
  });

  it("takes the whole label, whatever its case, accents or punctuation", async () => {
    harness = await createHarness();
    await harness.deliver({ from: PARENT_PHONE, body: "hola" });

    await harness.deliver({ from: PARENT_PHONE, body: "¡Tarifas!" });

    expect(harness.sender.lastTo(PARENT_PHONE)?.text).toBe(es.rates(harness.settings.rates));
  });

  it("never takes 'no acepto' for 'acepto'", async () => {
    harness = await createHarness();
    await reachConsent(harness);

    await harness.deliver({ from: PARENT_PHONE, body: "No acepto." });

    expect(await countRows(harness.db, "enquiry")).toBe(0);
    const consent = await harness.db.query<{ granted: boolean }>("select granted from consent_event");
    expect(consent.rows).toEqual([{ granted: false }]);
    expect(harness.sender.lastTo(PARENT_PHONE)?.text).toBe(es.consentRefused);
  });

  it("takes an accented, upper-case label on the consent step", async () => {
    harness = await createHarness();
    await reachConsent(harness);

    await harness.deliver({ from: PARENT_PHONE, body: "ACEPTO" });

    expect(await countRows(harness.db, "enquiry")).toBe(1);
    expect(harness.sender.lastTo(PARENT_PHONE)?.text).toBe(es.consentGiven);
  });

  it("repeats the prompt when the answer is only part of a label", async () => {
    harness = await createHarness();
    await reachConsent(harness);

    await harness.deliver({ from: PARENT_PHONE, body: "acep" });

    expect(await countRows(harness.db, "enquiry")).toBe(0);
    expect(harness.sender.lastTo(PARENT_PHONE)?.kind).toBe("buttons");
    expect(harness.sender.lastTo(PARENT_PHONE)?.text).toBe(es.consentPrompt);
  });

  it("takes the number of the leaving choice and deletes everything", async () => {
    harness = await createHarness();
    await harness.deliver({ from: PARENT_PHONE, body: "hola" });
    await harness.deliver({ from: PARENT_PHONE, body: "BAJA" });

    expect(harness.sender.lastTo(PARENT_PHONE)?.kind).toBe("buttons");
    await harness.deliver({ from: PARENT_PHONE, body: "2" });

    expect(harness.sender.lastTo(PARENT_PHONE)?.text).toBe(es.familyDeleted);
    expect(await countRows(harness.db, "parent")).toBe(0);
  });

  it("takes the leaving label written without its accents", async () => {
    harness = await createHarness();
    await harness.deliver({ from: PARENT_PHONE, body: "hola" });
    await harness.deliver({ from: PARENT_PHONE, body: "BAJA" });

    await harness.deliver({ from: PARENT_PHONE, body: "guardar copia" });

    expect(harness.sender.lastTo(PARENT_PHONE)?.text).toBe(es.archiveKept);
    const parent = await harness.db.query<{ status: string }>("select status from parent where phone = $1", [
      PARENT_PHONE,
    ]);
    expect(parent.rows).toEqual([{ status: "archived" }]);
  });
});
