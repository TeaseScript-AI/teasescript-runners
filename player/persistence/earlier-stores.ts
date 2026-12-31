// What a build before the saved values lay in the kept sessions' database (#7789) kept for the direct page beside it:
// the photos and files saved values name, and the values, in local storage. The scripts' names stay (`saved-data.ts`).
const EARLIER_MEDIA = "teasescript-captured-media";
const EARLIER_VALUES = /^player-storage(?:-head|-generation|-import)?:/u;

/**
 * Removes the earlier build's stores, which nothing reads any more, at each opening of the direct page's own: such a
 * build served again may have filled them since. Nothing waits for it, and what the browser refuses is asked again at
 * the next opening; a tab of that build closes its connection when asked, so that it does not hold the removal up.
 */
export function removeEarlierStores(storage: Pick<Storage, "removeItem"> | undefined): void {
  try {
    indexedDB.deleteDatabase(EARLIER_MEDIA);
  } catch {
    // Without IndexedDB, or refused.
  }
  try {
    for (const name of Object.keys(storage ?? {}))
      if (EARLIER_VALUES.test(name)) storage?.removeItem(name);
  } catch {
    // Refused, as where the browser denies local storage.
  }
}
