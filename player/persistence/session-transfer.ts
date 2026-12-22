import type { RuntimeScriptStorageEntrySnapshot } from "../../src/index.js";
import type { ReleaseName } from "../../playground/package-catalog.js";
import { MAX_TEXT_LENGTH, serializeValidatedRuntimeJson } from "../../src/canonical-json.js";
import type { CapturedMediaKind, CapturedMediaRecord } from "../media/captured-media.js";
import type { PlayerRuntimeRestorePoint } from "../runtime/runtime-adapter.js";
import {
  readableBy,
  StorageTransferError,
  transferFileName,
  transferTextWithin,
  type StorageBundle,
} from "./storage-transfer.js";
import { base64urlSlices, gzipSupported, jsonFile } from "./transfer-encoding.js";

/** Portable session document and encoding: docs/DATA-AND-API.md#session-transfer. */
export interface SessionTransfer {
  /** The trusted host's storage scope of the script; an import takes it only into the script of this scope. */
  readonly scope: string;
  /** Null leaves the receiving page's build to judge the save. */
  readonly release: ReleaseName | null;
  /** The script's title when the exporting Playroom knew it. */
  readonly name: string | null;
  /**
   * The checkpoint, or a session of generated code's save, and events; read from an export, it is checked when
   * `restoreSessionTransfer` restores it.
   */
  readonly session: PlayerRuntimeRestorePoint;
  /** The script's saved values when the session was exported. */
  readonly entries: readonly RuntimeScriptStorageEntrySnapshot[];
  readonly media: readonly SessionTransferMedium[];
}

/** A photo, recording, or file of the session or its saved values, as the Playroom stores it. */
export interface SessionTransferMedium {
  readonly reference: string;
  readonly kind: CapturedMediaKind;
  readonly type: string;
  readonly width: number | null;
  readonly height: number | null;
  readonly durationMs: number | null;
  readonly bytes: Uint8Array<ArrayBuffer>;
}

/** What a file or text the Playroom exported holds: the saved data of scripts, or a session. */
export type PlayerTransfer =
  | { readonly kind: "savedData"; readonly bundle: StorageBundle }
  | { readonly kind: "session"; readonly session: SessionTransfer };

export const SESSION_TRANSFER_FORMAT = "teasescript-session";
export const SESSION_TRANSFER_VERSION = 2;

export const otherVersion = (cause: unknown) =>
  new StorageTransferError(
    "This session comes from another version of this Tease or of the Playroom, so it can't continue here. Continue it where it was exported.",
    { cause },
  );

export async function sessionTransferMedium(
  record: CapturedMediaRecord,
): Promise<SessionTransferMedium> {
  return {
    reference: record.reference,
    kind: record.kind,
    type: record.mimeType,
    width: record.width ?? null,
    height: record.height ?? null,
    durationMs: record.durationMs ?? null,
    bytes: new Uint8Array(await record.data.arrayBuffer()),
  };
}

/** A medium of an import as a record of `namespace`, the script's scope. */
export function sessionMediumRecord(
  medium: SessionTransferMedium,
  namespace: string,
): CapturedMediaRecord {
  return {
    namespace,
    reference: medium.reference,
    kind: medium.kind,
    mimeType: medium.type,
    size: medium.bytes.length,
    ...(medium.width !== null && { width: medium.width }),
    ...(medium.height !== null && { height: medium.height }),
    ...(medium.durationMs !== null && { durationMs: medium.durationMs }),
    data: new Blob([medium.bytes], { type: medium.type }),
  };
}

/** The exported file: gzip, or plain JSON without `gzip`. */
export function sessionTransferFile(
  transfer: SessionTransfer,
  gzip = gzipSupported(),
): Promise<Blob> {
  return jsonFile(readable(transfer), gzip);
}

/** The exported text, as saved data's (`storageTransferText`); text longer than a text can be fails with `TSK004`. */
export function sessionTransferText(
  transfer: SessionTransfer,
  gzip = gzipSupported(),
): Promise<string> {
  return transferTextWithin(readable(transfer), gzip, MAX_TEXT_LENGTH);
}

/** The pieces of `transfer`'s document, refused where it grows longer than the import's reader takes (`readableBy`). */
const readable = (transfer: SessionTransfer) => readableBy(pieces(transfer), "session");

export function sessionTransferFileName(name: string, gzip = gzipSupported()): string {
  return transferFileName(name, "session.teasesession", gzip);
}

/** The document in pieces, with one event and one saved value per line; media data is encoded slice by slice. */
function* pieces(transfer: SessionTransfer): Generator<string> {
  yield `{"format":${JSON.stringify(SESSION_TRANSFER_FORMAT)},"version":${SESSION_TRANSFER_VERSION},\n"release":${JSON.stringify(transfer.release)},\n"scope":${JSON.stringify(transfer.scope)},"name":${JSON.stringify(transfer.name)},\n"checkpoint":`;
  // The checkpoint as the runtime wrote it, which may be as long as a text can be.
  yield transfer.session.checkpointJson;
  yield `,\n"events":[`;
  for (const [index, event] of transfer.session.events.entries()) {
    yield index === 0 ? "\n" : ",\n";
    yield serializeValidatedRuntimeJson(event);
  }
  yield `\n],\n"entries":[`;
  for (const [index, entry] of transfer.entries.entries()) {
    yield index === 0 ? "\n" : ",\n";
    yield serializeValidatedRuntimeJson({ key: entry.key, value: entry.value });
  }
  yield `\n],\n"media":[`;
  for (const [index, medium] of transfer.media.entries()) {
    yield `${index === 0 ? "\n" : ",\n"}{"reference":${JSON.stringify(medium.reference)},"kind":${JSON.stringify(medium.kind)},"type":${JSON.stringify(medium.type)},"width":${JSON.stringify(medium.width)},"height":${JSON.stringify(medium.height)},"durationMs":${JSON.stringify(medium.durationMs)},"byteLength":${medium.bytes.length},"data":"`;
    yield* base64urlSlices(medium.bytes);
    yield `"}`;
  }
  yield "\n]}\n";
}
