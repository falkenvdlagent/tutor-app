import { readEnv } from "../config.js";
import { unlinkPhone } from "../whatsapp/baileys/link.js";
import { consoleLogger } from "./context.js";

/**
 * Run with the assistant stopped: a running assistant would reconnect and
 * register the device again while this command is logging it out.
 */
async function main(): Promise<void> {
  const env = readEnv();

  await unlinkPhone({
    authDir: env.WHATSAPP_AUTH_DIR,
    logger: consoleLogger,
    write: (line) => process.stdout.write(`${line}\n`),
  });
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "unknown failure";
  process.stderr.write(`unlink failed: ${message}\n`);
  process.exitCode = 1;
});
