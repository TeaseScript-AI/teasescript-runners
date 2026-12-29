<script setup lang="ts">
import {
  computed,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  shallowRef,
  watch,
  type Directive,
} from "vue";
import { useEventListener, usePreferredReducedMotion } from "@vueuse/core";
import { ArrowDown } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import {
  ConversationEntrances,
  ConversationGlide,
} from "../../../presentation/conversation-motion.js";
import type {
  PlayerTranscriptEntryPresentation,
  PlayerSpeakerPresentation,
} from "../../../presentation/model.js";
import TranscriptMessage from "./TranscriptMessage.vue";
import ConversationScrollbar from "./ConversationScrollbar.vue";
import { conversationKey, focusKind } from "./conversationKeys";
import { displayedAt, displayedLength, displayedList, rowKey } from "./displayedList";
import { provideLinkPreview } from "./linkPreview";
import { recordSpeakerAvatarMessage, speakerAvatarPalette } from "./speakerAvatar";
import { adjoins, isProse, shownEntryIndex, shownPosition } from "./transcriptPresentation";
import { ConversationWindow } from "./conversationWindow";
import { readerAfterMove, showsReturn, travelled, type Reader } from "./conversationFollow";
import { playerPointerModality } from "@/shell/usePlayerKeyboardFocus";

const props = defineProps<{
  entries: readonly PlayerTranscriptEntryPresentation[];
  speakers: Readonly<Record<string, PlayerSpeakerPresentation>>;
  revision?: number;
  /** The revision through which updates show directly, like history: what development time jumps published. */
  jumpedRevision?: number;
  bottomInset?: number;
  /**
   * The indexes of the removed messages among `entries`, in ascending order. The conversation leaves them out: its
   * positions, which its window counts, skip them.
   */
  removedRows?: readonly number[];
  /**
   * Where the later messages of a point Debug's rewind shows begin among `entries`, after what the point reached, or
   * `null`: the point's own controls then stand before them.
   */
  laterFrom?: number | null;
  /** Whether Debug's rewind holds the session: the conversation then draws nothing behind its bar and the composer. */
  held?: boolean;
  /**
   * The answer the player just gave, shown after the entries until the entry with its `renderKey` arrives, which takes
   * its row and element over (docs/ui/playroom-ui/ANSWER-AND-USE-DIALOGS.md "Composer and foreground interactions").
   */
  pending?: PlayerTranscriptEntryPresentation | null;
}>();
// `moved`: a conversation key moved the view, as the player's own scrolling.
const emit = defineEmits<{ space: [event: KeyboardEvent]; returned: []; moved: [] }>();
provideLinkPreview();
type Entry = PlayerTranscriptEntryPresentation;
// The rows the conversation shows: the entries, then the pending answer until its entry arrives (`displayedList`).
const listed = displayedList();
function list() {
  return listed(props.entries, props.pending ?? null);
}
function entryAt(index: number): Entry | undefined {
  return displayedAt(list(), index);
}
/** The row key of the pending answer while it shows. */
function shownPendingKey(): string | null {
  const tail = list().tail;
  return tail === null ? null : rowKey(tail);
}
const NO_REMOVED_ROWS: readonly number[] = Object.freeze([]);
function currentRemovedRows(): readonly number[] {
  return props.removedRows ?? NO_REMOVED_ROWS;
}
// The index among the entries of the entry the conversation shows at `position`.
function entryIndexAt(position: number): number {
  return shownEntryIndex(currentRemovedRows(), position);
}
function shownCount(): number {
  return displayedLength(list()) - currentRemovedRows().length;
}
function keyAt(position: number): string {
  return rowKey(entryAt(entryIndexAt(position))!);
}
const avatarOrdinals = reactive(new Map<string, number>());
let assignedEntries = props.entries;
let assignedThrough = 0;
const avatarMessageCounts = Array<number>(speakerAvatarPalette.length).fill(0);
function avatarIdentity(speakerId: string): string {
  return props.speakers[speakerId]?.identityId ?? speakerId;
}
watch(
  [() => props.entries, () => props.entries.length, () => props.revision],
  () => {
    if (props.entries !== assignedEntries || props.entries.length < assignedThrough) {
      avatarOrdinals.clear();
      assignedEntries = props.entries;
      assignedThrough = 0;
      avatarMessageCounts.fill(0);
    }
    for (let index = assignedThrough; index < props.entries.length; index += 1) {
      const entry = props.entries[index]!;
      if (entry.kind !== "message" || entry.speakerId === "user") continue;
      recordSpeakerAvatarMessage(
        avatarOrdinals,
        avatarMessageCounts,
        avatarIdentity(entry.speakerId),
        entry.presentation?.kind !== "prose",
      );
    }
    assignedThrough = props.entries.length;
  },
  { immediate: true },
);
// Whether the entry at `index` is a grey future message of Debug's rewind.
function future(index: number): boolean {
  const entry = entryAt(index);
  return entry?.kind === "message" && entry.future === true;
}
const scrollElement = ref<HTMLDivElement | null>(null);
const contentElement = ref<HTMLElement | null>(null);
const historyElement = ref<HTMLElement | null>(null);
const listElement = ref<HTMLElement | null>(null);
const thumb = ref<InstanceType<typeof ConversationScrollbar> | null>(null);
const foregroundElement = ref<HTMLElement | null>(null);
// The point's controls stand at the end, or in the first later row of a point Debug's rewind shows: one at a time.
function placeForeground(element: unknown) {
  foregroundElement.value = element instanceof HTMLElement ? element : null;
}
// Where a point Debug's rewind shows has later messages, the row they begin at; its own controls stand before them.
const laterPosition = computed(() =>
  props.laterFrom === null || props.laterFrom === undefined
    ? null
    : shownPosition(currentRemovedRows(), props.laterFrom),
);

// The window (`conversationWindow.ts`) and what Vue draws of it: the rows it mounts, the rows kept wherever they are
// (`keptPositions`), and the room before each run of rows and after the last.
const rowsWindow = new ConversationWindow();
interface Layout {
  readonly positions: readonly number[];
  readonly gaps: readonly number[];
  readonly after: number;
}
const layout = shallowRef<Layout>({ positions: [], gaps: [], after: 0 });
// Where each pointer's press on the conversation began, until its release: the click comes after it.
const pressed = new Map<number, Element>();
/**
 * The rows mounted wherever they are, which unmounting would take from the player, up to one window's capacity, in this
 * order: Debug's point (its controls), the focused row, each pointer's pressed row, the first and last rows of each of
 * the selection's ranges, then the rows between them. A row stops being held without a placement of its own.
 */
function keptPositions(): Set<number> {
  const kept = new Set<number>();
  const keep = (position: number | null) => {
    if (position !== null && position >= 0 && kept.size < rowsWindow.capacity) kept.add(position);
  };
  const later = laterPosition.value;
  if (later !== null) [later - 1, later].forEach(keep);
  const list = listElement.value;
  if (list === null) return kept;
  for (const node of [document.activeElement, ...pressed.values()]) {
    const row = node?.closest<HTMLElement>(".transcript-entry");
    if (row !== null && row !== undefined && list.contains(row)) keep(positionOf(row));
  }
  const selection = document.getSelection();
  // Each of its ranges: Firefox keeps one per passage selected with Control.
  const ranges: Range[] = [];
  for (let at = 0; at < (selection?.rangeCount ?? 0); at += 1) {
    const range = selection?.getRangeAt(at);
    if (range !== undefined && !range.collapsed && range.intersectsNode(list)) ranges.push(range);
  }
  if (ranges.length === 0) return kept;
  // Each range's first and last mounted rows.
  const rows = [...list.querySelectorAll<HTMLElement>(".transcript-entry")].map((row) => ({
    row,
    position: positionOf(row),
  }));
  const spans: [number, number][] = [];
  for (const range of ranges) {
    let [first, last] = [Infinity, -Infinity];
    for (const { row, position } of rows)
      if (position !== null && range.intersectsNode(row))
        [first, last] = [Math.min(first, position), Math.max(last, position)];
    if (first <= last) spans.push([first, last]);
  }
  for (const [first, last] of spans) [first, last].forEach(keep);
  for (const [first, last] of spans)
    for (
      let position = first + 1;
      position < last && kept.size < rowsWindow.capacity;
      position += 1
    )
      keep(position);
  return kept;
}
// A mounted row's position now: where it was drawn, or the nearest with its key after a removal moved it; none once
// its message is gone.
function positionOf(row: HTMLElement): number | null {
  const key = row.dataset.rowKey;
  const drawn = Number(row.dataset.index);
  const count = rowsWindow.count;
  for (let distance = 0; distance < count; distance += 1)
    for (const position of [drawn - distance, drawn + distance])
      if (position >= 0 && position < count && keyAt(position) === key) return position;
  return null;
}
function syncWindow() {
  const { first, last, count } = rowsWindow;
  const positions: number[] = [];
  for (let position = first; position < last; position += 1) positions.push(position);
  for (const position of keptPositions())
    if (position >= 0 && position < count && (position < first || position >= last))
      positions.push(position);
  positions.sort((left, right) => left - right);
  const gaps = positions.map((position, at) =>
    at === 0 ? rowsWindow.before : rowsWindow.sum(positions[at - 1]! + 1, position),
  );
  let after = rowsWindow.after;
  // With rows kept beyond the window, the room before the first and after the last are the window's totals less those
  // rows and the room between them: each row between a kept row and the window is summed once, none beyond.
  if (positions.length > last - first) {
    let lead = rowsWindow.before;
    for (let at = 0; positions[at]! < first; at += 1)
      lead -= rowsWindow.height(positions[at]!) + gaps[at + 1]!;
    for (let at = positions.length - 1; positions[at]! >= last; at -= 1)
      after -= rowsWindow.height(positions[at]!) + gaps[at]!;
    gaps[0] = lead;
  }
  const next = { positions, gaps, after };
  const current = layout.value;
  if (
    current.after !== next.after ||
    current.positions.length !== positions.length ||
    positions.some(
      (position, at) => current.positions[at] !== position || current.gaps[at] !== gaps[at],
    )
  )
    layout.value = next;
}
// Each drawn row with the index of its entry among `entries`, which removed messages may make larger than its position.
const rows = computed(() => {
  void props.revision; // The session's store changes entries in place and raises the revision.
  const { positions, gaps } = layout.value;
  return positions.map((position, at) => {
    const index = entryIndexAt(position);
    const entry = entryAt(index)!;
    return { position, index, entry, key: rowKey(entry), gap: gaps[at]! };
  });
});
// Grouping compares the shown neighbours of the row at `position`: the messages around a removed one adjoin.
function continues(position: number) {
  return adjoins(entryAt(entryIndexAt(position)), entryAt(entryIndexAt(position - 1)));
}
function continued(position: number) {
  return adjoins(entryAt(entryIndexAt(position)), entryAt(entryIndexAt(position + 1)));
}

// What live play adds enters; while the reader follows, the conversation glides up to make room (docs/ui/playroom-ui/
// READ-AND-SCROLL-THE-CONVERSATION.md "Entering content"). History shows directly: at mount (a new session, a restored
// state, a point Debug's rewind shows), an empty transcript's first entries, another list of entries, development time
// jumps, and more than can enter: many entries at once or, while following, more than a viewport of new content.
const ENTERING_AT_MOST = 8;
// How long after a live update the moves that follow it still glide.
const LIVE_UPDATE_MS = 250;
// How long after its last scroll event the view counts as scrolling: Return to latest waits for it.
const SCROLLING_MS = 150;
// How many frames a wheel that can still move the view is waited for (`hold`): on a busy machine its travel showed by the
// second frame, now and then later (#7698).
const LATE_WHEEL_FRAMES = 6;
const reducedMotion = usePreferredReducedMotion();
const entrances = new ConversationEntrances(() => performance.now());
const glide = new ConversationGlide(
  () => performance.now(),
  () => room,
);
let liveUntil = 0;
function gliding() {
  return performance.now() < liveUntil && !touching.value && reducedMotion.value !== "reduce";
}

// Who reads (`conversationFollow.ts`), and what the conversation knows of the view from its last placement: the
// offset it left the view at, the view's height, the offset that shows the end, where the list starts, and the least
// height the content keeps for that end's range (`place`).
const reader = ref<Reader>("following");
let knownTop = 0;
let room = 0;
let end = 0;
// How far above the end a follower's own scroll back within the latest region left the view, which stays there until
// something new brings the end: put back at once, a slow scroll would never get out of the region. Something new that
// comes in under way waits (`endOwed`) until the scroll has rested `SCROLLING_MS`, which its timer reports.
let shortOfEnd = 0;
let endOwed = false;
let restTimer: number | undefined;
let listTop = 0;
let floor = 0;
// The wheel's hold (`hold`): its frame request, or 0.
let holdFrame = 0;
// The reports a hold kept back, which the next placement measures.
let keptReports: ResizeObserverEntry[] = [];
// The element keyboard focus reached while a wheel's or focus's hold waits (`onFocusIn`), for the placement after it.
let focusHeld: Element | null = null;
// The end of the range a wheel was turned in, while that wheel's own travel goes on (`onWheel`, `onScroll`): WebKit
// animates a notch over many frames, so its later frames are judged, and kept reachable, in that range.
let wheelEnd: number | null = null;
// Whether the rows were counted again (`reset`) since the last placement, so that a position names other text.
let recounted = false;
// What the next placement must also take in: an update, a new clearance below.
let updated = false;
let insetChanged = false;
// Where the text read stood at the last placement, from the view's top row down: a row's key and the offset in the
// content of its text (`data-row-anchor`), or of its top where it was not drawn. The first still drawn keeps its text.
let anchors: { readonly key: string; readonly top: number; readonly text: boolean }[] = [];
// A scroll key's move under way: `step` px from row `position`'s top plus `within`, as far as the view reaches; `asked`
// is the offset last asked of the browser, or that the next frame asks (`place`). With no row there, `key` is null and
// the origin the list's top.
let keyMove: {
  position: number;
  key: string | null;
  readonly within: number;
  step: number;
  asked: number;
} | null = null;
const touching = ref(false);
// A thumb or a track press held (`ConversationScrollbar`'s `held`).
const pressing = ref(false);
// The thumb's track at the last placement, which a held drag keeps its scale by.
let shownTrack = 0;
const scrolling = ref(false);
const distance = ref(0);
const viewHeight = ref(0);
const scrolled = ref(false);
let scrollingTimer: number | undefined;
// Debug's rewind: a point shown opens on what it reached and its own controls, with the caption and the first later
// message where they fit, else below them in the same scroll; once for each point shown, so a refused Forward keeps the
// creator's scroll, and nothing follows the end meanwhile. It opens until the view rests there, or the creator moves
// it: a wheel, a pointer or touch going down, a scrolling key.
let pointOpening = props.laterFrom !== null && props.laterFrom !== undefined;
// Whether a placement waits for an input's hold (`place`).
const deferring = ref(false);

const showLatest = computed(
  () =>
    !touching.value &&
    !pressing.value &&
    !deferring.value &&
    showsReturn(distance.value, viewHeight.value, scrolling.value),
);

// A layout report: each placement runs in one, after layout and before paint, so it reads no layout the browser has
// not already made. A report is asked for after every update and scroll, and every row mounted brings one. A row's
// entrance starts as it mounts, so that the frame it first shows in already draws it entering.
const observer = new ResizeObserver((changes) => place(changes));
const vSize: Directive<HTMLElement> = {
  mounted: (row) => {
    observer.observe(row, { box: "border-box" });
    entrances.play(row.dataset.rowKey ?? "", row);
  },
  beforeUnmount: (row) => observer.unobserve(row),
};
function requestReport() {
  const view = scrollElement.value;
  if (view === null) return;
  observer.unobserve(view);
  observer.observe(view);
}
function clamp(top: number) {
  return Math.min(Math.max(top, 0), end);
}
function rowTop(position: number) {
  return listTop + rowsWindow.offsetOf(position);
}
/** Where the text of a drawn row starts below its top: its `data-row-anchor`, else its top. */
function textOffset(row: HTMLElement): number {
  const text = row.querySelector("[data-row-anchor]");
  return text === null ? 0 : text.getBoundingClientRect().top - row.getBoundingClientRect().top;
}
/** The view's writes of its own, which the next placement does not take for the reader's. */
function write(top: number) {
  const view = scrollElement.value;
  knownTop = clamp(top);
  view?.scrollTo({ top: knownTop, behavior: "instant" });
}
function keyDestination(move: NonNullable<typeof keyMove>) {
  return clamp(rowTop(move.position) + move.within + move.step);
}
function askKeyMove(move: NonNullable<typeof keyMove>) {
  move.asked = keyDestination(move);
  // The browser's own smooth scroll, as a key's move is where the conversation leaves keys to the browser; at once for
  // a player who asked for reduced motion (#8476).
  const behavior = reducedMotion.value === "reduce" ? "instant" : "smooth";
  scrollElement.value?.scrollTo({ top: move.asked, behavior });
}
/** Puts the view at `top` as the player's own travel, which the next report judges: Home, a key's move landed. */
function travel(top: number) {
  scrollElement.value?.scrollTo({ top: clamp(top), behavior: "instant" });
  requestReport();
}
/** Ends a key's move under way at once at its destination, before anything else moves the view. */
function landKeyMove() {
  const move = keyMove;
  keyMove = null;
  if (move !== null) travel(keyDestination(move));
}

/**
 * Puts the view where the reader is, once each layout report (during a hold, once after it, on the reports kept): first
 * what the player's travel since the last landing decides, then the follower at the end, the key's move on its way,
 * Debug's point where it opens, and anyone else with the text they read where it was. Then the window mounts the rows
 * the view shows and the thumb moves.
 */
function place(changes: readonly ResizeObserverEntry[] = []) {
  const view = scrollElement.value;
  const history = historyElement.value;
  if (view === null || history === null || view.clientHeight === 0) return;
  // Where the view is, read before this report moves anything.
  const actual = view.scrollTop;
  const previousRoom = room;
  const previousEnd = end;
  const previousListTop = listTop;
  room = view.clientHeight;
  listTop = history.offsetTop;
  // The history's own end, its clearance included: the floor may keep the view's range longer.
  end = Math.max(0, Math.min(view.scrollHeight, listTop + history.offsetHeight) - room);
  // Travel since the last landing, in that landing's range, is the player's: a scroll, a key's smooth scroll or its
  // landing, Home, a drag. The floor kept that range, so no shorter one clamped it; a bounce past an edge is none.
  const observed = Math.min(Math.max(actual, 0), Math.max(end, previousEnd, wheelEnd ?? 0));
  const moved = travelled(knownTop, observed);
  // A wheel's travel has ended, a report with no travel past its hold, or it moved nothing: its range no longer holds.
  if (wheelEnd !== null && holdFrame === 0 && !moved) wheelEnd = null;
  // While a wheel has not moved the view yet (`hold`), and while a finger, the thumb or a track press is held, through
  // its release, cancel or lost capture, the report waits whole, on the last landing: its end, lead, rows as counted and
  // the text read there, which the player's travel is then judged and placed against. The rows in view mount; a held
  // input's travel moves the thumb, at the scale it was pressed at.
  if ((holdFrame !== 0 && !moved) || touching.value || pressing.value) {
    keptReports.push(...changes);
    deferring.value = true;
    [end, listTop, room] = [previousEnd, previousListTop, previousRoom];
    if (moved) thumb.value?.scrolled();
    // The thumb is drawn where a held input has the view, also back at the landing it left.
    if (moved || touching.value || pressing.value)
      thumb.value?.show(actual, end + room, room, shownTrack);
    rowsWindow.ahead(
      rowsWindow.positionAt(actual - listTop),
      rowsWindow.positionAt(actual + room - listTop),
      0,
    );
    syncWindow();
    return;
  }
  deferring.value = false;
  const measured = keptReports.length === 0 ? changes : [...keptReports, ...changes];
  keptReports = [];
  // The text at an offset of the view, where the last placement counted the rows: an edit or a change of the room
  // since moves that text, so a move judged there is placed where its text is now. Where the rows were counted again,
  // none: keys find the text instead.
  const textAt = (top: number) => {
    const position = rowsWindow.positionAt(top - previousListTop);
    return recounted || position >= rowsWindow.count
      ? null
      : { position, within: top - previousListTop - rowsWindow.offsetOf(position) };
  };
  // The text the player's travel reached, and a key's move under way where it lands (`asked`, as far as the range went).
  const reached = moved ? textAt(observed) : null;
  const keyLanded = keyMove === null ? 0 : Math.min(keyMove.asked, previousEnd);
  const keyReached = keyMove === null ? null : textAt(keyLanded);
  for (const change of measured) {
    const row = change.target;
    const key = row instanceof HTMLElement ? row.dataset.rowKey : undefined;
    if (!(row instanceof HTMLElement) || key === undefined || !row.isConnected) continue;
    rowsWindow.measured(
      Number(row.dataset.index),
      key,
      change.borderBoxSize[0]?.blockSize ?? row.getBoundingClientRect().height,
    );
  }
  rowsWindow.setRoom(room);
  const drawn = new Map<string, HTMLElement>();
  for (const row of listElement.value?.children ?? [])
    if (row instanceof HTMLElement && row.dataset.rowKey !== undefined)
      drawn.set(row.dataset.rowKey, row);
  // How far the text read moved in the content since the last placement.
  let shift = reached === null ? 0 : rowTop(reached.position) + reached.within - observed;
  if (!moved || recounted)
    for (const anchor of anchors) {
      const row = drawn.get(anchor.key);
      if (row === undefined) continue;
      shift = rowTop(Number(row.dataset.index)) + (anchor.text ? textOffset(row) : 0) - anchor.top;
      break;
    }
  // The player's travel alone shows the thumb (owner, 2026-12-16).
  const from = knownTop;
  if (moved) {
    const rangeEnd = wheelEnd ?? previousEnd;
    reader.value = readerAfterMove(reader.value, knownTop, observed, rangeEnd);
    shortOfEnd = observed < knownTop ? Math.max(0, rangeEnd - observed) : 0;
    window.clearTimeout(restTimer);
    restTimer = window.setTimeout(() => {
      restTimer = undefined;
      requestReport();
    }, SCROLLING_MS);
    knownTop = observed;
    thumb.value?.scrolled();
    endHold();
    // The next frame's report shows whether a wheel's travel goes on, or its range may go: asked for once this one is
    // delivered, as observing the view again within it overruns the observer's loop (WebKit's message).
    if (wheelEnd !== null) requestAnimationFrame(requestReport);
  }
  const base = knownTop;
  // A key's move lands before an update or a change of the room, as if it had ended first: judged where it was asked,
  // in the range and heights of then, and placed where the text it reaches there is now.
  let keyLands = false;
  if (keyMove !== null && (updated || insetChanged || room !== previousRoom)) {
    keyLands = true;
    if (travelled(knownTop, keyLanded)) thumb.value?.scrolled();
    reader.value = readerAfterMove(reader.value, knownTop, keyLanded, previousEnd);
    shift =
      (keyReached === null
        ? keyDestination(keyMove)
        : rowTop(keyReached.position) + keyReached.within) - base;
    keyMove = null;
  }
  endOwed = shortOfEnd > 0 && (endOwed || updated || insetChanged || room !== previousRoom);
  if (endOwed && restTimer === undefined) {
    shortOfEnd = 0;
    endOwed = false;
  }
  updated = false;
  insetChanged = false;
  let target = base + shift;
  const point = laterPosition.value;
  const opening = point === null || !pointOpening ? null : pointEntry(point);
  // Debug's point where it opens; else following keeps the end after every update (owner, 2026-12-16), or how far the
  // player went back from it since.
  if (point !== null && pointOpening) {
    reader.value = "reading";
    if (opening !== null && Math.abs(clamp(opening) - base) < 1) pointOpening = false;
    target = opening ?? target;
  } else if (reader.value === "following" && !touching.value && keyMove === null) {
    target = end - shortOfEnd;
    // A follower's window holds all it may above the end, also once the room is known or a shorter row counted, so
    // those rows are measured before a first move back meets them: one first measured as a notch travels cuts it short.
    rowsWindow.atEnd();
  }
  // Where a wheel's travel goes on, its range holds, so that a shorter one cuts it short only once it ended.
  target = Math.min(Math.max(target, 0), Math.max(end, wheelEnd ?? 0));
  // A key's move landed is written also where the view already is: that ends the browser's smooth scroll, which would
  // go on to where the move was asked.
  if (Math.abs(target - actual) >= 0.5 || keyLands) {
    write(target);
    // Read back while the layout is clean, so that the browser's rounding of this write is no travel.
    knownTop = view.scrollTop;
  }
  // The element keyboard focus reached while the placement waited: the browser judged whether to bring it into view in
  // the view before this placement, so where this one leaves it out of view, it comes into view the browser's way, as
  // the player's own move, which the next report judges.
  const focused = focusHeld;
  focusHeld = null;
  if (focused !== null && focused === document.activeElement && view.contains(focused)) {
    const box = view.getBoundingClientRect();
    const shown = focused.getBoundingClientRect();
    if (shown.top < box.top || shown.bottom > box.bottom) {
      focused.scrollIntoView({ block: "nearest", behavior: "instant" });
      requestReport();
    }
  }
  if (keyMove !== null) {
    const move = keyMove;
    const destination = keyDestination(move);
    const corrected = Math.abs(target - actual) >= 0.5;
    if (corrected && reducedMotion.value !== "reduce") {
      // Chromium at a scale of 175 % drops a smooth scroll asked in one task with an instant one (#9241, played).
      move.asked = destination;
      requestAnimationFrame(() => {
        if (keyMove === move) askKeyMove(move);
      });
    } else if (corrected || Math.abs(destination - move.asked) > 1) askKeyMove(move);
    // It arrives with the view at its destination and every row there drawn, so measured.
    else if (
      Math.abs(actual - destination) <= 1 &&
      rowsWindow.holds(
        rowsWindow.positionAt(actual - listTop),
        rowsWindow.positionAt(actual + room - listTop),
      )
    )
      keyMove = null;
  }
  // The window holds the rows the view shows; a move mounts rows, which brings the next report. Its spare rows go ahead
  // of the reader's scroll in a report that holds the view: a report's later rounds measure only rows deeper than the
  // shallowest it measured, so rows mounted after a report of rows alone would wait a frame.
  const top = rowsWindow.positionAt(target - listTop);
  const travel = measured.some((change) => change.target === view) ? base - from : 0;
  rowsWindow.ahead(top, rowsWindow.positionAt(target + room - listTop), travel);
  syncWindow();
  // The text read now, for the next placement: the rows in view, at least the first below it; drawn rows first, as
  // where the reader scrolled past drawn rows into ones not yet drawn, what moved under the view is the drawn rows.
  const read = [];
  const guessed = [];
  for (
    let position = top;
    position < rowsWindow.count && (position === top || rowTop(position) < target + room);
    position += 1
  ) {
    const key = keyAt(position);
    const row = drawn.get(key);
    if (row === undefined) guessed.push({ key, top: rowTop(position), text: false });
    else read.push({ key, top: rowTop(position) + textOffset(row), text: true });
  }
  anchors = [...read, ...guessed];
  recounted = false;
  // Following, the scroll moved with what the update brought: the conversation glides up to it.
  if (reader.value === "following" && gliding() && Math.abs(target - actual) >= 0.5) {
    const messages = controlsStay && point === null ? listElement.value! : history;
    if (!glide.shift([messages], target - actual - shift)) {
      liveUntil = 0;
      entrances.clear();
    }
  }
  distance.value = Math.max(0, Math.round(end - target));
  viewHeight.value = room;
  scrolled.value = target - listTop > 1;
  shownTrack = room - (props.bottomInset ?? 0);
  thumb.value?.show(target, end + room, room, shownTrack);
  if (point !== null) coverCaption();
  // Last, the view landed in it: the content keeps this range until the next report has seen what the player's input
  // did to the view, so that a shorter range clamps no travel away, nor makes a clamp look like travel; and a wheel's
  // range while its travel goes on.
  const kept = Math.max(end, wheelEnd ?? 0) + room - listTop;
  if (floor !== kept) {
    floor = kept;
    contentElement.value?.style.setProperty("min-block-size", `${floor}px`);
  }
}
onMounted(() => {
  const view = scrollElement.value!;
  observer.observe(view);
  // The clearance below the history and the controls after it change the end.
  observer.observe(historyElement.value!, { box: "border-box" });
  view.addEventListener("scroll", onScroll, { passive: true });
});
onBeforeUnmount(() => {
  observer.disconnect();
  endHold();
  window.clearTimeout(scrollingTimer);
  window.clearTimeout(restTimer);
  entrances.clear();
  glide.stop();
});

// What the last update showed; before the first, nothing, so that the first counts every row and opens at the end.
let shown: {
  readonly entries: readonly Entry[] | null;
  readonly length: number;
  readonly revision: number;
  readonly pending: string | null;
  readonly rows: number;
  readonly removed: number;
} = { entries: null, length: 0, revision: -1, pending: null, rows: 0, removed: 0 };
watch(
  [
    () => props.entries,
    () => props.revision,
    () => props.entries.length,
    shownPendingKey,
    () => currentRemovedRows().length,
  ],
  () => {
    const previous = shown;
    shown = {
      entries: props.entries,
      length: props.entries.length,
      revision: props.revision ?? 0,
      pending: shownPendingKey(),
      rows: shownCount(),
      removed: currentRemovedRows().length,
    };
    const replaced = props.entries !== previous.entries || props.entries.length < previous.length;
    if (replaced || shown.removed !== previous.removed) {
      // Another list, or a removal: every row is counted again, and the window stays on the first text read that is
      // left, found in the same pass, as is the key's move's row.
      const order = new Map(anchors.map((anchor, index) => [anchor.key, index]));
      let at = -1;
      let atOrder = anchors.length;
      let origin = -1;
      recounted = true;
      rowsWindow.reset(shown.rows, (position) => {
        const key = keyAt(position);
        const index = order.get(key);
        if (index !== undefined && index < atOrder) [at, atOrder] = [position, index];
        if (key === keyMove?.key) origin = position;
        return key;
      });
      if (keyMove !== null)
        keyMove.position =
          origin === -1 ? Math.max(0, Math.min(keyMove.position, shown.rows - 1)) : origin;
      if (reader.value === "following") rowsWindow.atEnd();
      else if (at !== -1) rowsWindow.around(at);
    } else {
      // A window that held the list's end keeps it as rows are appended, as far as it still holds the view.
      const heldEnd = rowsWindow.last === rowsWindow.count;
      rowsWindow.replaceFrom(
        previous.rows - (previous.pending === null ? 0 : 1),
        shown.rows,
        keyAt,
      );
      if (heldEnd) rowsWindow.towardEnd(rowsWindow.positionAt(knownTop - listTop));
    }
    updated ||=
      shown.revision !== previous.revision ||
      shown.entries !== previous.entries ||
      shown.pending !== previous.pending ||
      shown.removed !== previous.removed;
    if (!updated) {
      syncWindow();
      return;
    }
    // New content is decided against the entries: those appended to the same list since the last update, and a pending
    // answer when it first shows. An answer that showed before its entry arrived is not new, wherever its entry lands.
    const appended = props.entries
      .slice(previous.length)
      .filter((entry) => rowKey(entry) !== previous.pending);
    const added =
      shown.pending !== null && shown.pending !== previous.pending
        ? [...appended, props.pending!]
        : appended;
    // The first entries of a transcript open it, also when the script shows them only once the host answered.
    const opening = previous.length === 0;
    syncWindow();
    requestReport();
    if (
      opening ||
      reducedMotion.value === "reduce" ||
      replaced ||
      shown.revision <= (props.jumpedRevision ?? -1) ||
      added.length > ENTERING_AT_MOST
    ) {
      liveUntil = 0;
      entrances.clear();
      glide.stop();
      return;
    }
    liveUntil = performance.now() + LIVE_UPDATE_MS;
    entrances.admit(
      added.flatMap((entry) =>
        entry.kind === "message" && entry.future !== true && entry.removed !== true
          ? [rowKey(entry)]
          : [],
      ),
    );
  },
  { flush: "pre", immediate: true },
);
// Only the first point this conversation shows opens: the Playroom keys a conversation by its session's generation.
let pointShown = pointOpening;
watch(laterPosition, (position) => {
  if (position !== null && !pointShown) pointShown = pointOpening = true;
  syncWindow();
  requestReport();
});
watch(
  () => props.bottomInset,
  () => {
    insetChanged = true;
  },
);
// The answer controls of a new interaction enter with the update that shows them; those of a mounted transcript do not,
// and those that stand there already stay in their place while the messages above them glide.
let shownControls: Element | null = null;
let controlsStay = false;
function showControls(live: boolean) {
  const controls = foregroundElement.value?.querySelector("[data-foreground-controls]") ?? null;
  controlsStay = controls !== null && controls === shownControls;
  if (live && !controlsStay && controls instanceof HTMLElement) entrances.enter(controls);
  shownControls = controls;
}
watch(
  [() => props.entries, () => props.revision, shownPendingKey],
  () => {
    showControls(performance.now() < liveUntil);
    // Until the frame, controls that stay would lie lower than they show, and a press on them land beside them (#8027).
    if (updated && controlsStay && reader.value === "following") place();
  },
  { flush: "post" },
);
onMounted(() => showControls(false));

// The caption hides only where an overlay's box would cross its own.
const captionCovered = ref(false);
// A drawn box: its horizontal extent on the page and its vertical one from the scroll content's top.
interface ContentBox {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}
// What `element` draws, its contents only where `contents`, as a box of the scroll content.
function contentBox(element: Element, contents = false): ContentBox {
  let drawn = element.getBoundingClientRect();
  if (contents) {
    const range = document.createRange();
    range.selectNodeContents(element);
    drawn = range.getBoundingClientRect();
  }
  const scroller = scrollElement.value;
  const shift = scroller ? scroller.scrollTop - scroller.getBoundingClientRect().top : 0;
  return {
    left: drawn.left,
    right: drawn.right,
    top: drawn.top + shift,
    bottom: drawn.bottom + shift,
  };
}
// The boxes over the conversation's foot, from the view's top: the overlays' own (the bar, the composer), and Return to
// latest's, where it stands once the view leaves the end (`.return-to-latest`: at the conversation's right edge less
// 0.25rem, 0.5rem above the bottom inset, 2.75rem square); while held, also the whole width the clip hides.
function coverings(withLatest = true): readonly ContentBox[] {
  const scroller = scrollElement.value;
  const history = historyElement.value;
  if (!scroller || !history) return [];
  const view = scroller.getBoundingClientRect();
  const overlay = history
    .closest(".conversation-surface")
    ?.querySelector("[data-conversation-overlay]");
  // Each overlay's drawn boxes: a layout wrapper's, such as the rewind bar's, are its children's.
  const boxes = [...(overlay?.children ?? [])]
    .flatMap((child) => (child.children.length > 0 ? [...child.children] : [child]))
    .map((child) => child.getBoundingClientRect())
    .filter((box) => box.height > 0)
    .map((box) => ({
      left: box.left,
      right: box.right,
      top: box.top - view.top,
      bottom: box.bottom - view.top,
    }));
  if (props.held) {
    const clip = { left: -Infinity, right: Infinity, bottom: view.height };
    boxes.push({ ...clip, top: view.height - (props.bottomInset ?? 0) });
  }
  const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const right = history.getBoundingClientRect().right - 0.25 * rem;
  const bottom = view.height - (props.bottomInset ?? 0) - 0.5 * rem;
  const latest = { left: right - 2.75 * rem, right, top: bottom - 2.75 * rem, bottom };
  return withLatest ? [...boxes, latest] : boxes;
}
// The least scroll offset at which `box` shows above every covering box beside it.
function above(box: ContentBox, covering: readonly ContentBox[]): number {
  const foot = Math.min(
    room,
    ...covering.filter((c) => c.left < box.right && c.right > box.left).map((c) => c.top),
  );
  return box.bottom - foot;
}
function coverCaption() {
  const label = historyElement.value?.querySelector("[data-future-label]");
  const scroller = scrollElement.value;
  if (!label || !scroller) return;
  const offset = scroller.scrollTop;
  // A box placed at a foot meets it to the pixel the layout rounds to, which is no crossing.
  const crosses = (c: ContentBox, box: ContentBox) =>
    c.left < box.right &&
    c.right > box.left &&
    c.top < box.bottom - offset - 0.5 &&
    c.bottom > box.top - offset + 0.5;
  const covering = coverings();
  const caption = contentBox(label);
  captionCovered.value = covering.some((c) => crosses(c, caption));
  // Return to latest hides where it would stand over one of the point's choices, as where none fits clear of it.
  const latest = covering.at(-1);
  latestOverControls.value =
    latest !== undefined &&
    [...(foregroundElement.value?.querySelectorAll("button") ?? [])].some((button) =>
      crosses(latest, contentBox(button)),
    );
}
// Whether Return to latest would stand over one of the point's choices, where it hides.
const latestOverControls = ref(false);
// Where the view opens on the point whose first later row is at `position`, from its drawn rows, or `null` before
// they are. The clear area is what no covering box covers: there the prompt it reached, its controls, the caption and
// the first later message where all fit; else the prompt, controls and caption; else the prompt and controls; else the
// controls, the prompt directly above them. Where these fit only with Return to latest yielding, it yields.
function pointEntry(position: number): number | null {
  const history = historyElement.value;
  const later = history?.querySelector(`.transcript-entry[data-index="${position}"]`);
  const controls = foregroundElement.value;
  const label = later?.querySelector("[data-future-label]");
  const message = later?.querySelector("[data-later-message]");
  if (!message || !controls?.isConnected || !label) return null;
  const prompt = history?.querySelector(
    `.transcript-entry[data-index="${position - 1}"]`,
  )?.lastElementChild;
  const buttons = [...controls.querySelectorAll("button")].map((button) => contentBox(button));
  const choices = buttons.length > 0 ? buttons : [contentBox(controls)];
  const reached = prompt ? [contentBox(prompt, true)] : [];
  const top = Math.min(...[...reached, ...choices].map((box) => box.top));
  const choicesTop = Math.min(...choices.map((box) => box.top));
  const caption = contentBox(label);
  const tiers = [
    [...reached, ...choices, caption, contentBox(message, true)],
    [...reached, ...choices, caption],
    [...reached, ...choices],
  ];
  const fit = (covering: readonly ContentBox[]) => {
    const least = (boxes: readonly ContentBox[]) =>
      Math.ceil(Math.max(...boxes.map((box) => above(box, covering))));
    const fits = tiers.map(least).find((offset) => offset <= top);
    return { fits, controls: least(choices) };
  };
  const beside = fit(coverings());
  const yielding = fit(coverings(false));
  const target =
    beside.fits ??
    yielding.fits ??
    (beside.controls <= choicesTop ? beside.controls : Math.min(yielding.controls, choicesTop));
  return Math.min(Math.max(target, 0), end);
}

// A message changed in place can replace the element inside it that had focus, such as a link. Focus then moves to the
// message itself, without scrolling, and the message is a tab stop only until focus leaves it.
let focusedEntry: string | null = null;
watch(
  () => props.revision,
  () => {
    const active = document.activeElement;
    const entry =
      active instanceof HTMLElement && scrollElement.value?.contains(active)
        ? active.closest<HTMLElement>(".transcript-entry")
        : null;
    focusedEntry = entry?.dataset.messageId ?? null;
  },
  { flush: "pre" },
);
watch(
  () => props.revision,
  () => {
    const id = focusedEntry;
    focusedEntry = null;
    if (
      id === null ||
      (document.activeElement !== null && document.activeElement !== document.body)
    )
      return;
    const entry = scrollElement.value?.querySelector<HTMLElement>(
      `.transcript-entry[data-message-id="${CSS.escape(id)}"]`,
    );
    // A message that left the conversation, such as by `remove()`, has nothing left to focus, so focus moves to the
    // conversation.
    if (entry === null || entry === undefined) {
      scrollElement.value?.focus({ preventScroll: true });
      return;
    }
    entry.tabIndex = -1;
    entry.addEventListener("blur", () => entry.removeAttribute("tabindex"), { once: true });
    entry.focus({ preventScroll: true });
  },
  { flush: "post" },
);

/** Ends what the conversation does of its own for the reader's own move: a key's move lands, no glide goes on. */
function interrupt() {
  pointOpening = false;
  wheelEnd = null;
  landKeyMove();
  liveUntil = 0;
  glide.stop();
}
function onPointerDown(event: PointerEvent) {
  interrupt();
  if (event.target instanceof Element) pressed.set(event.pointerId, event.target);
}
// Each pointer's press released or cancelled anywhere, also outside the page.
for (const type of ["pointerup", "pointercancel"] as const)
  useEventListener(window, type, (event) => pressed.delete(event.pointerId), { capture: true });
useEventListener(window, "blur", () => pressed.clear(), { capture: true });
function onScroll() {
  scrolling.value = true;
  window.clearTimeout(scrollingTimer);
  scrollingTimer = window.setTimeout(() => (scrolling.value = false), SCROLLING_MS);
  requestReport();
}
// A wheel's travel, or the browser's scroll to what keyboard focus reaches (WebKit's, #7060), shows a frame later at the
// earliest. For `frames` frames, a placement waits for it (`place`), so the player's move wins where it shows by
// then; the end asks for the report that catches up. Once a placement waits, no input extends the wait or starts one.
function hold(frames = 2) {
  if (holdFrame !== 0 || deferring.value) return;
  const wait = (left: number) => {
    holdFrame = requestAnimationFrame(() => {
      if (left > 1) return wait(left - 1);
      holdFrame = 0;
      requestReport();
    });
  };
  wait(frames);
}
function endHold() {
  cancelAnimationFrame(holdFrame);
  holdFrame = 0;
}
// Not passive: the browser scrolls for a wheel only after this has run, so a key's move lands before the wheel moves.
function onWheel({ deltaY, deltaMode }: WheelEvent) {
  interrupt();
  wheelEnd = end;
  // A guess: a turn of less than half a pixel moves nothing by itself, though a stream of them can add up to a pixel.
  const turned = deltaMode === WheelEvent.DOM_DELTA_PIXEL ? travelled(0, deltaY) : deltaY !== 0;
  const travels = turned && (deltaY < 0 ? knownTop > 0 : knownTop < end);
  // Each such turn gets its whole wait, also in the wait of one before it that moved nothing.
  if (travels && !deferring.value) endHold();
  hold(travels ? LATE_WHEEL_FRAMES : undefined);
}
// Keyboard focus moved into the conversation. For a player who taps or clicks it holds nothing: neither a press on an
// answer's choice nor the focus a form's field gives back, which `:focus-visible` takes for a key's (#8617).
function onFocusIn(event: FocusEvent) {
  // Not the view or a message focus goes back to after an update, which keeps the view where it is.
  const target = event.target;
  if (
    !(target instanceof Element) ||
    target === scrollElement.value ||
    target.matches(".transcript-entry") ||
    playerPointerModality()
  )
    return;
  focusHeld = target;
  hold();
}
// Whether the last finger down presses an answer button of a follower.
let pressesButton = false;
function onTouchStart(event: TouchEvent) {
  // Such a finger reads nothing: the conversation goes on following, so that the button keeps its place under it, until
  // the browser takes the finger for a scroll (`pointercancel`).
  pressesButton =
    reader.value === "following" &&
    event.target instanceof Element &&
    event.target.closest("[data-foreground-controls] button") !== null;
  if (!pressesButton) touching.value = true;
  interrupt();
  // On what the finger touched, not here: what was taken away meanwhile, as a button whose time ran out, bubbles none.
  for (const type of ["touchend", "touchcancel"] as const)
    event.target?.addEventListener(type, onTouchEnd, { passive: true, once: true });
}
useEventListener(window, "pointercancel", () => {
  if (pressesButton) touching.value = true;
});
// A touch's end, released or cancelled, settles the reader's own move, then the placement that waited.
function onTouchEnd() {
  pressesButton = false;
  touching.value = false;
  requestReport();
}
// A held thumb or track press, and its end: released, cancelled, its capture lost, the page hidden or left.
function onHeld(held: boolean) {
  pressing.value = held;
  if (!held) requestReport();
}
// A page hidden or left while a finger is down ends that hold too, as no touch end may come.
function endTouch() {
  if (touching.value || pressesButton) onTouchEnd();
}
useEventListener(window, "blur", endTouch);
useEventListener(document, "visibilitychange", () => {
  if (document.hidden) endTouch();
});
/** The thumb's drag: the reader's own move. */
function seek(top: number) {
  scrollElement.value?.scrollTo({ top, behavior: "instant" });
}
/**
 * End and Return to latest: following again, whatever moves under way, and the view at the end at once, which shows
 * the thumb where it moves.
 */
function toLatest() {
  endHold();
  wheelEnd = null;
  keyMove = null;
  liveUntil = 0;
  reader.value = "following";
  shortOfEnd = 0;
  const from = knownTop;
  write(end);
  if (travelled(from, knownTop)) thumb.value?.scrolled();
  rowsWindow.atEnd();
  syncWindow();
  requestReport();
}
// A page and a line of the keys that scroll: Chromium's own steps for its keys, seven eighths of the view and 40 px
// (#3564), in every browser.
const PAGE_STEP = 0.875;
const LINE_STEP = 40;
useEventListener(document, "keydown", (event: KeyboardEvent) => {
  const element = scrollElement.value;
  if (element === null || event.defaultPrevented || event.isComposing || event.keyCode === 229)
    return;
  const key = conversationKey(
    focusKind(event.target, element, element.closest(".player-composition")),
    event,
  );
  if (key === null) return;
  event.preventDefault();
  if (key === "none") return;
  if (key === "space") {
    emit("space", event);
    return;
  }
  pointOpening = false;
  if (key === "home") {
    // The first message at the view's top (docs/ui/playroom-ui/ANSWER-AND-USE-DIALOGS.md), as the player's travel.
    keyMove = null;
    liveUntil = 0;
    rowsWindow.around(rowsWindow.positionAt(clamp(listTop) - listTop));
    syncWindow();
    // The first message is the text read now, which its measurement keeps at the top; not the rows left behind.
    if (rowsWindow.count > 0) anchors = [{ key: keyAt(0), top: listTop, text: false }];
    if (travelled(knownTop, clamp(listTop))) emit("moved");
    travel(listTop);
    return;
  }
  if (key === "end") {
    if (travelled(knownTop, end)) emit("moved");
    toLatest();
    return;
  }
  const up = key === "page-up" || key === "line-up";
  const signed =
    (key === "line-up" || key === "line-down" ? LINE_STEP : room * PAGE_STEP) * (up ? -1 : 1);
  liveUntil = 0;
  // A press while the last one's move is under way goes on from where that one goes: the same way, as more of that
  // move, the other way, as a new move from there.
  const move = keyMove;
  if (move !== null && move.step < 0 === up) move.step += signed;
  else {
    const from = move === null ? knownTop : keyDestination(move);
    const position = rowsWindow.positionAt(from - listTop);
    keyMove = {
      position,
      key: position < rowsWindow.count ? keyAt(position) : null,
      within: from - rowTop(position),
      step: signed,
      asked: from,
    };
  }
  // A move that cannot go anywhere is none; its report shows the view where it is.
  if (move === null && !travelled(knownTop, keyDestination(keyMove!))) {
    keyMove = null;
    requestReport();
    return;
  }
  emit("moved");
  askKeyMove(keyMove!);
});
function returnToLatest() {
  toLatest();
  emit("returned");
}
function focusConversation() {
  scrollElement.value?.focus({ preventScroll: true });
}
defineExpose({ focusConversation });
</script>

<template>
  <section
    class="transcript"
    aria-label="Conversation"
    :style="{ '--transcript-bottom-inset': `${bottomInset ?? 0}px` }"
  >
    <!-- One native scroller spans the reading column, both margins and the thumb inside it, so that a wheel moves -->
    <!-- the conversation the same everywhere over it (docs/ui/playroom-ui/LAYOUT-INPUT-AND-THEMES.md). -->
    <div
      ref="scrollElement"
      class="transcript-scroll"
      :class="{ 'transcript-held': held }"
      :data-scrolled="scrolled"
      role="region"
      aria-label="Transcript"
      tabindex="0"
      @wheel="onWheel"
      @focusin="onFocusIn"
      @pointerdown.capture="onPointerDown"
      @touchstart.passive="onTouchStart"
    >
      <div class="transcript-native-overlay">
        <ConversationScrollbar
          ref="thumb"
          :height="viewHeight - (bottomInset ?? 0)"
          @seek="seek"
          @held="onHeld"
        />
      </div>
      <!-- A viewport of leading space keeps even a single message scrollable. -->
      <div class="transcript-lead" aria-hidden="true" />
      <div ref="contentElement" class="transcript-scroll-content">
        <div ref="historyElement" class="transcript-history">
          <div
            ref="listElement"
            role="list"
            :style="{ paddingTop: `${rows[0]?.gap ?? 0}px`, paddingBottom: `${layout.after}px` }"
          >
            <template v-for="(row, at) in rows" :key="row.key">
              <div
                v-if="at > 0 && row.gap > 0"
                aria-hidden="true"
                data-gap
                :style="{ height: `${row.gap}px` }"
              />
              <article
                v-size
                :data-index="row.position"
                :data-message-id="row.entry.id"
                :data-row-key="row.key"
                :data-speaker-id="row.entry.kind === 'message' ? row.entry.speakerId : undefined"
                :role="row.position === laterPosition ? 'none' : 'listitem'"
                :aria-posinset="row.position === laterPosition ? undefined : row.position + 1"
                :aria-setsize="row.position === laterPosition ? undefined : shownCount()"
                class="transcript-entry"
                :data-continues="continues(row.position)"
                :data-prose="isProse(row.entry) || undefined"
                :data-future="future(row.index) || undefined"
              >
                <!-- Debug's rewind: the point's own controls, an item of their own, then the later messages it has -->
                <!-- not reached; the caption is for the eye, and a screen reader hears each one's prefix instead. -->
                <template v-if="row.position === laterPosition">
                  <div :ref="placeForeground" role="listitem" data-point-controls>
                    <slot name="foreground" />
                  </div>
                  <div
                    role="listitem"
                    :aria-posinset="row.position + 1"
                    :aria-setsize="shownCount()"
                  >
                    <p
                      class="future-label"
                      :class="{ invisible: captionCovered }"
                      aria-hidden="true"
                      data-future-label
                    >
                      Later
                    </p>
                    <span class="sr-only">Later:</span>
                    <TranscriptMessage
                      :entry="row.entry"
                      :speakers="speakers"
                      :avatar-ordinal="
                        row.entry.kind === 'message'
                          ? avatarOrdinals.get(avatarIdentity(row.entry.speakerId))
                          : undefined
                      "
                      :continues="continues(row.position)"
                      :continued="continued(row.position)"
                      data-later-message
                    />
                  </div>
                </template>
                <span v-else-if="future(row.index)" class="sr-only">Later:</span>
                <TranscriptMessage
                  v-if="row.position !== laterPosition"
                  :entry="row.entry"
                  :speakers="speakers"
                  :avatar-ordinal="
                    row.entry.kind === 'message'
                      ? avatarOrdinals.get(avatarIdentity(row.entry.speakerId))
                      : undefined
                  "
                  :continues="continues(row.position)"
                  :continued="continued(row.position)"
                />
              </article>
            </template>
          </div>
          <div v-if="laterPosition === null" :ref="placeForeground" data-foreground>
            <slot name="foreground" />
          </div>
        </div>
      </div>
    </div>
    <Button
      v-if="showLatest"
      variant="ghost"
      size="icon"
      class="return-to-latest"
      :class="{ invisible: latestOverControls }"
      aria-label="Return to latest"
      @click="returnToLatest"
      ><ArrowDown class="size-4"
    /></Button>
  </section>
</template>

<style scoped>
.transcript {
  position: relative;
  flex: 1;
  min-height: 0;
  min-width: 0;
  --message-separator: var(--border);
  --transcript-typeface: ui-sans-serif, system-ui, sans-serif;
}
/* One native viewport spans the reading column and both surrounding margins. */
.transcript-scroll {
  position: relative;
  height: 100%;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior-y: contain;
  /* The browser's scroll anchoring would compete with the conversation's own (`place`). */
  overflow-anchor: none;
  scrollbar-width: none;
  outline: none;
}
.transcript-scroll::-webkit-scrollbar {
  display: none;
}
/* On a phone the view is of whole pixels, as `place` counts it: a broken height leaves a sliver at the end that takes
   each finger from a magnified page (#7997). A screen of under two screen pixels to a CSS pixel, a desktop's or a
   tablet's, keeps 100%, as does a browser whose `round()` takes no percentage beside a length (before Chrome 125,
   Safari 17.2, Firefox 118; MDN's data). */
@media (pointer: coarse) and (min-resolution: 2dppx) {
  .transcript-scroll {
    max-height: round(down, 100%, 1px);
  }
}
.transcript-lead {
  /* The view's height, rounded as the view's own `clientHeight` is. */
  height: round(nearest, 100%, 1px);
}
.transcript-scroll-content {
  /* While the conversation glides up to new content, what it draws below its end takes no scroll space. */
  overflow-y: clip;
}
.transcript-scroll:focus-visible {
  outline: 2px solid var(--focus-ring, var(--border-strong));
  outline-offset: -2px;
}
/* Keep transcript contrast intact above the composer, then reduce it across
   the complete composer height while retaining a faint trace to the bottom. */
.transcript-scroll {
  --transcript-top-fade: 0px;
  mask-image:
    linear-gradient(
      to bottom,
      transparent 0,
      black var(--transcript-top-fade),
      black max(var(--transcript-top-fade), calc(100% - var(--composer-top-from-bottom, 0px))),
      rgb(0 0 0 / 20%) calc(100% - var(--composer-bottom-from-bottom, 0px)),
      rgb(0 0 0 / 20%) 100%
    ),
    linear-gradient(
      /* The thumb retains full opacity inside its existing reading gutter. */ to right,
      transparent calc(var(--conversation-offset) + var(--conversation-width) - 8px),
      black calc(var(--conversation-offset) + var(--conversation-width) - 8px),
      black calc(var(--conversation-offset) + var(--conversation-width)),
      transparent calc(var(--conversation-offset) + var(--conversation-width))
    );
}
.transcript-scroll[data-scrolled="true"] {
  --transcript-top-fade: 1rem;
}
/* While held, the bar and the composer take room of their own: the conversation shows only above them. */
.transcript-scroll.transcript-held {
  clip-path: inset(0 0 var(--transcript-bottom-inset, 0px) 0);
}
.transcript-history {
  position: relative;
  width: calc(var(--conversation-width) - 2 * var(--conversation-inline-inset));
  margin-inline-start: calc(var(--conversation-offset) + var(--conversation-inline-inset));
  padding-bottom: var(--transcript-bottom-inset, 0px);
}
.transcript-native-overlay {
  position: sticky;
  top: 0;
  height: 0;
  width: var(--conversation-width);
  margin-inline-start: var(--conversation-offset);
  z-index: 1;
}
/* Messages that glide up come from behind the controls that stay. */
[data-foreground] {
  position: relative;
}
.transcript-entry {
  position: relative;
  width: 100%;
  padding-block: var(--player-entry-gap) 0;
}
.transcript-entry[data-continues="true"] {
  padding-block-start: 3px;
}
.transcript-entry[data-prose] {
  padding-block: 1.75rem 0.75rem;
}
.transcript-entry[data-future] > :not([data-point-controls]) {
  filter: grayscale(1);
  opacity: 0.72;
}
/* The point's controls follow what it reached as live controls follow the last message, then the later rows' gap. */
.transcript-entry:has(> [data-point-controls]) {
  padding-block-start: 0;
}
[data-point-controls] + [role="listitem"] {
  margin-block-start: var(--player-entry-gap);
}
.future-label {
  inline-size: fit-content;
  margin: 0 0 0.5rem;
  font-size: 0.75rem;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text-muted);
}
.return-to-latest {
  position: absolute;
  bottom: calc(var(--transcript-bottom-inset, 0px) + 0.5rem);
  right: calc(
    100% - var(--conversation-offset) - var(--conversation-width) +
      var(--conversation-inline-inset) + 0.25rem
  );
  width: 2.75rem;
  height: 2.75rem;
  border: 1px solid var(--border);
  border-radius: 50%;
  --button-rest: color-mix(in srgb, var(--surface-component) 80%, transparent);
  backdrop-filter: blur(4px);
}
</style>
