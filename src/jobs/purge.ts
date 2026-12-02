import type { Database } from "../db/database.js";
import type { Settings } from "../settings.js";
import { deleteFamily, listLeftWithoutChoice } from "../data/parents.js";
import { pruneDeliveryLedger } from "../data/messages.js";
import type { SafeLogger } from "../conversation/engine.js";

export interface PurgeDeps {
  db: Database;
  settings: Settings;
  logger: SafeLogger;
  now?: () => Date;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Meta retries a failed webhook delivery for up to 7 days and no longer. */
const RETRY_WINDOW_DAYS = 7;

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

  const pruned = await pruneDeliveryLedger(deps.db, new Date(now.getTime() - RETRY_WINDOW_DAYS * DAY_MS));

  deps.logger.info(
    { event: "left_families_purged", count: deleted, ledgerPruned: pruned },
    "purged families that left without a choice",
  );
  return deleted;
}
