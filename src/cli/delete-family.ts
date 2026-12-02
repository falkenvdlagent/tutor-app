import { findParentByPhone, deleteFamily } from "../data/parents.js";
import { openCliContext, consoleLogger } from "./context.js";

/**
 * Deletes one family completely at an operator's request. Usage:
 *   npm run family:delete -- --phone +34600000000
 * The phone never appears in the output.
 */
function readPhone(argv: string[]): string {
  const index = argv.indexOf("--phone");
  const value = index >= 0 ? argv[index + 1] : undefined;
  if (!value || !/^\+[1-9]\d{6,14}$/.test(value)) {
    throw new Error("usage: family:delete -- --phone +34600000000");
  }
  return value;
}

const phone = readPhone(process.argv.slice(2));
const { db } = await openCliContext();
const parent = await findParentByPhone(db, phone);

if (!parent) {
  consoleLogger.info({ event: "family_delete", found: false });
  await db.close();
  process.exit(0);
}

const result = await deleteFamily(db, parent.id);
consoleLogger.info({ event: "family_delete", found: true, removed: result.removed });
await db.close();
