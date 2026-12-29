/**
 * The databases Debug's rewind history once spilled snapshots to, named `teasescript-debug-history-` and a UUID. Nothing
 * writes one now: the engine's host keeps no rewind history. A page that ended without deleting its database left it in
 * the browser, with an old session's states; the host's start removes them (`sweepDebugHistories`).
 */
const NAME_PATTERN =
  /^teasescript-debug-history-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

// Resolves once the deletion is done, fails, or is blocked by another page that holds the database open; a blocked
// deletion stays queued in the browser and completes once that page closes its handle.
function deleteDatabase(factory: IDBFactory, name: string): Promise<void> {
  return new Promise((resolve) => {
    const request = factory.deleteDatabase(name);
    request.onsuccess = request.onerror = request.onblocked = () => resolve();
  });
}

/**
 * Deletes the history databases pages left behind. One another open page still holds is deleted once that page closes
 * it. Browsers without `indexedDB.databases()` keep such leftovers.
 */
export async function sweepDebugHistories(
  factory: IDBFactory | undefined = globalThis.indexedDB,
): Promise<void> {
  if (typeof factory?.databases !== "function") return;
  let databases: readonly IDBDatabaseInfo[];
  try {
    databases = await factory.databases();
  } catch {
    return;
  }
  for (const { name } of databases)
    if (name !== undefined && NAME_PATTERN.test(name)) void deleteDatabase(factory, name);
}
