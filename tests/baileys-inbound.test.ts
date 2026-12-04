import { describe, expect, it } from "vitest";
import { mapInbound } from "../src/whatsapp/baileys/inbound.js";
import {
  HIDDEN_NUMBER_LID,
  PARENT_JID,
  TUTOR_PHONE,
  editContent,
  extendedTextContent,
  imageContent,
  reactionContent,
  textContent,
  waMessage,
} from "./helpers/baileys.js";

const now = new Date("2026-12-04T18:00:00Z");
const noMapping = async (): Promise<string | null> => null;
const nowSeconds = Math.floor(now.getTime() / 1000);

describe("Baileys inbound", () => {
  it("turns a plain text message into the engine's event with an E.164 number", async () => {
    // The captain's rule is about numbers, and WhatsApp delivers a chat jid.
    const mapped = await mapInbound(
      waMessage({ id: "abc", content: textContent("horarios"), timestamp: nowSeconds }),
      noMapping,
      now,
    );

    expect(mapped).toEqual({
      mapped: {
        whatsappMessageId: "abc",
        from: "+34600555666",
        timestamp: String(nowSeconds),
        kind: "text",
        text: "horarios",
        buttonId: null,
        unsupportedType: null,
      },
    });
  });

  it("reads the text of an extended text message, links and replies included", async () => {
    const mapped = await mapInbound(
      waMessage({ content: extendedTextContent("Inscribir"), timestamp: nowSeconds }),
      noMapping,
      now,
    );

    expect(mapped).toMatchObject({ mapped: { kind: "text", text: "Inscribir" } });
  });

  it("unwraps a message inside a view-once or ephemeral envelope", async () => {
    const wrapped = waMessage({
      content: { viewOnceMessage: { message: { conversation: "tarifas" } } },
      timestamp: nowSeconds,
    });

    const mapped = await mapInbound(wrapped, noMapping, now);

    expect(mapped).toMatchObject({ mapped: { kind: "text", text: "tarifas" } });
  });

  it("answers a photo or a voice note as unsupported instead of ignoring it", async () => {
    const mapped = await mapInbound(waMessage({ content: imageContent(), timestamp: nowSeconds }), noMapping, now);

    expect(mapped).toMatchObject({ mapped: { kind: "unsupported", text: null, unsupportedType: "imageMessage" } });
  });

  it("ignores a reaction and an edit silently", async () => {
    const reaction = await mapInbound(waMessage({ content: reactionContent() }), noMapping, now);
    const edit = await mapInbound(waMessage({ content: editContent() }), noMapping, now);

    expect(reaction).toEqual({ skipped: "reaction-or-edit" });
    expect(edit).toEqual({ skipped: "reaction-or-edit" });
  });

  it("leaves groups, status updates and channels alone", async () => {
    const group = await mapInbound(waMessage({ chatJid: "120363000000000001@g.us", content: textContent("hola") }), noMapping, now);
    const status = await mapInbound(
      waMessage({ chatJid: "status@broadcast", content: textContent("hola") }),
      noMapping,
      now,
    );
    const channel = await mapInbound(
      waMessage({ chatJid: "1234567890@newsletter", content: textContent("hola") }),
      noMapping,
      now,
    );

    expect(group).toEqual({ skipped: "not-a-user-chat" });
    expect(status).toEqual({ skipped: "not-a-user-chat" });
    expect(channel).toEqual({ skipped: "not-a-user-chat" });
  });

  it("takes the number from the phone id that travels beside a hidden-number chat", async () => {
    const mapped = await mapInbound(
      waMessage({ chatJid: HIDDEN_NUMBER_LID, remoteJidAlt: PARENT_JID, content: textContent("hola"), timestamp: nowSeconds }),
      noMapping,
      now,
    );

    expect(mapped).toMatchObject({ mapped: { from: "+34600555666" } });
  });

  it("falls back to the stored LID mapping when the chat is a hidden number", async () => {
    const mapped = await mapInbound(
      waMessage({ chatJid: HIDDEN_NUMBER_LID, content: textContent("hola"), timestamp: nowSeconds }),
      async (lid) => (lid === HIDDEN_NUMBER_LID ? PARENT_JID : null),
      now,
    );

    expect(mapped).toMatchObject({ mapped: { from: "+34600555666" } });
  });

  it("leaves a hidden-number sender for the tutor when no number can be recovered", async () => {
    const mapped = await mapInbound(
      waMessage({ chatJid: HIDDEN_NUMBER_LID, content: textContent("hola"), timestamp: nowSeconds }),
      noMapping,
      now,
    );

    expect(mapped).toEqual({ skipped: "no-phone-number" });
  });

  it("leaves a message more than a day old for the tutor", async () => {
    const stale = nowSeconds - 25 * 60 * 60;

    const mapped = await mapInbound(
      waMessage({ content: textContent("hola"), timestamp: stale }),
      noMapping,
      now,
    );

    expect(mapped).toEqual({ skipped: "older-than-a-day" });
  });

  it("names the tutor's own number when the message came from their phone", async () => {
    const mapped = await mapInbound(
      waMessage({ chatJid: "34600777888@s.whatsapp.net", content: textContent("LISTO"), timestamp: nowSeconds }),
      noMapping,
      now,
    );

    expect(mapped).toMatchObject({ mapped: { from: "+34600777888" } });
    expect(mapped).not.toMatchObject({ mapped: { from: TUTOR_PHONE } });
  });
});
