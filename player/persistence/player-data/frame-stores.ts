import type { RuntimeScriptStorageEntrySnapshot } from "../../../src/index.js";
import { serializeValidatedRuntimeJson } from "../../../src/canonical-json.js";
import {
  type CapturedMediaRecord,
  type CapturedMediaRepository,
  randomUuid,
} from "../../media/captured-media.js";
import { capturedMediaReferences } from "../../media/captured-media-persistence.js";
import { type MarkedRecordings, NONE_MARKED } from "../debug-recording/owed-deletion.js";
import { capturedMediaReferencesIn, type KeptSessionStore } from "../kept-sessions.js";
import { admittedStorageEntries, type ScriptStorageProvider } from "../script-storage.js";
import type { TransferView } from "./contract.js";
import type { ParentPort } from "./frame-port.js";

/** A whole-store operation the hosted frame does not have: the parent's Settings own them (docs/DATA-AND-API.md). */
class HostedOperationUnavailable extends Error {
  override readonly name = "HostedOperationUnavailable";
}

/** The player declined Clear on the parent's page; nothing changed. */
class ClearDeclined extends Error {
  override readonly name = "ClearDeclined";
}

/**
 * The frame's own recordings a Clear owes the deletion of (`owed-deletion.ts`): `mark` marks them with the Clear's id
 * before it is sent, `settle` deletes those each Clear marked and resolves the Clears whose recordings are all gone,
 * taking down the marks of a Clear neither owed nor `pending`, those this lifetime sent and were not refused.
 */
export interface OwedRecordings {
  mark(clearId: string, savedRevision: number): Promise<MarkedRecordings>;
  settle(clearIds: readonly string[], pending: ReadonlySet<string>): Promise<ReadonlySet<string>>;
}

const NO_RECORDINGS: OwedRecordings = {
  mark: async () => NONE_MARKED,
  settle: async (clearIds) => new Set(clearIds),
};

/** The hosted frame's stores of `scope`, each over the parent's port, and the kept identity of the build it bound. */
export interface HostedStores {
  readonly build: string;
  /** What the player chose in the hallway (`ParentPort.entry`). */
  readonly entry: ParentPort["entry"];
  /** Whether the parent's launch offers Debug (`ParentPort.debug`). */
  readonly debug: boolean;
  readonly keptSessions: KeptSessionStore;
  readonly scriptStorage: ScriptStorageProvider;
  /** The room's saved and kept photos alike: the parent keeps one set of files for each room of a Tease. */
  readonly capturedMedia: CapturedMediaRepository;
  /** Asks the parent to take the player back to the hallway (`ParentPort.exit`). */
  exit(): void;
  /** Asks the parent to go on in the Debug room with a copy of the session (`ParentPort.toDebugRoom`). */
  toDebugRoom(): void;
  /** The room's readiness, the parent's begin and its word on a pinch (`ParentPort`). */
  readonly room: Pick<ParentPort, "prepared" | "onBegin" | "onMagnified">;
  /** The parent's grants of input and their acknowledgment (`ParentPort`). */
  readonly input: Pick<ParentPort, "onGrant" | "granted" | "nextRequestId">;
  /**
   * Runs the deletions committed Clears owe, those the parent still marks: the recordings each marked, its mark taken
   * down once they are all gone (`owed-deletion.ts`); at each open, and after each Clear.
   */
  readonly resumeDeletion: () => Promise<void>;
  /** Opens the parent's export or import dialog over the frame; resolves whether it opened. */
  readonly openTransfer: (kind: "export" | "import", view: TransferView) => Promise<boolean>;
  /** Tells the parent the frame's theme, which its dialogs take. */
  readonly showTheme: (dark: boolean) => Promise<void>;
}

export function hostedStores(
  port: ParentPort,
  scope: string,
  recordings: OwedRecordings = NO_RECORDINGS,
): HostedStores {
  const own = (requested: string) => {
    if (requested !== scope) throw new Error("This frame's parent holds another Tease's data.");
  };
  // The files this lifetime staged, released ones included, that no write of its own selected yet: a keep or saved
  // value that names one carries it (`files`), so that its transaction refuses where it is gone.
  const staged = new Set<string>();
  const carried = (named: () => ReadonlySet<string>) => {
    if (staged.size === 0) return [];
    const names = named();
    return [...staged].filter((reference) => names.has(reference));
  };
  const selected = (files: readonly string[]) => {
    for (const reference of files) staged.delete(reference);
  };
  // The highest kept revision this lifetime read or a receipt of its own showed: an append's base. Only this lifetime
  // writes the Tease while its tab owns it, and receipts may settle out of their order, so the highest is the selected.
  let base: number | null = null;
  const saw = (revision: number) => {
    base = Math.max(base ?? revision, revision);
  };
  const mutate: ParentPort["mutate"] = async (op, payload) => {
    const receipt = await port.mutate(op, payload);
    saw(receipt.keptRevision);
    return receipt;
  };
  const files: CapturedMediaRepository = {
    async get(namespace, reference) {
      own(namespace);
      const { record } = await port.read("media.read", { reference });
      return record === null ? null : { ...record, namespace };
    },
    async add(record: CapturedMediaRecord) {
      own(record.namespace);
      const { namespace: _namespace, ...fields } = record;
      await mutate("media.stage", { record: fields });
      staged.add(record.reference);
    },
    async delete(namespace, reference) {
      own(namespace);
      await mutate("media.release", { reference });
    },
    async listReferences(namespace) {
      own(namespace);
      return (await port.read("values.read", {})).files;
    },
  };
  const keptSessions: KeptSessionStore = {
    async session(requested) {
      own(requested);
      const { selection, keptRevision } = await port.read("session.read", {});
      saw(keptRevision);
      if (selection === null) return null;
      return {
        planJson: selection.identity,
        snapshotJson: selection.save,
        events: selection.events.map(parsed),
        marks: selection.marks,
        ...(selection.recording === null ? {} : { recording: selection.recording }),
      };
    },
    async publish(requested, update, importBase) {
      own(requested);
      // A publish's base comes only from a session import, which the parent's Settings own; an append's `base` on the
      // wire is the kept revision (`keptBase`).
      if (importBase !== undefined)
        throw new HostedOperationUnavailable("Session imports are the parent's.");
      const carriedFiles = carried(() =>
        capturedMediaReferencesIn(update.snapshotJson, update.eventsJson),
      );
      const start = update.replaces !== undefined;
      await mutate("keep", {
        kind: start ? "start" : "append",
        from: update.eventsFrom,
        base: start ? null : keptBase(),
        identity: update.planJson,
        save: update.snapshotJson,
        events: update.eventsJson,
        marks: update.marks,
        recording: update.recording ?? null,
        files: carriedFiles,
      });
      selected(carriedFiles);
    },
    media: files,
    async discard(requested) {
      own(requested);
      await mutate("session.discard", {});
    },
  };
  /** The base of an append, which follows a read or a keep of this lifetime. */
  function keptBase(): number {
    if (base === null) throw new Error("An append follows a read or a keep of the session.");
    return base;
  }
  const scriptStorage: ScriptStorageProvider = {
    scope,
    async load() {
      return storedEntries((await port.read("values.read", {})).entries);
    },
    async write(key, value, others) {
      const carriedFiles =
        value === null ? [] : carried(() => new Set(capturedMediaReferences(value)));
      await mutate("values.write", {
        key,
        value: value === null ? null : serializeValidatedRuntimeJson({ v: 1, value }),
        files: carriedFiles,
        others,
      });
      selected(carriedFiles);
    },
    async move(moves) {
      await mutate("values.move", { moves });
    },
    async replace(_entries: readonly RuntimeScriptStorageEntrySnapshot[]) {
      throw new HostedOperationUnavailable("Replacing every saved value is the parent's.");
    },
    async clear() {
      // The recordings it owes are marked with its id first; the parent asks the player on its own page and commits
      // Clear against the saved revision it is sent at, with its own mark where it owes any. The deletion runs after the
      // answer, so a recording held elsewhere does not hold up Clear (#5423). One not committed takes its marks down.
      const clearId = randomUuid();
      sent.add(clearId);
      // The parent's page is reserved from the first request; a Clear not prepared ends that reservation.
      let prepared: { savedRevision: number; marked: Awaited<ReturnType<typeof recordings.mark>> };
      try {
        const { savedRevision } = await port.read("saved.revision", { clearId });
        prepared = { savedRevision, marked: await recordings.mark(clearId, savedRevision) };
      } catch (error) {
        sent.delete(clearId);
        void port.read("saved.clearDropped", { clearId }).catch(() => {});
        // The parent declined it before its question: nothing changed, as after a question declined.
        if (error instanceof Error && "refusal" in error && error.refusal === "declined")
          throw new ClearDeclined("The player kept the saved data.");
        throw error;
      }
      const { savedRevision, marked } = prepared;
      const { recordings: count, listDigest } = marked;
      try {
        await port.mutate("saved.clear", { savedRevision, recordings: count, listDigest }, clearId);
      } catch (error) {
        sent.delete(clearId);
        void marked.withdraw().catch(() => {});
        if (error instanceof Error && "refusal" in error && error.refusal === "declined")
          throw new ClearDeclined("The player kept the saved data.");
        throw error;
      }
      void resumeDeletion().catch(() => {});
    },
  };
  // The Clears this lifetime sent but those refused: each is owed, or may be yet, whatever list of owed Clears a
  // deletion already running read (`OwedRecordings.settle`).
  const sent = new Set<string>();
  async function resumeDeletion() {
    const { owed } = await port.read("deletion.owed", {});
    // A marked recording held, blocked or failed is not gone: its Clear's mark stays for the next open.
    const done = await recordings.settle(
      owed.map(({ clearId }) => clearId),
      sent,
    );
    for (const { clearId, revision } of owed)
      if (done.has(clearId)) await port.mutate("deletion.done", { clearId, revision });
  }
  const openTransfer = async (kind: "export" | "import", view: TransferView) =>
    (await port.read("transfer.open", { kind, view })).opened;
  const showTheme = async (dark: boolean) => void (await port.read("page.theme", { dark }));
  return {
    build: port.build,
    entry: port.entry,
    debug: port.debug,
    keptSessions,
    scriptStorage,
    capturedMedia: files,
    exit: () => port.exit(),
    toDebugRoom: () => port.toDebugRoom(),
    room: {
      prepared: (outcome) => port.prepared(outcome),
      onBegin: (handler) => port.onBegin(handler),
      onMagnified: (handler) => port.onMagnified(handler),
    },
    input: {
      onGrant: (handler) => port.onGrant(handler),
      granted: (focused) => port.granted(focused),
      nextRequestId: () => port.nextRequestId(),
    },
    resumeDeletion,
    openTransfer,
    showTheme,
  };
}

/**
 * The saved values of the parent's rows, each `[key, '{"v":1,"value":…}']`, as the script reads them; as the browser's
 * local provider, an item it cannot read is left out.
 */
export function storedEntries(
  rows: readonly (readonly [string, string])[],
): readonly RuntimeScriptStorageEntrySnapshot[] {
  const loaded: unknown[] = [];
  for (const [key, text] of rows) {
    const stored = parsed(text);
    if (typeof stored === "object" && stored !== null && "v" in stored && stored.v === 1)
      loaded.push({ key, value: "value" in stored ? stored.value : undefined });
  }
  return admittedStorageEntries(loaded);
}

/** `text` parsed as a JSON object, or `text` itself where it is none: the reader that takes it refuses it. */
function parsed(text: string): object | string {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null ? value : text;
  } catch {
    return text;
  }
}
