import { createApp, h, ref, type VNode } from "vue";
import { browserImageDecoder } from "../../../media/image-file.js";
import {
  PLAYER_DATA_CHANNEL,
  type Room,
  type Scope,
} from "../../../persistence/player-data/database.js";
import {
  parentTransfers,
  type TransferHost,
} from "../../../persistence/player-data/parent-transfers.js";
import type { TransferAsked } from "../../../persistence/player-data/parent-port.js";
import type { BuildAuthority } from "../../../persistence/player-data/candidate.js";
import { StorageTransferError } from "../../../persistence/storage-transfer.js";
import type { ExportView, SessionTransferRead } from "../../../persistence/transfer-reviews.js";
import { succession } from "../../../succession.js";
import {
  DEBUG_ROOM_SESSION_IMPORT,
  SESSION_EXPORT_UNAVAILABLE,
} from "../session/persistence/useSessionTransfer";
import SavedDataExport from "../shell/SavedDataExport.vue";
import SavedDataImport from "../shell/SavedDataImport.vue";
import { defaultPlayerThemeIntents, usePlayerTheme } from "../shell/usePlayerTheme";
import { useHeldKeyGuard } from "../shell/heldKeys";
import ClearConfirm from "../shell/ClearConfirm.vue";
import OverwriteConfirm from "./OverwriteConfirm.vue";
import RestartConfirm from "./RestartConfirm.vue";
import "../style.css";

// The Playroom's own dialogs on a hosted Playroom's parent page, above the frame (#5456, 78050): this module loads only
// when the player first opens one, so the parent's first load grows only by the code that loads it (about 3 kB).

/** Whether a dialog shows dark, and whether over the hallway, whose colours it then takes (92775 on #5853). */
interface Over {
  readonly dark: boolean;
  readonly hallway?: boolean;
}

/**
 * Mounts one dialog, `render` given its open model, in the Playroom's default theme of the frame's mode, or over the
 * hallway its neutral form with the hallway's colours (`parent.html`); once the player closes it, or the returned
 * function does, it is gone and `closed` runs once.
 */
function mountDialog(
  over: Over,
  render: (model: { open: boolean; "onUpdate:open": (value: boolean) => void }) => VNode,
  closed: () => void,
): () => void {
  const host = document.createElement("div");
  host.hidden = true;
  document.body.append(host);
  if (over.hallway) document.documentElement.dataset.dialogOver = "hallway";
  // Opened once mounted: a dialog reads its contents when it opens, as from its own button.
  const open = ref(false);
  let gone = false;
  const close = () => {
    if (gone) return;
    gone = true;
    app.unmount();
    host.remove();
    if (over.hallway) delete document.documentElement.dataset.dialogOver;
    closed();
  };
  const app = createApp({
    setup: () => {
      const intent = defaultPlayerThemeIntents[over.dark ? "dark" : "light"];
      // Neutral over the hallway: the states its colours do not name (hover, pressed, scrim) take no tint.
      usePlayerTheme(ref(over.hallway ? { ...intent, monochrome: true } : intent));
      // The Enter or Space that pressed the frame's button, still held, clicks nothing here.
      useHeldKeyGuard();
    },
    render: () =>
      render({
        open: open.value,
        "onUpdate:open": (value) => {
          open.value = value;
          if (!value) close();
        },
      }),
  });
  app.mount(host);
  open.value = true;
  return close;
}

/** Clear's question, of a room and whether it ends a session the player can go on with, or Debug on's overwrite. */
type Confirm =
  | { readonly kind: "clear"; readonly room: Room; readonly endsSession: boolean }
  | { readonly kind: "overwrite" };
/** Asks `asked`: `answer`, whether the player confirmed, once the dialog closed; `close` closes it unanswered. */
export function showConfirm(asked: Over & Confirm): {
  readonly answer: Promise<boolean>;
  readonly close: () => void;
} {
  return ask(asked, asked);
}

/**
 * Asks the hallway's Restart question, of `room` where the hallway shows both rooms: resolves whether the player
 * confirmed, once the dialog closed.
 */
export function showRestart(asked: {
  readonly dark: boolean;
  readonly room?: Room;
}): Promise<boolean> {
  return ask({ dark: asked.dark, hallway: true }, { ...asked, kind: "restart" }).answer;
}

/** Asks the question of `asked`: `answer`, whether the player confirmed; `close` closes it unanswered. */
function ask(
  over: Over,
  asked: Confirm | { readonly kind: "restart"; readonly room?: Room },
): { readonly answer: Promise<boolean>; readonly close: () => void } {
  let close = () => {};
  const answer = new Promise<boolean>((resolve) => {
    let confirmed = false;
    close = mountDialog(
      over,
      (model) => {
        const props = {
          open: model.open,
          "onUpdate:open": model["onUpdate:open"],
          onAnswer: (answer: boolean) => {
            confirmed = answer;
            model["onUpdate:open"](false);
          },
        };
        return asked.kind === "clear"
          ? h(ClearConfirm, { ...props, room: asked.room, endsSession: asked.endsSession })
          : asked.kind === "overwrite"
            ? h(OverwriteConfirm, props)
            : h(RestartConfirm, asked.room === undefined ? props : { ...props, room: asked.room });
      },
      () => resolve(confirmed),
    );
  });
  return { answer, close };
}

/**
 * Shows the export or import dialog the frame or the hallway's Saved data asked for, while `current` tells it holds the
 * page; `closed` runs when it closes, `replacedShown` when an import replaced the shown Tease's data, resolving once the
 * request holds the next frame's epoch or ends; `epoch` is that of the frame the request holds now, `null` from the
 * hallway. Returns the function that closes it.
 */
export function showTransfer(
  asked: Omit<TransferAsked, "epoch"> & Pick<Over, "hallway">,
  { build, tableOf }: { readonly build: BuildAuthority } & Pick<TransferHost, "tableOf">,
  request: {
    readonly current: () => boolean;
    readonly closed: () => void;
    /** An import's commit began: a leave lets it end first. */
    readonly committing: (work: Promise<unknown>) => void;
    readonly replacedShown: (continues: number | null) => Promise<void>;
    readonly playingElsewhere: (target: Scope) => Promise<boolean>;
    readonly epoch: () => number | null;
  },
): () => void {
  const { view } = asked;
  // The session the frame played when it asked, until an import of the shown Tease ends it.
  const sessionInProgress = ref(view.sessionInProgress && !view.debugRoom);
  // From an import's replacement of the shown Tease until the request holds the next frame's epoch, an import of it
  // waits; a wait over 0.4 s says so. Each replacement's wait is a turn: only the latest's says anything.
  const shownOpening = ref<"now" | "slow" | null>(null);
  const replacements = succession();
  const transfers = parentTransfers({
    scope: asked.scope,
    title: view.title,
    build,
    tableOf,
    data: asked.data,
    decodeImage: browserImageDecoder,
    // A frame in its debug room plays its own copy, which an import of the normal room's data leaves playing.
    replacedShown: view.debugRoom
      ? () => {}
      : (continues) => {
          sessionInProgress.value = false;
          const replacement = replacements.begin();
          shownOpening.value = "now";
          const slow = setTimeout(
            () => replacement.current() && (shownOpening.value = "slow"),
            400,
          );
          void request.replacedShown(continues).then(() => {
            clearTimeout(slow);
            if (replacement.end()) shownOpening.value = null;
          });
        },
    epoch: request.epoch,
    endsShown: !view.debugRoom,
    playingElsewhere: request.playingElsewhere,
    current: request.current,
  });
  // Another tab of this page can change what an open export read: the export compares it at each commit any parent page
  // tells, every two seconds, and whenever this page is looked at again.
  const changes = (changed: () => void) => {
    const shown = () => void (document.visibilityState === "visible" && changed());
    const timer = setInterval(changed, 2_000);
    const commits = new BroadcastChannel(PLAYER_DATA_CHANNEL);
    commits.onmessage = () => changed();
    window.addEventListener("focus", shown);
    document.addEventListener("visibilitychange", shown);
    return () => {
      clearInterval(timer);
      commits.close();
      window.removeEventListener("focus", shown);
      document.removeEventListener("visibilitychange", shown);
    };
  };
  return mountDialog(
    asked,
    (model) =>
      asked.kind === "export"
        ? h(SavedDataExport, {
            open: model.open,
            "onUpdate:open": model["onUpdate:open"],
            // The frame's lasting reasons refuse the session; whether one is kept and not ended, the read decides.
            read: () =>
              transfers.exportView(
                view.sessionExport === "noSessions" || view.sessionExport === "debugRoom"
                  ? SESSION_EXPORT_UNAVAILABLE[view.sessionExport]
                  : null,
                SESSION_EXPORT_UNAVAILABLE.notRunning,
              ),
            changes,
            // Only while its request holds the page, checked with the catalogue.
            handOver: (read: ExportView, work: () => void) =>
              transfers.handOver(read, () => {
                if (request.current()) work();
              }),
          })
        : h(SavedDataImport, {
            open: model.open,
            "onUpdate:open": model["onUpdate:open"],
            available: true,
            sessionInProgress: sessionInProgress.value,
            shownOpening: shownOpening.value,
            read: transfers.read,
            review: transfers.review,
            commit: (...args: Parameters<typeof transfers.commit>) => {
              const work = transfers.commit(...args);
              request.committing(work);
              return work;
            },
            // The Debug room takes no session, as the Playroom's own import refuses it there.
            reviewSession: view.debugRoom
              ? async (read: SessionTransferRead) => {
                  transfers.discardSession(read);
                  throw new StorageTransferError(DEBUG_ROOM_SESSION_IMPORT);
                }
              : transfers.reviewSession,
            discardSession: transfers.discardSession,
            commitSession: (...args: Parameters<typeof transfers.commitSession>) => {
              const work = transfers.commitSession(...args);
              request.committing(work);
              return work;
            },
          }),
    request.closed,
  );
}
