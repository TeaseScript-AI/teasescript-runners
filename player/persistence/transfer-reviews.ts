import type { RuntimeScriptStorageEntrySnapshot } from "../../src/index.js";
import type { PlayerEvent } from "../runtime/runtime-adapter.js";
import type { SessionTransfer, SessionTransferMedium } from "./session-transfer.js";
import type { CheckedTransferImage, SavedScript, StorageBundle } from "./storage-transfer.js";

// What the Playroom's export and import dialogs (`SavedDataExport.vue`, `SavedDataImport.vue`) show and hand back, from
// the direct Playroom's session host or a hosted Playroom's parent page (`player-data/parent-transfers.ts`).

/** A session to export, and how many references in it name no photo or file this browser holds. */
export interface SessionExport {
  readonly transfer: SessionTransfer;
  readonly missing: number;
}

/** The session's export, with why it cannot be exported (`null` where it can). */
export interface SessionOffer {
  readonly unavailable: string | null;
  readonly read: () => Promise<SessionExport>;
}

/**
 * What the export dialog lists, from one read: the scripts with saved values, and from a hosted parent the session's
 * offer too (the direct Playroom's comes from its session host).
 */
export interface ExportView {
  readonly scripts: readonly SavedScript[];
  readonly session?: SessionOffer;
}

/**
 * A session read for an import (`readTransfer`): its scope, title, saved values, photos and files, and events, while its
 * checkpoint stays under `ticket`, with its restored state in the engine host or the read transfer on the parent's page.
 */
export interface SessionTransferRead {
  readonly ticket: string;
  readonly release: SessionTransfer["release"];
  readonly scope: string;
  readonly name: string | null;
  readonly entries: readonly RuntimeScriptStorageEntrySnapshot[];
  readonly media: readonly SessionTransferMedium[];
  readonly events: readonly PlayerEvent[];
}

/** What an exported file or text holds, as `readTransfer` read it: the saved data of scripts, or a session. */
export type PlayerTransferRead =
  | { readonly kind: "savedData"; readonly bundle: StorageBundle }
  | ({ readonly kind: "session" } & SessionTransferRead);

/** A checked session import, shown before the player confirms it. */
export interface SessionImportReview {
  readonly transfer: SessionTransferRead;
  readonly name: string | null;
  /** How many values the script has saved now, which the import replaces. */
  readonly currentValues: number;
}

/** A checked import and how each script in it changes the saved data, shown before the player confirms it. */
export interface SavedDataImportReview {
  readonly bundle: StorageBundle;
  readonly images: readonly CheckedTransferImage[];
  readonly scripts: readonly SavedDataImportScript[];
}

export interface SavedDataImportScript {
  readonly scope: string;
  readonly name: string | null;
  readonly values: number;
  readonly photos: number;
  /** How many values are saved now; with none, the import adds the script. */
  readonly currentValues: number;
  /** Whether it is the script this Playroom shows, whose session an import ends. */
  readonly shown: boolean;
  /**
   * Whether an earlier confirmation of this review imported it, as a hosted parent's import of several scripts commits
   * each on its own; a later confirmation leaves it as it is.
   */
  readonly imported?: boolean;
}
