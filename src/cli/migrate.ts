import { openCliContext, consoleLogger } from "./context.js";

const { db } = await openCliContext();
await db.close();
consoleLogger.info({ event: "migrations_applied" });
