import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseInbound } from "../src/whatsapp/inbound.js";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), "utf8"));

describe("inbound payloads", () => {
  it("reads a text message in the shape Meta documents", () => {
    expect(parseInbound(fixture("meta-text-message.json"))).toEqual([
      {
        whatsappMessageId: "wamid.HBgLMzQ2MDA1NTU2NjYVAgARGBI5",
        from: "+34600555666",
        timestamp: "1764670000",
        kind: "text",
        text: "Hola, ¿qué horarios tenéis?",
        buttonId: null,
        unsupportedType: null,
      },
    ]);
  });

  it("reads a reply button press and keeps the button id", () => {
    const [event] = parseInbound({
      entry: [
        {
          changes: [
            {
              value: {
                messages: [
                  {
                    from: "+34600555666",
                    id: "wamid.button.1",
                    timestamp: "1764670001",
                    type: "interactive",
                    interactive: {
                      type: "button_reply",
                      button_reply: { id: "menu_hours", title: "Horarios" },
                    },
                  },
                ],
              },
            },
          ],
        },
      ],
    });

    expect(event).toMatchObject({ kind: "button", buttonId: "menu_hours", text: "Horarios" });
  });

  it("ignores a status callback and keeps an unsupported type readable", () => {
    expect(
      parseInbound({
        entry: [
          {
            changes: [
              {
                value: {
                  statuses: [{ id: "wamid.status", status: "read", timestamp: "1764670002" }],
                },
              },
            ],
          },
        ],
      }),
    ).toEqual([]);

    const [image] = parseInbound({
      entry: [
        {
          changes: [
            {
              value: {
                messages: [{ from: "34600555666", id: "wamid.image", timestamp: "1764670003", type: "image" }],
              },
            },
          ],
        },
      ],
    });
    expect(image).toMatchObject({ kind: "unsupported", unsupportedType: "image", text: null });
  });
});
