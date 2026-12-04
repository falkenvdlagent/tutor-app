import { z } from "zod";

const optionalString = z.preprocess(
  (value) => (value === "" || value === undefined ? undefined : value),
  z.string().min(1).optional(),
);

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().default("0.0.0.0"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  SETTINGS_PATH: z.string().default("./settings/assistant.es.json"),
  DATABASE_URL: z.preprocess(
    (value) => (value === "" || value === undefined ? undefined : value),
    z.string().url().optional(),
  ),
  PGLITE_DIR: optionalString,
  /**
   * The assistant requires this and refuses to start without it: a missing
   * route would silently pick one of two ways to reach families, and the two
   * need different credentials. Operator commands ignore it.
   */
  WHATSAPP_ROUTE: z.enum(["baileys", "cloud-api"]).optional(),
  /** Where the linked device's keys live; compose points it at the named volume. */
  WHATSAPP_AUTH_DIR: z.string().min(1).default("./.data/whatsapp-auth"),
  WHATSAPP_APP_SECRET: optionalString,
  WHATSAPP_VERIFY_TOKEN: optionalString,
  WHATSAPP_ACCESS_TOKEN: optionalString,
  WHATSAPP_PHONE_NUMBER_ID: optionalString,
  WHATSAPP_API_BASE_URL: z.string().url().default("https://graph.facebook.com/v21.0"),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(100_000).default(120),
});

export type Env = z.infer<typeof envSchema>;

export function readEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    throw new Error(`invalid environment: ${issues}`);
  }
  return result.data;
}

export interface WhatsAppCredentials {
  appSecret: string;
  verifyToken: string;
  accessToken: string;
  phoneNumberId: string;
  apiBaseUrl: string;
}

/**
 * The webhook and the sender need this. Missing values are only tolerated when
 * the app runs without WhatsApp, as the local test harness does.
 */
export function readWhatsAppCredentials(env: Env): WhatsAppCredentials | null {
  if (
    !env.WHATSAPP_APP_SECRET ||
    !env.WHATSAPP_VERIFY_TOKEN ||
    !env.WHATSAPP_ACCESS_TOKEN ||
    !env.WHATSAPP_PHONE_NUMBER_ID
  ) {
    return null;
  }
  return {
    appSecret: env.WHATSAPP_APP_SECRET,
    verifyToken: env.WHATSAPP_VERIFY_TOKEN,
    accessToken: env.WHATSAPP_ACCESS_TOKEN,
    phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID,
    apiBaseUrl: env.WHATSAPP_API_BASE_URL,
  };
}
