import { openCliContext, consoleLogger } from "./context.js";
import { purgeLeftFamilies } from "../jobs/purge.js";

const { db, settings } = await openCliContext();
const deleted = await purgeLeftFamilies({ db, settings, logger: consoleLogger });
await db.close();
consoleLogger.info({ event: "purge_finished", deleted });
