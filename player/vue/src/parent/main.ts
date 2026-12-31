import {
  buildNamed,
  loadManifest,
  loadPublishedFile,
  MissingPackage,
} from "../../../../playground/package-catalog.js";
import { randomUuid } from "../../../media/captured-media.js";
import { memoryBackend, openIndexedDbBackend } from "../../../persistence/player-data/backend.js";
import { buildAuthority } from "../../../persistence/player-data/build-authority.js";
import { digestOf, keptOffer, Refused } from "../../../persistence/player-data/candidate.js";
import {
  PLAYER_DATA_CHANNEL,
  PlayerData,
  STORES,
  type Room,
  type Scope,
} from "../../../persistence/player-data/database.js";
import { CONNECT_MS } from "../../../persistence/player-data/frame-port.js";
import {
  admitFrame,
  clearConfirmed,
  clearReview,
  type FramePort,
  type ParentPage,
  type Reservation,
} from "../../../persistence/player-data/parent-port.js";
import { succession, type Turn } from "../../../succession.js";
import type { TransferHost } from "../../../persistence/player-data/parent-transfers.js";
import { pageMagnified } from "../interaction/pageMagnified";
import { type Choices, type Chosen, hallway, type RoomOffer, type SavedData } from "./hallway";
import { parentLaunch } from "./launch";
import { type Choice, type DebugOn, type Mounted, teaseTabs, type View } from "./ownership";
import { cardOf, showTabMessage, SLOW_MS, UNREAD } from "./tab-message";

// The host's parent page of a hosted Playroom (docs/DATA-AND-API.md "The parent's port"): it frames the Playroom of
// the package the address asks for, on the Playroom's own origin, and keeps that Tease's data in its own database.
const launch = await parentLaunch(new URLSearchParams(window.location.search));
/** The scope of the Tease's `room`: the Playroom's, or the Debug room's beside it. */
const scopeOf = (room: Room): Scope => ({ ...launch.scope, room });
/**
 * The Tease's manifest: the build this page reads saves by, and that build's table, which only the review of an imported
 * session loads (`parent-transfers.ts`).
 */
async function readTease() {
  const id = launch.packageId;
  const manifest = await loadManifest(id);
  if (manifest === null) throw new Error("The server's published Tease is malformed.");
  if ("incompatible" in manifest) throw new Error(manifest.incompatible);
  const { identity } = manifest;
  if (manifest.kind === "errors") return { kind: manifest.kind, identity, errors: manifest.errors };
  if (manifest.kind === "unavailable") throw new Error(`Package '${id}': ${manifest.reason}`);
  const release = manifest.build;
  const tableOf: TransferHost["tableOf"] = async (form) => {
    const named = form === "release" ? release : await buildNamed(id, form);
    if ("reason" in named) return null;
    return { code: named.code, table: await loadPublishedFile(id, named.table) };
  };
  return { kind: manifest.kind, identity, bound: { build: buildAuthority(release.code), tableOf } };
}
/** The Tease as `readTease` gives it, or why it could not be read: `missing` where the host has no such Tease. */
const teaseRead = () =>
  readTease().catch((error: unknown) => ({
    kind: "unread" as const,
    identity: null,
    missing: error instanceof MissingPackage,
    failure: error instanceof Error ? error.message : String(error),
  }));
type TeaseRead = Awaited<ReturnType<typeof teaseRead>>;
/** What stops every way in, whatever the tabs do: the hallway shows it in place of its choices. */
function stopsOf(read: TeaseRead): Choices | null {
  switch (read.kind) {
    case "playable":
      return null;
    case "errors":
      return { kind: "cannotStart", errors: read.errors };
    case "unread":
      return {
        kind: "cannotOpen",
        missing: read.missing,
        reason: read.missing ? null : read.failure,
      };
  }
}
/** One the parent cannot read refuses every keep, and its empty identity opens no Tease in the frame. */
const UNREAD_BUILD: Extract<TeaseRead, { readonly kind: "playable" }>["bound"] = {
  build: { identity: "", openSave: () => ({ refusal: "wrongBuild" }), refusedAt: new Map() },
  tableOf: async () => null,
};
// Present from the start, so that a screen reader announces each message's words as they change.
const status = document.createElement("div");
status.className = "tab-status";
status.setAttribute("role", "status");
// Kept open to a screen reader under this page's dialogs, which hide what has no `aria-live` of its own.
status.setAttribute("aria-live", "polite");
const hall = hallway(status);
document.body.append(hall.layer, status);
// A server that still compiles the Tease keeps the page waiting (#9606), which then waits as for a room that opens.
const slowRead = setTimeout(() => {
  hall.show(null, { kind: "waiting" }, () => {});
  showTabMessage(hall.cardPlace, hall.cardAction, status, { kind: "opening" }, () => {});
}, SLOW_MS);
const opened = await teaseRead();
clearTimeout(slowRead);
// The build this page binds for each frame's lifetime: the welcome names its kept identity, and the frame plays only
// that build.
let bound = opened.kind === "playable" ? opened.bound : UNREAD_BUILD;
let identity = opened.identity;
let stopped = stopsOf(opened);
/**
 * Whether the hallway shows anew: a build published since this page read its own is served now, which the page then
 * binds with the Tease's facts for the next room (report 1 clause 2, 85146 on #5853; 91624 on #6099); or the build is
 * not served and the Tease cannot start or is gone, which the page shows over its own build (91824). Any other failed
 * request is a passing one: it leaves the page's build, and the choice is tried again.
 */
async function rebound(): Promise<boolean> {
  const next = await teaseRead();
  if (next.kind === "unread" && !next.missing) return false;
  if (next.kind === "playable") {
    if (next.bound.build.identity === bound.build.identity) return false;
    bound = next.bound;
  }
  identity = next.identity;
  stopped = stopsOf(next);
  showTitle();
  return true;
}
// Without IndexedDB the data lasts as long as this page, as the Playroom's own memory stores do. Each commit is told to
// the other parent pages, whose open export may have read what it changed.
const backend = await openIndexedDbBackend("teasescript-player-data", STORES).then(
  (opened) => ({ opened, shared: true }),
  () => ({ opened: memoryBackend(STORES), shared: false }),
);
const commits = new BroadcastChannel(PLAYER_DATA_CHANNEL);
const data = new PlayerData({
  durable: backend.opened.durable,
  async run(stores, mode, work) {
    const result = await backend.opened.run(stores, mode, work);
    if (mode === "readwrite") commits.postMessage("committed");
    return result;
  },
});
const press = (choice: Chosen, room: Room) => void enter(choice, room);
// The ports whose room the tabs let begin: the grant's phase starts there.
const readyPorts = new WeakSet<FramePort>();
// A leave under way, waiting for an import's commit (`leaveRoom`): until it ends, the room takes neither the page nor
// input.
let leaving = false;
// The frame plays only in this tab's tenure of the player's Tease, under the epoch it claimed.
const playLock = (owner: Pick<Scope, "player" | "tease">) =>
  `teasescript-tease:${JSON.stringify([owner.player, owner.tease])}`;
const tease = playLock(launch.scope);
/** Whether a tab of this browser plays `target`: its play lock is held. */
const playingElsewhere = async (target: Scope) =>
  ((await navigator.locks.query()).held ?? []).some((lock) => lock.name === playLock(target));

// Clear's question and the export and import dialogs, loaded at first use: one request, a turn of `requests`, holds the
// page from its arrival to its answer or its dialog's close, the frame out of fullscreen. The frame lifetime's end
// withdraws it, but for the import's own replacement of the shown Tease's frame, which the request then waits for and
// holds; however that replacement ends, the committed import's result stays until the player closes it.
interface Request {
  /** Closes its question or dialog and releases the page. */
  readonly withdraw: () => void;
  /** The replacement it waits for mounted. */
  mounted: ((next: FramePort) => void) | null;
  /** The import's commit under way, which a leave lets end first; else `null`. */
  committing: Promise<unknown> | null;
}
const requests = succession<Request>();
// The tenure's frame now.
let frame: HTMLIFrameElement | null = null;
// The tenure's frame's port now, and one whose epoch ended, which never takes the page, plays on or takes input again.
let shownPort: FramePort | null = null;
let endedPort: FramePort | null = null;
// Whether a pinch magnifies this page, which its room cannot see: told at the welcome and at each change.
let magnified = pageMagnified();
window.visualViewport?.addEventListener("resize", () => {
  if (magnified === pageMagnified()) return;
  magnified = !magnified;
  shownPort?.magnified(magnified);
});
// The shown frame's begin, where it became ready while a request held the page: it begins once the request ends.
let owedBegin: (() => void) | null = null;
// A decision still owed: a hand-over deferred while this page is hidden, or one whose read failed twice. The occasions
// that decide a grant (the page shown again, the window's focus) decide it.
let owed: (() => void) | null = null;
function decideOwed() {
  const due = owed;
  owed = null;
  due?.();
}
/**
 * The one decision (83149 on #5800) whether `port` may take the page (`reserve`) or input (`grant`): shown, not retired,
 * at the Tease's epoch, no request or leave; a grant only once ready. The epoch is read and `then` run in one
 * transaction, so no import's commit orders between; an ended epoch takes none again and opens anew where no request
 * holds the page. Resolves with `then`'s answer, else `null`.
 */
async function mayHold<T>(
  port: FramePort,
  purpose: "reserve" | "grant",
  then: () => T,
  again = true,
): Promise<T | null> {
  const live = () =>
    port === shownPort &&
    !port.retired.aborted &&
    requests.current() === null &&
    !leaving &&
    (purpose === "reserve" || readyPorts.has(port));
  if (!live()) return null;
  try {
    return await data.atEpoch(launch.scope, (epoch) => {
      if (!live()) return null;
      if (port !== endedPort && epoch === port.epoch) return then();
      endedPort = port;
      // An epoch that ended without an import of this page: the hallway reads afresh.
      if (requests.current() === null) void tabs.replace(null);
      return null;
    });
  } catch {
    // A failed read leaves a grant still live owed: decided again once at once, then at each occasion that decides one.
    if (purpose === "reserve" || !live()) return null;
    if (again) return mayHold(port, purpose, then, false);
    owed = () => void mayHold(port, purpose, then);
    return null;
  }
}
/**
 * Holds the frame's input while a request holds the page, in any of the frame's lifetimes: the iframe's `inert` keeps
 * pointer and Tab out; the document holds its own input until this page's grant (`parentInput.ts`). Only the grant
 * lifts either, which `handOff` asks for (`mayHold`).
 */
function frameInput(handOff: boolean) {
  if (frame === null) return;
  if (requests.current() !== null) {
    frame.inert = true;
    frame.dataset["input"] = "held";
    return;
  }
  const port = shownPort;
  if (handOff && port !== null) void mayHold(port, "grant", () => handOver(port));
}
/**
 * Grants `port` input now, or once this page is shown again; a port not welcomed yet takes no grant, and its frame
 * neither focus nor pointer.
 */
function handOver(port: FramePort) {
  if (document.visibilityState !== "visible") return void (owed = () => frameInput(true));
  owed = null;
  // A control of this page the player chose keeps focus; else the frame takes it, and its control with the grant. The
  // page's own anchors (its pending status, its status) are none the player chose.
  const chosen = document.activeElement;
  const focus =
    chosen === null ||
    chosen === document.body ||
    chosen === pendingStatus ||
    chosen === status ||
    chosen === frame ||
    hall.layer.contains(chosen);
  if (!port.grant(focus) || frame === null) return;
  frame.inert = false;
  if (focus) frame.focus();
}
document.addEventListener(
  "visibilitychange",
  () => document.visibilityState === "visible" && decideOwed(),
);
window.addEventListener("focus", decideOwed);
// From a request's arrival until its dialog shows, the pointer says the press is being answered, and a wait longer
// than a moment (the dialogs' first load) shows "Opening…" above the frame, where the held frame cannot say it. It
// takes focus from the frame at once, until the dialog does.
const pendingStatus = document.createElement("p");
pendingStatus.setAttribute("role", "status");
pendingStatus.tabIndex = -1;
pendingStatus.style.cssText =
  "position: fixed; top: 12px; left: 50%; transform: translateX(-50%); margin: 0; z-index: 1; pointer-events: none; outline: none";
document.body.append(pendingStatus);
let pendingTimer: ReturnType<typeof setTimeout> | undefined;
/** Shows the cue for the request `turn`, or none for `null`. */
function pendingCue(turn: Turn<Request> | null) {
  clearTimeout(pendingTimer);
  pendingStatus.replaceChildren();
  document.body.style.cursor = turn === null ? "" : "progress";
  if (turn === null) return;
  pendingTimer = setTimeout(() => {
    if (!turn.current()) return;
    const shown = document.createElement("span");
    shown.textContent = "Opening…";
    shown.style.cssText =
      "display: block; padding: 6px 14px; border-radius: 9999px; background: rgb(0 0 0 / 0.85); color: #fff; font: 14px/1.4 system-ui, sans-serif";
    pendingStatus.append(shown);
  }, SLOW_MS);
}
const page: ParentPage = {
  declined(port) {
    if (port === shownPort) frameInput(true);
  },
  reserve: (port) => mayHold(port, "reserve", () => reserved(port)),
};
/** The page reserved for a request of `port`, which `mayHold` let take it. */
function reserved(port: FramePort): Reservation {
  const own = requests.begin({
    withdraw() {
      close();
      release();
    },
    mounted: null,
    committing: null,
  });
  frameInput(false);
  pendingStatus.focus();
  pendingCue(own);
  const leaving =
    document.fullscreenElement === null ? null : document.exitFullscreen().catch(() => {});
  // The lifetime the request holds: the one that asked, then the replacement an import of its Tease mounted.
  let held = port;
  let close = () => {};
  // Settles the wait for the next frame (`replacedShown`) once the request ends.
  let epochWaitEnds = () => {};
  held.retired.addEventListener("abort", own.value.withdraw, { once: true });
  const current = () => own.current();
  function release() {
    held.retired.removeEventListener("abort", own.value.withdraw);
    if (!own.end()) return;
    own.value.mounted = null;
    epochWaitEnds();
    pendingCue(null);
    frameInput(true);
    // A dialog that outlived its room hands the focus to the hallway it closed over, once its own return of it (to the
    // pending status the request focused) ran.
    if (frame === null)
      setTimeout(() => {
        const at = document.activeElement;
        if (at === null || at === document.body || at === pendingStatus)
          hall.layer.querySelector<HTMLElement>("button.primary")?.focus();
      });
    const begin = owedBegin;
    owedBegin = null;
    begin?.();
  }
  return {
    current,
    release,
    async confirm(asked) {
      await leaving;
      const { showConfirm } = await import("./dialogs");
      if (!current()) return false;
      const shown = showConfirm(asked);
      close = shown.close;
      pendingCue(null);
      return (await shown.answer) && current();
    },
    async openTransfer(asked) {
      let opened = false;
      try {
        await leaving;
        const { showTransfer } = await import("./dialogs");
        if (!current()) return false;
        close = showTransfer(asked, bound, {
          current,
          closed: release,
          committing(work) {
            own.value.committing = work;
            const done = () => {
              if (own.value.committing === work) own.value.committing = null;
            };
            void work.then(done, done);
          },
          epoch: () => held.epoch,
          // The commit ended the held lifetime's epoch: the tenure opens anew; a request still holding the page waits
          // for the next frame (resolved once it has it, or the tenure ended before). The committed import's result is
          // the parent's: however the replacement ends, it stays until the player closes it. A lifetime no longer
          // shown, or reopened already by `mayHold`, leaves the request nothing to wait for.
          replacedShown(continues) {
            const ended = held;
            if (ended !== shownPort || ended === endedPort) {
              if (current()) own.value.withdraw();
              return Promise.resolve();
            }
            endedPort = ended;
            let epochHeld = Promise.resolve();
            if (current()) {
              ended.retired.removeEventListener("abort", own.value.withdraw);
              epochHeld = new Promise((resolve) => {
                epochWaitEnds = resolve;
                own.value.mounted = (next) => {
                  own.value.mounted = null;
                  held = next;
                  resolve();
                };
              });
            }
            const tenureEnd = tabs.replace(
              continues === null ? null : { entry: "continue", kept: continues },
            );
            const unmounted = () => {
              if (own.value.mounted === null) return;
              own.value.mounted = null;
              epochWaitEnds();
            };
            if (tenureEnd === null) unmounted();
            else void tenureEnd.then(unmounted);
            return epochHeld;
          },
          playingElsewhere,
        });
        opened = true;
        pendingCue(null);
        return true;
      } finally {
        if (!opened) release();
      }
    },
  };
}

// The page's history: the hallway's entry, and above it one marker, the room's entry (`attempt`) from a press until the
// player is back in the hallway, when the page goes back to the hallway's entry. Back from the marker leaves the room.
let attempt: string | null = null;
// Whether the page stands on a marker of no attempt, reached by Forward or loaded again (#8595). It shows the hallway
// there, so that Forward still reaches a later page; the next press takes the marker, and one Back passes both entries.
let ended = markerOf(history.state) !== null;
if (!ended) history.replaceState({ hallway: true }, "");
// The view shown now, and the hallway's reads: only the latest one shows its choices.
let shownView: View = { kind: "opening" };
let hallwayReads = 0;
// What the hallway's latest read offered its choices at, which a press binds its choice to: each room's kept revision,
// and of the Debug room its saved revision, which its Clear binds too, and whether it was ever made; `null` while no
// choice is offered.
let offered: {
  readonly normal: number;
  readonly debug: {
    readonly kept: number;
    readonly saved: number;
    readonly made: boolean;
    readonly offer: RoomOffer;
  } | null;
} | null = null;
// Whether that read offered the Playroom's Continue.
let offersContinue = false;
/** What the hallway offers for `session`, read in `room` at the `reviewed` kept revision, on the build the page binds. */
const offerOf = (
  room: Room,
  { reviewed, session }: Awaited<ReturnType<typeof data.selectedForClear>>,
) => keptOffer(bound.build, room, reviewed.keptRevision, session);
// The room the tenure's frame plays, or played last: its title names it, and the hallway after it takes the focus to its
// group.
let shownRoom: Room = "normal";
/** The tab's title: the Tease's, with the room it plays in while one does (92167 on #6097, also after a rebind). */
function showTitle() {
  const room = shownView.kind === "playing" || shownView.kind === "ending";
  document.title =
    room && identity?.title
      ? shownRoom === "debug"
        ? `${identity.title} · Debug room`
        : `${identity.title} · Playroom`
      : (identity?.title ?? "TeaseScript Playroom");
}
/** How long a welcomed room may take to say it prepared the player's choice. A proposal: the owner sets it. */
const PREPARE_MS = 30_000;
/** How long the hallway waits for its read of the selection (92775 on #5853, point 7). */
const OFFER_MS = 10_000;
// The tabs' check, as when the page is shown again (`onWake`).
let recheck = () => {};
const tabs = teaseTabs(
  tease,
  {
    shared: backend.shared,
    claim: () => data.claim(launch.scope),
    keptRevision: async (room) => (await data.revisions(scopeOf(room))).keptRevision,
    async sourceCut() {
      const found = await data.selectedForClear(launch.scope);
      const { reviewed } = found;
      // The hallway's Continue rule, for the build the Debug room opens.
      return offerOf("normal", found).entry === "continue"
        ? { kept: reviewed.keptRevision, saved: reviewed.savedRevision }
        : null;
    },
    copyToDebug: (epoch, copy) =>
      data.copyInto(scopeOf("debug"), launch.scope, { epoch }, randomUuid(), copy).then(
        ({ keptRevision }) => keptRevision,
        (error: unknown) => {
          // A moved cut or an attempt no longer current copies nothing; a storage failure rejects.
          if (
            error instanceof Refused &&
            (error.refusal === "stale" || error.refusal === "aborted")
          )
            return null;
          throw error;
        },
      ),
    refused: ({ room = "normal", kept }) => void bound.build.refusedAt.set(room, kept),
    mount(epoch, { room = "normal", entry, kept }, live, events) {
      const next = document.createElement("iframe");
      next.title = room === "debug" ? "TeaseScript Debug room" : "TeaseScript Playroom";
      shownRoom = room;
      // Held from its mount until its first grant.
      next.inert = true;
      next.dataset["input"] = "held";
      next.sandbox.add(
        "allow-scripts",
        "allow-same-origin",
        "allow-forms",
        "allow-downloads",
        "allow-popups",
        "allow-popups-to-escape-sandbox",
      );
      next.allow = launch.allow;
      // Not shown until the room is ready: the hallway's waiting state stays over it.
      next.dataset["room"] = "opening";
      // The launch's deadline, armed at the mount and bound to this frame: the frame's own wait for its first load,
      // then for its welcome, then for its answer; a frame that does not come up ends the tab's tenure, and the card
      // offers Try again.
      let welcomed = false;
      let deadline = setTimeout(() => port.retire(), CONNECT_MS);
      const port = admitFrame(
        next,
        launch.frameOrigin,
        scopeOf(room),
        epoch,
        bound.build,
        data,
        {
          admits: live,
          entry,
          kept,
          welcomed() {
            welcomed = true;
            clearTimeout(deadline);
            deadline = setTimeout(() => port.retire(), PREPARE_MS);
            port.magnified(magnified);
          },
          prepared(outcome) {
            clearTimeout(deadline);
            events.prepared(outcome);
          },
          granted(focused) {
            if (frame === next && !next.inert)
              next.dataset["input"] = focused ? "focused" : "granted";
          },
          exit() {
            if (frame === next && !port.retired.aborted) void leaveRoom();
          },
          // Only where the host offers Debug: the welcome tells the room whether to offer it.
          ...(launch.debug
            ? {
                toDebugRoom(dark: boolean) {
                  if (frame === next && !port.retired.aborted) void debugOn(port, dark);
                },
              }
            : {}),
          retiring: events.retiring,
          retired: events.lost,
        },
        page,
      );
      next.addEventListener(
        "load",
        () => {
          // A welcome can come before the document's load ends.
          if (welcomed) return;
          clearTimeout(deadline);
          deadline = setTimeout(() => port.retire(), CONNECT_MS);
        },
        { once: true },
      );
      next.src = launch.frameUrl(room);
      frame = next;
      shownPort = port;
      // Mounted under a dialog an import showed, it takes no input until that closes.
      frameInput(false);
      document.body.append(next);
      requests.current()?.value.mounted?.(port);
      // A frame removed by anything but this tenure is lost as well, once the writes it sent settled.
      const removal = new MutationObserver(() => next.isConnected || port.retire());
      removal.observe(document.body, { childList: true });
      const mounted: Mounted = {
        begin() {
          // Its document holds its input from its start: ready where it may take input, it gets the grant.
          next.dataset["room"] = "ready";
          readyPorts.add(port);
          if (frame !== next) return;
          if (requests.current() === null) {
            frameInput(true);
            port.begin();
          } else owedBegin = () => frame === next && port.begin();
        },
        remove() {
          clearTimeout(deadline);
          removal.disconnect();
          port.retire();
          next.remove();
          if (frame === next) {
            frame = null;
            shownPort = null;
          }
          return port.settled;
        },
      };
      return mounted;
    },
  },
  (view) => {
    shownView = view;
    hallwayReads += 1;
    offered = null;
    offersContinue = false;
    const room = view.kind === "playing" || view.kind === "ending";
    hall.layer.hidden = room;
    showTitle();
    // The hallway announces its own words, as why it offers no way in.
    if (view.kind === "hallway")
      hall.show(identity, stopped ?? { kind: "reading" }, press, undefined, shownRoom);
    else {
      hall.show(
        identity,
        cardOf(view) !== null ? { kind: "card" } : { kind: "waiting" },
        press,
        undefined,
        shownRoom,
      );
      showTabMessage(hall.cardPlace, hall.cardAction, status, view, () => {
        // Try again after a room did not open is a press of its own, unless a build was published since: then the
        // hallway offers anew on it.
        void (async () => {
          if (view.kind === "failed") {
            if (await rebound()) return tabs.act(null);
            await mark();
          }
          tabs.act();
        })();
      });
    }
    if (view.kind === "hallway" && stopped === null) void showOffer(hallwayReads);
    // A check may still go on with the press (its take found the Tease let go meanwhile): its marker stays until then.
    if (!["opening", "playing", "ending", "checking"].includes(view.kind)) retire();
  },
  {
    locks: navigator.locks,
    channel: new BroadcastChannel(tease),
    onWake(wake) {
      recheck = wake;
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") wake();
      });
      window.addEventListener("pageshow", wake);
    },
  },
);
/**
 * Shows what the hallway offers, each room's group by one rule, while `read` is its latest read: a choice only from a
 * read that succeeded; a read refused offers none, and its card's Try again reads again (91351 on #5853, clause 1). A
 * session kept with another build is judged by the build the host serves now, which the page then binds (`rebound`,
 * 92047 on #6099).
 */
async function showOffer(read: number) {
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const otherBuild = (found: Awaited<ReturnType<typeof data.selectedForClear>> | null) =>
    found?.session != null &&
    !found.session.ended &&
    found.session.identity !== bound.build.identity;
  const observed = await Promise.race([
    // After a leave the read sees the room's last writes: the database starts it only after every write transaction
    // begun before it ended, and the retired port refuses a write not yet in one (93306 on #6099).
    (async () => {
      const playroom = await data.selectedForClear(launch.scope);
      const debugRoom = launch.debug ? await data.selectedForClear(scopeOf("debug")) : null;
      const stored = launch.debug ? await data.reviewOf(scopeOf("debug")) : null;
      if (otherBuild(playroom) || otherBuild(debugRoom)) await rebound();
      const debugOffer = debugRoom === null ? null : offerOf("debug", debugRoom);
      return {
        offer: offerOf("normal", playroom),
        kept: playroom.reviewed.keptRevision,
        debug:
          debugRoom === null || debugOffer === null || stored === null
            ? null
            : {
                kept: debugRoom.reviewed.keptRevision,
                saved: debugRoom.reviewed.savedRevision,
                made: debugRoom.reviewed.keptRevision > 0 || debugRoom.reviewed.savedRevision > 0,
                offer: {
                  entry: debugOffer.entry,
                  outdated: debugOffer.entry === "start" ? debugOffer.outdated : null,
                  // Clear alone, so only where the Debug room keeps something to delete: a session, saved values, or
                  // photos, which a discarded session can leave alone.
                  saved:
                    debugRoom.session !== null || stored.values > 0 || stored.files > 0
                      ? (["clear"] as const)
                      : [],
                },
              },
      };
    })().catch(() => null),
    // A read with no answer by then offers none either.
    new Promise<null>((ended) => (deadline = setTimeout(() => ended(null), OFFER_MS))),
  ]);
  clearTimeout(deadline);
  if (shownView.kind !== "hallway" || read !== hallwayReads) return;
  if (observed === null) {
    hall.show(identity, { kind: "card" }, press);
    showTabMessage(hall.cardPlace, hall.cardAction, status, UNREAD, () => {
      // Try again stays, unavailable, until the read answers (91558 on #6099).
      void showOffer(read);
    });
    return;
  }
  // A build the host no longer serves, whose facts stop every way in: what the page shows on load.
  if (stopped !== null) {
    hall.show(identity, stopped, press, undefined, shownRoom);
    return;
  }
  const { offer, kept, debug } = observed;
  offered = { normal: kept, debug };
  offersContinue = offer.entry === "continue";
  const choices: Choices = {
    kind: "offer",
    normal: {
      entry: offer.entry,
      outdated: offer.entry === "start" ? offer.outdated : null,
      // The Playroom's Clear where no session can continue (92775 on #5853).
      saved: offer.entry === "start" ? ["export", "import", "clear"] : ["export", "import"],
    },
    debug: debug?.offer ?? null,
  };
  hall.show(
    identity,
    choices,
    press,
    (action, room, button) => void openSaved(action, room, button),
    shownRoom,
  );
}
// A dialog of the hallway's "Saved data" is open (`openSaved`).
let savedOpen = false;
/**
 * The hallway's "Saved data" of `room` (92775 on #5853): Export, Import or Clear in the parent page's own dialogs, in
 * the hallway's theme. With no room, an import or a Clear of this Tease commits as another Tease's import does, under
 * its epoch now and only while no tab plays it, which alone hold Clear's commit; the hallway reads again after one
 * changed something, or after the Debug room's Clear found it changed.
 */
async function openSaved(action: SavedData, room: Room, button: HTMLButtonElement) {
  if (savedOpen) return;
  savedOpen = true;
  // The Debug room's Clear binds the offer it was pressed on, kept through its question.
  const at = offered?.debug ?? null;
  // Current while its dialog is open: a read of the hallway meanwhile, as at a wake, leaves it so; a press cannot come
  // while the dialog covers the choices, and the commit's epoch and lock query refuse what another tab took.
  const current = () => savedOpen;
  const dark = matchMedia("(prefers-color-scheme: dark)").matches;
  button.setAttribute("aria-disabled", "true");
  let changed = false;
  try {
    const { showConfirm, showTransfer } = await import("./dialogs");
    if (!current()) return;
    if (action === "clear" && room === "debug")
      changed =
        at !== null &&
        (await clearDebugRoom(
          at,
          (asked) => showConfirm({ kind: "clear", room, ...asked }),
          dark,
          current,
        ));
    else if (action === "clear")
      changed = await clearHere((asked) => showConfirm({ kind: "clear", ...asked }), dark, current);
    else
      await new Promise<void>((closed) =>
        showTransfer(
          {
            kind: action,
            view: {
              title: identity?.title ?? null,
              // Replacing the Tease's saved data ends the session Continue would go on with, as in the room.
              sessionInProgress: offersContinue,
              sessionExport: null,
              debugRoom: false,
            },
            dark,
            hallway: true,
            scope: launch.scope,
            data,
          },
          bound,
          {
            current,
            closed,
            committing: () => {},
            replacedShown: async () => void (changed = true),
            playingElsewhere,
            epoch: () => null,
          },
        ),
      );
  } catch {
    // The dialog could not be downloaded, or Clear was refused: the hallway stays as it is.
  } finally {
    savedOpen = false;
    button.removeAttribute("aria-disabled");
    // A read meanwhile, as at a wake, rebuilt the hallway: focus goes to the room's Saved data, as to the button it
    // replaced, or to its first choice where its Saved data went.
    if (!button.isConnected)
      (
        hall.layer.querySelector<HTMLElement>(
          `.hallway-saved[data-hallway-room="${room}"] summary`,
        ) ?? hall.layer.querySelector<HTMLElement>(`button.primary[data-hallway-room="${room}"]`)
      )?.focus();
  }
  if (changed && shownView.kind === "hallway") {
    hallwayReads += 1;
    void showOffer(hallwayReads);
  }
}
/**
 * Clear from the hallway: its question once Clear's review read the Tease (none where a session can continue now), then
 * the commit under the Tease's epoch, where no tab plays it, marking the recordings the next room deletes (`owes`).
 * Resolves whether it cleared: not where the player declined, nor where a session can continue or another tab plays the
 * Tease, which the tabs' check then shows; rejects where its review or commit failed.
 */
async function clearHere(
  ask: (asked: { readonly dark: boolean; readonly hallway: true }) => {
    readonly answer: Promise<boolean>;
  },
  dark: boolean,
  current: () => boolean,
): Promise<boolean> {
  const review = await clearReview(data, launch.scope, bound.build);
  if (review.continueOffered) {
    recheck();
    return false;
  }
  if (!(await ask({ dark, hallway: true }).answer) || !current()) return false;
  const epoch = await data.epoch(launch.scope);
  if (await playingElsewhere(launch.scope)) {
    recheck();
    return false;
  }
  const operationId = randomUuid();
  await clearConfirmed(
    data,
    launch.scope,
    { id: randomUuid(), epoch },
    bound.build,
    operationId,
    digestOf(["saved.clear", review.savedRevision]),
    review,
    data.durable,
    current,
  );
  return true;
}
/**
 * The Debug room's Clear (97821 on #6097): its question, then, where no tab plays the Tease, the commit under its epoch
 * at both revisions of the offer `at` it was pressed on (`PlayerData.clear`'s session form). Resolves whether the
 * hallway reads again: also where the room moved since (`stale`), asking nothing again; not where the player declined
 * or another tab plays the Tease, which the tabs' check then shows.
 */
async function clearDebugRoom(
  at: NonNullable<NonNullable<typeof offered>["debug"]>,
  ask: (asked: { readonly dark: boolean; readonly hallway: true }) => {
    readonly answer: Promise<boolean>;
  },
  dark: boolean,
  current: () => boolean,
): Promise<boolean> {
  if (!(await ask({ dark, hallway: true }).answer) || !current()) return false;
  const epoch = await data.epoch(launch.scope);
  if (await playingElsewhere(launch.scope)) {
    recheck();
    return false;
  }
  try {
    await data.clear(
      scopeOf("debug"),
      { id: randomUuid(), epoch },
      randomUuid(),
      digestOf(["saved.clear", "session", at.kept, at.saved]),
      { keptRevision: at.kept, savedRevision: at.saved, continueOffered: false },
      false,
      true,
    );
  } catch (error) {
    if (!(
      error instanceof Refused &&
      (error.refusal === "stale" || error.refusal === "superseded")
    ))
      throw error;
  }
  return true;
}
/**
 * A press in the hallway: Restart session asks once first, in either room (89087 on #5853; 97671 on #6097); then the
 * room's entry, and the Tease taken. The first Start of a Debug room never made opens on a copy of the Playroom's saved
 * data (DEBUGGER.md "Debug room").
 */
async function enter(choice: Chosen, room: Room) {
  // The offer the press was made on, kept through Restart's question (91351 on #5853, clause 1).
  const at = offered;
  const debug = at?.debug ?? null;
  if (at === null || (room === "debug" && debug === null)) return;
  const chosen: Choice =
    room === "normal"
      ? { entry: choice, kept: at.normal }
      : choice === "start" && !debug!.made
        ? { room, entry: "start", kept: debug!.kept, copied: "saved" }
        : { room, entry: choice, kept: debug!.kept };
  const pressed = [...hall.layer.querySelectorAll("button")];
  for (const each of pressed) each.setAttribute("aria-disabled", "true");
  if (choice === "restart") {
    // A question that could not be downloaded answers as Cancel: the choices come back, and Restart asks again.
    const confirmed = await import("./dialogs").then(
      ({ showRestart }) =>
        showRestart({
          dark: matchMedia("(prefers-color-scheme: dark)").matches,
          // Named where the hallway shows both rooms' groups.
          ...(debug === null ? {} : { room }),
        }),
      () => false,
    );
    // Dropped only where the hallway no longer shows: a read meanwhile, as at a wake, leaves the press, whose offer
    // `act` checks against what is kept (93352 on #6099).
    if (shownView.kind !== "hallway") return;
    if (!confirmed) {
      for (const each of pressed) each.removeAttribute("aria-disabled");
      // The room's Restart session now, which a read meanwhile may have rebuilt, or its first choice where it went.
      return (
        hall.layer.querySelector<HTMLElement>(
          `[data-hallway-room="${room}"][data-hallway-entry="restart"]`,
        ) ?? hall.layer.querySelector<HTMLElement>(`button.primary[data-hallway-room="${room}"]`)
      )?.focus();
    }
  }
  await mark();
  tabs.act(chosen);
}
/**
 * Debug on in the Playroom of `port` (DEBUGGER.md "Debug room"), holding the room as a request does: it reads the Debug
 * room's cut, asks in the frame's theme whether to overwrite a session kept there, and grants the leave that cut to
 * replace, for this lifetime only; a read refused or a Cancel grants nothing (95473 on #6097).
 */
async function debugOn(port: FramePort, dark: boolean) {
  const held = await page.reserve(port);
  if (held === null) return;
  let granted: DebugOn | null = null;
  try {
    const seen = await data.selectedForClear(scopeOf("debug")).catch(() => null);
    if (seen === null) return;
    const { session, reviewed } = seen;
    if (session !== null && !(await held.confirm({ kind: "overwrite", dark }).catch(() => false)))
      return;
    granted = {
      destination: { kept: reviewed.keptRevision, saved: reviewed.savedRevision },
      epoch: port.epoch,
    };
  } finally {
    held.release();
  }
  if (granted !== null && port === shownPort && !port.retired.aborted) void leaveRoom(granted);
}
// The Back that `retire` started, which a press's marker waits for, so that the Back does not take the new marker: the
// next `popstate`, or a second without one, ends the wait.
let traversal: Promise<void> | null = null;
let traversed = () => {};
async function mark() {
  await traversal;
  attempt = crypto.randomUUID();
  if (ended) history.replaceState({ room: attempt }, "");
  else history.pushState({ room: attempt }, "");
  ended = false;
}
/** The press's attempt is over: where the page still shows its marker, it goes back to the hallway's entry. */
function retire() {
  if (attempt === null) return;
  if (markerOf(history.state) === attempt) {
    traversal = new Promise((resolve) => {
      // A Back the browser does not carry out ends the wait as well.
      const safety = setTimeout(() => traversed(), 1_000);
      traversed = () => {
        clearTimeout(safety);
        traversal = null;
        traversed = () => {};
        resolve();
      };
    });
    history.back();
  }
  attempt = null;
}
function markerOf(state: unknown) {
  return typeof state === "object" && state !== null && "room" in state ? state.room : null;
}
/**
 * Exit or Back: a question or dialog of the frame's closes first, once an import's commit under way ended, which a leave
 * must not leave to be refused unseen (92797 on #6099); then the room goes at once, or a press not yet in a room is
 * cancelled. A second Exit during that wait joins it; a second Back is the browser's own, as the first already took the
 * page to the hallway's entry, and leaves the page, as closing the tab would (93264 on #6099). Debug on: `pressed`.
 */
async function leaveRoom(pressed?: DebugOn) {
  if (leaving) return;
  leaving = true;
  try {
    const request = requests.current();
    if (request !== null) {
      // Committed or refused, the leave goes on (92797 on #6099).
      await request.value.committing?.catch(() => {});
      request.value.withdraw();
    }
    tabs.leave(pressed);
  } finally {
    leaving = false;
  }
}
window.addEventListener("popstate", (event) => {
  traversed();
  const marker = markerOf(event.state);
  if (attempt !== null && marker !== attempt) void leaveRoom();
  else if (marker === null && ended) history.back();
  ended = marker !== null && marker !== attempt;
});
