import type { Database } from "../db/database.js";
import type { Settings } from "../settings.js";
import { deleteFamily, listLeftWithoutChoice } from "../data/parents.js";
import type { SafeLogger } from "../conversation/engine.js";

export interface PurgeDeps {
  db: Database;
  settings: Settings;
  logger: SafeLogger;
  now?: () => Date;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Deletes every family that left and never answered. Silence is not a clear
 * yes to keeping a child's data, so the default is deletion.
 */
export async function purgeLeftFamilies(deps: PurgeDeps): Promise<number> {
  const now = deps.now?.() ?? new Date();
  const cutoff = new Date(now.getTime() - deps.settings.leaveChoiceDays * DAY_MS);
  const stale = await listLeftWithoutChoice(deps.db, cutoff);

  let deleted = 0;
  for (const parent of stale) {
    const result = await deleteFamily(deps.db, parent.id);
    if (result.removed) deleted += 1;
  }

  deps.logger.info({ event: "left_families_purged", count: deleted }, "purged families that left without a choice");
  return deleted;
}
