import { afterEach, describe, expect, it } from "vitest";
import {
  OTHER_PARENT_PHONE,
  PARENT_PHONE,
  countRows,
  createHarness,
  type Harness,
} from "./helpers/harness.js";
import { es, buttonLabels } from "../src/i18n/es.js";
import { buttonIds } from "../src/conversation/buttons.js";

let harness: Harness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

describe("welcome menu", () => {
  it("answers an allow-listed number with the Spanish welcome and three buttons", async () => {
    harness = await createHarness();
    expect(await harness.deliver({ from: PARENT_PHONE, body: "hola" })).toBe(200);

    const reply = harness.sender.lastTo(PARENT_PHONE);
    expect(reply?.kind).toBe("buttons");
    expect(reply?.text).toBe(es.welcome(harness.settings.businessName));
    expect(reply?.buttons).toEqual([
      { id: buttonIds.menuHours, title: buttonLabels.hours },
      { id: buttonIds.menuRates, title: buttonLabels.rates },
      { id: buttonIds.menuEnrol, title: buttonLabels.enrol },
    ]);
  });

  it("does not answer or store a number outside the test allow-list", async () => {
    harness = await createHarness();
    expect(await harness.deliver({ from: "+34600999000", body: "hola" })).toBe(200);

    expect(harness.sender.sent).toHaveLength(0);
    expect(await countRows(harness.db, "parent")).toBe(0);
    expect(await countRows(harness.db, "message_log")).toBe(0);
  });

  it("answers every allowed parent when the settings switch to live mode", async () => {
    harness = await createHarness({ mode: "live" });
    expect(await harness.deliver({ from: "+34600999000", body: "hola" })).toBe(200);

    expect(harness.sender.lastTo("+34600999000")?.kind).toBe("buttons");
  });
});

describe("hours and rates", () => {
  it("sends the hours from the settings file", async () => {
    harness = await createHarness();
    await harness.deliver({ from: PARENT_PHONE, body: "hola" });
    await harness.deliver({ from: PARENT_PHONE, body: "", buttonId: buttonIds.menuHours });

    expect(harness.sender.lastTo(PARENT_PHONE)?.text).toBe(es.hours(harness.settings.hours));
    for (const line of harness.settings.hours) {
      expect(harness.sender.lastTo(PARENT_PHONE)?.text).toContain(line);
    }
  });

  it("sends the rates from the settings file for a typed word too", async () => {
    harness = await createHarness();
    await harness.deliver({ from: PARENT_PHONE, body: "Tarifas" });

    const text = harness.sender.lastTo(PARENT_PHONE)?.text ?? "";
    for (const rate of harness.settings.rates) {
      expect(text).toContain(rate.label);
      expect(text).toContain(rate.detail);
    }
  });

  it("uses the teacher's edited values, not values baked into the code", async () => {
    harness = await createHarness({
      hours: ["Solo los martes, de 18:00 a 19:00"],
      rates: [{ label: "Clase suelta", detail: "20 €" }],
    });
    await harness.deliver({ from: PARENT_PHONE, body: "horarios" });
    await harness.deliver({ from: PARENT_PHONE, body: "tarifas" });

    expect(harness.sender.sentTo(PARENT_PHONE)[0]?.text).toContain("Solo los martes");
    expect(harness.sender.sentTo(PARENT_PHONE)[1]?.text).toContain("Clase suelta");
  });
});

describe("unknown messages", () => {
  it("answers unknown text with the Spanish fallback and the menu again", async () => {
    harness = await createHarness();
    await harness.deliver({ from: PARENT_PHONE, body: "hola" });
    await harness.deliver({ from: PARENT_PHONE, body: "¿me pones un café?" });

    const [fallback, menu] = harness.sender.sentTo(PARENT_PHONE).slice(1);
    expect(fallback?.text).toBe(es.fallback);
    expect(menu?.text).toBe(es.welcome(harness.settings.businessName));
    expect(menu?.buttons).toHaveLength(3);
  });

  it("answers an unsupported message type with the Spanish notice and the menu", async () => {
    harness = await createHarness();
    await harness.deliver({ from: PARENT_PHONE, body: "hola" });
    await harness.deliver({ from: PARENT_PHONE, type: "image" });

    const [notice, menu] = harness.sender.sentTo(PARENT_PHONE).slice(1);
    expect(notice?.text).toBe(es.unsupportedType);
    expect(menu?.buttons).toHaveLength(3);
  });

  it("answers another allow-listed parent independently", async () => {
    harness = await createHarness();
    await harness.deliver({ from: PARENT_PHONE, body: "hola" });
    await harness.deliver({ from: OTHER_PARENT_PHONE, body: "hola" });

    expect(harness.sender.sentTo(PARENT_PHONE)).toHaveLength(1);
    expect(harness.sender.sentTo(OTHER_PARENT_PHONE)).toHaveLength(1);
  });
});
