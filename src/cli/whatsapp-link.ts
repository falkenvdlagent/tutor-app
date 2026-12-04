import { readEnv } from "../config.js";
import { linkPhone } from "../whatsapp/baileys/link.js";
import { consoleLogger } from "./context.js";

async function main(): Promise<void> {
  const phone = process.argv[2] ?? "";
  const env = readEnv();

  await linkPhone({
    authDir: env.WHATSAPP_AUTH_DIR,
    phone,
    logger: consoleLogger,
    write: (line) => process.stdout.write(`${line}\n`),
  });
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "unknown failure";
  process.stderr.write(`link failed: ${message}\n`);
  process.exitCode = 1;
});
