import { afterEach, describe, expect, it } from "vitest";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { CloudApiSender } from "../src/whatsapp/cloud-api.js";

interface Recorded {
  url: string;
  method: string;
  authorization: string | undefined;
  contentType: string | undefined;
  body: Record<string, unknown>;
}

let server: Server | undefined;

afterEach(async () => {
  if (server) {
    await new Promise<void>((resolve, reject) => {
      server?.close((error) => (error ? reject(error) : resolve()));
    });
    server = undefined;
  }
});

async function startStandIn(status = 200): Promise<{ baseUrl: string; recorded: Recorded[] }> {
  const recorded: Recorded[] = [];
  server = createServer((request: IncomingMessage, response) => {
    let raw = "";
    request.on("data", (chunk: Buffer) => {
      raw += chunk.toString();
    });
    request.on("end", () => {
      recorded.push({
        url: request.url ?? "",
        method: request.method ?? "",
        authorization: request.headers.authorization,
        contentType: request.headers["content-type"],
        body: JSON.parse(raw) as Record<string, unknown>,
      });
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify({ messages: [{ id: "wamid.outbound" }] }));
    });
  });

  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${address.port}/v21.0`, recorded };
}

describe("Cloud API adapter", () => {
  it("sends text, buttons and templates in the documented shape", async () => {
    const { baseUrl, recorded } = await startStandIn();
    const sender = new CloudApiSender({
      apiBaseUrl: baseUrl,
      phoneNumberId: "123456789",
      accessToken: "test-token",
    });

    await sender.sendText("+34600555666", "Hola");
    await sender.sendButtons("+34600555666", "¿Qué quieres hacer?", [
      { id: "menu_hours", title: "Horarios" },
      { id: "menu_rates", title: "Tarifas" },
      { id: "menu_enrol", title: "Inscribir" },
    ]);
    await sender.sendTemplate("+34600111222", "nueva_consulta_profesor", "es_ES", ["Nueva consulta de Marta"]);

    expect(recorded).toHaveLength(3);
    for (const request of recorded) {
      expect(request.method).toBe("POST");
      expect(request.url).toBe("/v21.0/123456789/messages");
      expect(request.authorization).toBe("Bearer test-token");
      expect(request.contentType).toBe("application/json");
      expect(request.body.messaging_product).toBe("whatsapp");
      expect(request.body.recipient_type).toBe("individual");
    }

    expect(recorded[0]?.body).toMatchObject({
      to: "+34600555666",
      type: "text",
      text: { preview_url: false, body: "Hola" },
    });

    expect(recorded[1]?.body).toMatchObject({
      type: "interactive",
      interactive: {
        type: "button",
        body: { text: "¿Qué quieres hacer?" },
        action: {
          buttons: [
            { type: "reply", reply: { id: "menu_hours", title: "Horarios" } },
            { type: "reply", reply: { id: "menu_rates", title: "Tarifas" } },
            { type: "reply", reply: { id: "menu_enrol", title: "Inscribir" } },
          ],
        },
      },
    });

    expect(recorded[2]?.body).toMatchObject({
      to: "+34600111222",
      type: "template",
      template: {
        name: "nueva_consulta_profesor",
        language: { code: "es_ES" },
        components: [{ type: "body", parameters: [{ type: "text", text: "Nueva consulta de Marta" }] }],
      },
    });
  });

  it("fails without quoting the recipient when Meta refuses the send", async () => {
    const { baseUrl } = await startStandIn(400);
    const sender = new CloudApiSender({
      apiBaseUrl: baseUrl,
      phoneNumberId: "123456789",
      accessToken: "test-token",
    });

    await expect(sender.sendText("+34600555666", "Hola")).rejects.toThrow("status 400");
    await expect(sender.sendText("+34600555666", "Hola")).rejects.not.toThrow("+34600555666");
  });
});
