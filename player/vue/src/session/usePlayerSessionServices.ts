import { onScopeDispose, shallowRef, watch, type Ref } from "vue";
import { FileStoreService } from "../../../media/stored-files.js";
import { LockService, type LockDialog } from "../../../encryption/lock-service.js";
import type { LockServices } from "../../../encryption/content-lock.js";
import {
  CaptureService,
  type PlayerDiagnostic,
  type SessionCamera,
} from "../../../media/session-camera.js";
import type { CapturedMediaStore } from "../../../media/captured-media.js";
import {
  activePlayerRuntimeCapture,
  activePlayerRuntimeFileStore,
  activePlayerRuntimeLock,
  type PlayerSession,
} from "../../../runtime/runtime-view.js";
import type { ServiceSection } from "../../../runtime/player-bridge.js";
import { newLockDraft, type LockDraft } from "./lockDraft.js";

/** What the session services need from the Playroom's session composable. */
interface SessionServicesHost {
  readonly camera: SessionCamera<MediaStreamTrack>;
  readonly capturedMedia: CapturedMediaStore;
  readonly reportDiagnostic: (diagnostic: PlayerDiagnostic) => void;
  readonly servicedSession: Readonly<Ref<PlayerSession | null>>;
  readonly generation: Readonly<Ref<number>>;
  readonly serviceSection: <T>(
    body: (section: ServiceSection, observed: PlayerSession | null) => Promise<T>,
  ) => Promise<T | null>;
  /** The locks' code, relays and clock the host gives (`PlayerSessionOptions.lockServices`); the browser's when absent. */
  readonly lockServices: LockServices | undefined;
}

export function usePlayerSessionServices({
  camera,
  capturedMedia,
  reportDiagnostic,
  servicedSession,
  generation,
  serviceSection,
  lockServices,
}: SessionServicesHost) {
  // A service is asked when its step is active, when its step ends and at a new generation: a publication without its
  // step before or after it, in the same generation, leaves it nothing to do, so it defers nothing then (#6743).
  const stepOf = (active: (state: PlayerSession["state"]) => object | null) =>
    [
      generation,
      () => {
        const session = servicedSession.value;
        return session !== null && active(session.state) !== null ? session : null;
      },
    ] as const;
  const captures = new CaptureService(() => camera.answer(), {
    session: () => servicedSession.value,
    generation: () => generation.value,
    section: serviceSection,
    capturedMedia,
    diagnostic: reportDiagnostic,
    later: (task) => setTimeout(task, 0),
  });
  const serviceCapture = () => captures.request();
  // A new generation also retires an answer the services hold, while the serviced session stays `null` (#1882).
  watch(stepOf(activePlayerRuntimeCapture), () => void serviceCapture());
  // Stores and reads the files of `fileFromBase64`, `fileToBase64`, `toJson`, and `fromJson` as session media.
  const fileStores = new FileStoreService({
    session: () => servicedSession.value,
    generation: () => generation.value,
    section: serviceSection,
    media: capturedMedia,
    diagnostic: reportDiagnostic,
    later: (task) => setTimeout(task, 0),
  });
  watch(stepOf(activePlayerRuntimeFileStore), () => fileStores.request());
  // Locks and opens text and stored files for encryptText, encryptFile, decryptText, and decryptFile, and presents
  // their dialogs; what the player types in them stays in the page's memory (`LockDraft`).
  const lockDialog = shallowRef<{ readonly dialog: LockDialog; readonly busy: boolean } | null>(
    null,
  );
  const locks = new LockService({
    session: () => servicedSession.value,
    generation: () => generation.value,
    section: serviceSection,
    media: capturedMedia,
    diagnostic: reportDiagnostic,
    dialog: (dialog, busy) => (lockDialog.value = dialog === null ? null : { dialog, busy }),
    later: (task) => setTimeout(task, 0),
    after: (delayMs, task) => {
      const timer = setTimeout(task, delayMs);
      return () => clearTimeout(timer);
    },
    subtle: globalThis.crypto?.subtle,
    ...(lockServices === undefined ? {} : { crypto: lockServices }),
  });
  watch(stepOf(activePlayerRuntimeLock), () => locks.request());
  // The draft of the lock dialog shown last, by its session's lineage, its step and how often a block resumed that step,
  // as the lock service keys its presentation: a dialog that closes and comes back, as across a rewind's hold, finds
  // it; another dialog, a password dialog included, `submit`, `cancel` and the session's end drop it (#3040 comment
  // 93803).
  let drafted: {
    readonly lineage: object;
    readonly actionId: number;
    readonly resumes: number;
    readonly draft: LockDraft;
  } | null = null;
  const lockDraft = shallowRef<LockDraft | null>(null);
  const dropDraft = () => {
    drafted = null;
    lockDraft.value = null;
  };
  watch(
    lockDialog,
    (shown) => {
      const session = servicedSession.value;
      if (shown === null || session === null) return;
      if (shown.dialog.kind === "password") {
        dropDraft();
        return;
      }
      const { lineage } = session;
      const { actionId } = shown.dialog;
      const resumes = activePlayerRuntimeLock(session.state)?.resumes ?? 0;
      if (
        drafted?.lineage !== lineage ||
        drafted.actionId !== actionId ||
        drafted.resumes !== resumes
      )
        drafted = { lineage, actionId, resumes, draft: newLockDraft() };
      lockDraft.value = drafted.draft;
    },
    { flush: "sync" },
  );
  // A script that locks or opens loads the lock code while the Playroom is online, so locking works offline later; one
  // that locks also loads the public keys' code. The plan's host says which (`planMetadata`). A reply loads only while
  // its connection and token are still the serviced ones and the scope lives; a refused or lost one loads nothing. The
  // service loads the code itself where a step needs it, so a lock asked before the reply only waits for that import.
  let disposed = false;
  onScopeDispose(() => (disposed = true));
  watch(
    [
      () => servicedSession.value?.connection ?? null,
      () => servicedSession.value?.planToken ?? null,
    ],
    ([connection, plan]) => {
      if (connection === null || plan === null) return;
      connection.client.request("planMetadata", { plan }).then(
        (reply) => {
          const needs = reply.result;
          const now = servicedSession.value;
          if (disposed || now?.connection !== connection || now.planToken !== plan) return;
          if (needs?.locks !== true) return;
          void import("../../../encryption/content-lock.js").catch(() => {});
          void (lockServices?.tlock ?? (() => import("../../../encryption/time-lock.js")))().catch(
            () => {},
          );
          if (needs.encrypts)
            void (lockServices?.age ?? (() => import("../../../encryption/age.js")))().catch(
              () => {},
            );
        },
        // A Worker that is lost or ended loads nothing.
        () => {},
      );
    },
  );
  return { captures, fileStores, lockDialog, lockDraft, dropDraft, locks };
}
