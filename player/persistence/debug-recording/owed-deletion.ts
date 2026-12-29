import { textSha256 } from "../../../src/text-hash.js";
import { isRecord } from "../../../src/values/records.js";
import {
  inRecordingHead,
  inScriptOrder,
  type RecordingEnvironment,
  removeUnheld,
  scriptNames,
} from "./recording-database.js";

/**
 * long-comment -- invariant: the owed deletion's whole contract, which 78857 on #5800 asks for in one place.
 *
 * A hosted Clear's owed deletion of its script's debug recordings (#5456: 78857 on #5800, 79223 F1):
 *
 * - Owed: the script's recordings listed under its recording order just before Clear `clearId` is sent, each marked
 *   with a row of that id in its own database, on disk first. A later recording has none and is never touched. A
 *   listing or row the browser cannot make sends no Clear. The parent marks the Clear in its commit (`deletion.owed`).
 * - Done: once one whole listing finds no recording with a row of that id; deleting a recording deletes its row. The
 *   frame then lowers the parent's mark (`deletion.done`). A recording held, a deletion blocked or failed, or a listing
 *   or read that failed leaves it owed; a retry adds no row.
 * - A Clear declined or refused takes its rows down. One whose answer was lost leaves rows no mark names until a later
 *   frame lifetime of the Tease, which opens only once the earlier one's writes settled (#5772), deletes recordings:
 *   it takes down each row of a Clear the parent does not mark and that lifetime has not sent.
 */

/** The key part of a membership row in a recording's head store; the Clear's id follows. */
const ROW = "owed:";

/** A Clear's marks on the script's recordings: how many, the digest of their names, and their removal. */
export interface MarkedRecordings {
  readonly recordings: number;
  readonly listDigest: string;
  /** Takes the marks down: the Clear did not commit. */
  withdraw(): Promise<void>;
}

/** A Clear that marked no recording. */
export const NONE_MARKED: MarkedRecordings = {
  recordings: 0,
  listDigest: textSha256("[]"),
  withdraw: async () => {},
};

/**
 * Whether a page without a recording environment may still have recordings it cannot list: a secure page with IndexedDB,
 * whose Web Locks or digest are missing now, where another page of this origin made them. It then sends no Clear and
 * lowers no debt; elsewhere none can exist.
 */
export function recordingsUnlisted(): boolean {
  return globalThis.indexedDB !== undefined && globalThis.isSecureContext === true;
}

/**
 * Marks each recording of the script `scope` with Clear `clearId` at `savedRevision`, those `known` names of them
 * included, under the script's recording order; resolves once each row is on disk. Throws where the browser could not
 * list them or a row could not be written, its rows written so far taken down: no Clear is sent that owes what it did
 * not mark.
 */
export async function markRecordings(
  env: RecordingEnvironment,
  scope: string,
  clearId: string,
  savedRevision: number,
  known: Iterable<string>,
): Promise<MarkedRecordings> {
  if (typeof env.factory.databases !== "function")
    throw new Error("This browser cannot list the script's recordings.");
  const names = await scriptNames(env, scope);
  return inScriptOrder(env, names, async () => {
    const listed = (await env.factory.databases()).map(({ name }) => name);
    const owed = [...new Set([...listed, ...known])]
      .filter((name): name is string => name?.startsWith(names) === true)
      .sort();
    const marked: string[] = [];
    const withdraw = () => unmark(env, marked, clearId);
    try {
      for (const name of owed) {
        const row = { clearId, savedRevision, name };
        // One gone meanwhile owes nothing.
        if (
          (await inRecordingHead(env.factory, name, "readwrite", (store) =>
            store.put(row, ROW + clearId),
          )) !== null
        )
          marked.push(name);
      }
    } catch (error) {
      await withdraw().catch(() => {});
      throw error;
    }
    return { recordings: marked.length, listDigest: textSha256(JSON.stringify(marked)), withdraw };
  });
}

/** Takes the rows of the Clears `clearIds` down from the recordings `names`; one gone already has none. */
async function unmark(env: RecordingEnvironment, names: readonly string[], ...clearIds: string[]) {
  for (const name of names)
    await inRecordingHead(env.factory, name, "readwrite", (store) => {
      for (const clearId of clearIds) store.delete(ROW + clearId);
      return null;
    });
}

/**
 * Deletes each recording of the script `scope` with a row of one of `clearIds`, after `release` let this page's hold of
 * it go, rechecking its row under its lock; resolves those of `clearIds` none of whose recordings is left. Where the
 * listing or a recording's read failed, none. A row of a Clear neither in `clearIds` nor `pending` (sent by this frame
 * lifetime and not refused) is taken down, its recording kept.
 */
export async function settleOwed(
  env: RecordingEnvironment,
  scope: string,
  clearIds: readonly string[],
  release: (name: string) => Promise<void>,
  pending: ReadonlySet<string> = new Set(),
): Promise<ReadonlySet<string>> {
  const outstanding = new Set(clearIds);
  if (typeof env.factory.databases !== "function") return new Set();
  const names = await scriptNames(env, scope);
  const listed = await env.factory.databases().catch(() => null);
  if (listed === null) return new Set();
  const left = new Set<string>();
  for (const { name } of listed) {
    if (name === undefined || !name.startsWith(names)) continue;
    const rows = await rowsOf(env, name).catch(() => null);
    if (rows === null) return new Set();
    const inert = rows.filter((clearId) => !outstanding.has(clearId) && !pending.has(clearId));
    if (inert.length > 0) await unmark(env, [name], ...inert).catch(() => {});
    const owing = rows.filter((clearId) => outstanding.has(clearId));
    if (owing.length === 0) continue;
    await release(name);
    const gone = await removeUnheld(env, name, async () =>
      (await rowsOf(env, name)).some((clearId) => outstanding.has(clearId)),
    );
    if (!gone) for (const clearId of owing) left.add(clearId);
  }
  return new Set([...outstanding].filter((clearId) => !left.has(clearId)));
}

/** The Clears that marked recording `name`; none where it is gone. Its rows are external data. */
async function rowsOf(env: RecordingEnvironment, name: string): Promise<readonly string[]> {
  // The head store holds the recording's head, its journal's end and these rows: few.
  const read = await inRecordingHead(env.factory, name, "readonly", (store) => store.getAll());
  return (read?.result ?? []).flatMap((row: unknown) =>
    isRecord(row) && typeof row["clearId"] === "string" && row["name"] === name
      ? [row["clearId"]]
      : [],
  );
}
