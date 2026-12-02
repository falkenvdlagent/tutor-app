import type { ReplyButton, WhatsAppSender } from "./sender.js";

export interface CloudApiConfig {
  apiBaseUrl: string;
  phoneNumberId: string;
  accessToken: string;
  fetchImpl?: typeof fetch;
}

/**
 * Meta's WhatsApp Cloud API. Request shapes follow the documented messages
 * endpoint; the assistant never reads messages from here, only sends.
 */
export class CloudApiSender implements WhatsAppSender {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly config: CloudApiConfig) {
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  async sendText(to: string, text: string): Promise<void> {
    await this.send(to, {
      type: "text",
      text: { preview_url: false, body: text },
    });
  }

  async sendButtons(to: string, body: string, buttons: readonly ReplyButton[]): Promise<void> {
    await this.send(to, {
      type: "interactive",
      interactive: {
        type: "button",
        body: { text: body },
        action: {
          buttons: buttons.map((button) => ({
            type: "reply",
            reply: { id: button.id, title: button.title },
          })),
        },
      },
    });
  }

  async sendTemplate(
    to: string,
    name: string,
    language: string,
    bodyParams: readonly string[],
  ): Promise<void> {
    await this.send(to, {
      type: "template",
      template: {
        name,
        language: { code: language },
        components: [
          {
            type: "body",
            parameters: bodyParams.map((value) => ({ type: "text", text: value })),
          },
        ],
      },
    });
  }

  private async send(to: string, message: Record<string, unknown>): Promise<void> {
    const response = await this.fetchImpl(`${this.config.apiBaseUrl}/${this.config.phoneNumberId}/messages`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.config.accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to,
        ...message,
      }),
    });

    if (!response.ok) {
      // The response body can quote the recipient's number; only the status
      // travels into an error that may be logged.
      throw new Error(`WhatsApp send failed with status ${response.status}`);
    }
  }
}
