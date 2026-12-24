// The facts of a recording's rows and of its wire (#3040 design round 11): each row read whole, once, in order, and
// what its connection's wire, its lineage and its save give, each known through the row that makes it known.

import {
  everyItem,
  exactly,
  isEventLog,
  isPlainRecord,
} from "../../engine-bridge/argument-checks.js";
import {
  type BridgeReply,
  type BridgeRequest,
  type BuildIdentity,
  isBuildIdentity,
  readRequest,
  readWorkerMessage,
  sameBuild,
} from "../../engine-bridge/protocol.js";
import { SAVE_CONTEXT_VERSION, type SaveContext } from "../../engine-bridge/save-spacing.js";
import { saveDigest } from "../../engine-bridge/save-digest.js";
import { decodeMessage } from "../../engine-bridge/transport.js";
import { isHistoryMarks } from "../../debug/debug-history-marks.js";
import type { PlayerEvent } from "../../runtime/runtime-adapter.js";
import { textSha256 } from "../../../src/text-hash.js";
import { Heap } from "./least-heap.js";
import { chained, exactJson, type ViewMark } from "./recording-journal.js";

/** The bindings of the design report's closed table, by which a span is refused. */
export type Binding =
  | "recording"
  | "rowBounds"
  | "immutableWire"
  | "postedDisposition"
  | "receipt"
  | "accountedPrefix"
  | "descriptorPayload"
  | "saveRequest"
  | "settledCapture"
  | "saveBytes"
  | "saveContext"
  | "saveDigest"
  | "saveLineage"
  | "saveRevision"
  | "saveEventCursor"
  | "eventContents"
  | "artifacts"
  | "saveWitness"
  | "target"
  | "suffix"
  | "fence"
  | "outcome"
  | "catchUp"
  | "random"
  | "candidate";

/** Why a span or its candidate is unavailable: the binding that failed, and the row (or step) it failed at. */
export class Unavailable extends Error {
  override readonly name = "Unavailable";

  constructor(
    readonly binding: Binding,
    readonly cursor: number | null,
    message: string,
  ) {
    super(message);
  }
}

/** One read of a recording, its head and its rows, as storage gave them. */
export interface RecordingSnapshot {
  readonly head: unknown;
  readonly rows: readonly unknown[];
}

/** A reply as its row holds it: decoded, with only the mark of the view it published (`ViewMark`). */
export type RecordedReply =
  | (Omit<Extract<BridgeReply, { ok: true }>, "view"> & { readonly view: ViewMark })
  | Extract<BridgeReply, { ok: false }>;

export const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const isId = (value: unknown): value is number => isCount(value) && value > 0;
const isDigest = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{64}$/u.test(value);
export const isString = (value: unknown): value is string => typeof value === "string";
const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";

/** A receipt triple: a reply by its connection, request ID and row. */
export interface ReceiptRef {
  readonly connection: string;
  readonly id: number;
  readonly ordinal: number;
}

const isReceiptRef = (value: unknown): value is ReceiptRef =>
  isPlainRecord(value) &&
  exactly(value, ["connection", "id", "ordinal"]) &&
  isString(value.connection) &&
  isId(value.id) &&
  isId(value.ordinal);

/** The rows a reader reads, by kind, each checked whole. */
export type Row =
  | {
      readonly kind: "request";
      readonly ordinal: number;
      readonly connection: string;
      readonly id: number;
      readonly posted: boolean;
      readonly message: unknown;
    }
  | {
      readonly kind: "reply";
      readonly ordinal: number;
      readonly connection: string;
      readonly id: number;
      readonly reply: RecordedReply;
    }
  | {
      readonly kind: "events";
      readonly ordinal: number;
      readonly lineage: string;
      readonly from: number;
      readonly through: number;
      readonly events: readonly PlayerEvent[];
    }
  | {
      readonly kind: "witness";
      readonly ordinal: number;
      readonly lineage: string;
      readonly receipt: ReceiptRef;
      readonly revision: number;
      readonly events: number;
      readonly prefix: string;
      readonly publication: string;
      /** The publication itself, kept by a lineage's first and terminal witness, for display only. */
      readonly presentation?: unknown;
    }
  | {
      readonly kind: "save";
      readonly ordinal: number;
      readonly receipt: ReceiptRef;
      readonly session: string;
      readonly witness: number | null;
      readonly prefix: string;
      readonly revision: number;
      readonly delivered: number;
      readonly digest: string;
      readonly work: number;
      readonly closing: number;
    }
  | {
      readonly kind: "savePayload";
      readonly ordinal: number;
      readonly descriptor: number;
      readonly context: Record<string, unknown>;
      readonly save: string;
    }
  | { readonly kind: "thinned"; readonly ordinal: number; readonly descriptor: number }
  | { readonly kind: "continue"; readonly ordinal: number };

const isViewMark = (value: unknown): value is ViewMark =>
  value === null ||
  (isPlainRecord(value) &&
    exactly(value, ["from"]) &&
    (value.from === null || isCount(value.from)));

/** The reply a reply row holds, read as the client read it, with its view's mark; `null` for another value. */
export function readRecordedReply(value: unknown): RecordedReply | null {
  if (!isPlainRecord(value)) return null;
  const read = readWorkerMessage(value);
  if (read?.kind !== "reply") return null;
  if (!read.ok) return read;
  const { view } = read;
  return isViewMark(view) ? { ...read, view } : null;
}

/** Row `value` read whole as its kind, or `null` where it is none of them or not of its own shape. */
function readRow(value: unknown): Row | null {
  if (!isPlainRecord(value)) return null;
  const { kind, ordinal } = value;
  if (!isId(ordinal)) return null;
  // The writer's own mark of a row JSON does not carry exactly: no row a reader uses.
  if (value.inexact === true) return null;
  switch (kind) {
    case "request":
      return exactly(value, ["ordinal", "connection", "kind", "id", "posted", "message"]) &&
        isString(value.connection) &&
        isId(value.id) &&
        isBoolean(value.posted) &&
        (value.posted || value.message === null)
        ? {
            kind,
            ordinal,
            connection: value.connection,
            id: value.id,
            posted: value.posted,
            message: value.message,
          }
        : null;
    case "reply": {
      if (
        !exactly(value, ["ordinal", "connection", "kind", "id", "reply"]) ||
        !isString(value.connection) ||
        !isId(value.id)
      )
        return null;
      const reply = readRecordedReply(value.reply);
      return reply === null || reply.id !== value.id
        ? null
        : { kind, ordinal, connection: value.connection, id: value.id, reply };
    }
    case "events":
      return exactly(value, ["ordinal", "kind", "lineage", "from", "through", "events"]) &&
        isString(value.lineage) &&
        isCount(value.from) &&
        isCount(value.through) &&
        isEventLog(value.events) &&
        value.through - value.from === value.events.length
        ? {
            kind,
            ordinal,
            lineage: value.lineage,
            from: value.from,
            through: value.through,
            events: value.events,
          }
        : null;
    case "witness":
      return exactly(
        value,
        ["ordinal", "kind", "lineage", "receipt", "revision", "events", "prefix", "publication"],
        ["presentation"],
      ) &&
        isString(value.lineage) &&
        isReceiptRef(value.receipt) &&
        isCount(value.revision) &&
        isCount(value.events) &&
        isDigest(value.prefix) &&
        isDigest(value.publication)
        ? {
            kind,
            ordinal,
            lineage: value.lineage,
            receipt: value.receipt,
            revision: value.revision,
            events: value.events,
            prefix: value.prefix,
            publication: value.publication,
            ...("presentation" in value ? { presentation: value.presentation } : {}),
          }
        : null;
    case "save":
      return exactly(value, [
        "ordinal",
        "kind",
        "receipt",
        "session",
        "witness",
        "prefix",
        "revision",
        "delivered",
        "digest",
        "work",
        "closing",
      ]) &&
        isReceiptRef(value.receipt) &&
        isString(value.session) &&
        (value.witness === null || isId(value.witness)) &&
        isDigest(value.prefix) &&
        isCount(value.revision) &&
        isCount(value.delivered) &&
        isDigest(value.digest) &&
        typeof value.work === "number" &&
        Number.isFinite(value.work) &&
        typeof value.closing === "number" &&
        value.closing >= 0 &&
        value.closing <= value.work
        ? {
            kind,
            ordinal,
            receipt: value.receipt,
            session: value.session,
            witness: value.witness,
            prefix: value.prefix,
            revision: value.revision,
            delivered: value.delivered,
            digest: value.digest,
            work: value.work,
            closing: value.closing,
          }
        : null;
    case "savePayload":
      return exactly(value, ["ordinal", "kind", "descriptor", "context", "save"]) &&
        isId(value.descriptor) &&
        isPlainRecord(value.context) &&
        isString(value.save)
        ? { kind, ordinal, descriptor: value.descriptor, context: value.context, save: value.save }
        : null;
    case "thinned":
      return exactly(value, ["ordinal", "kind", "descriptor"]) && isId(value.descriptor)
        ? { kind, ordinal, descriptor: value.descriptor }
        : null;
    // Where a Continue's rows begin (1b): read only as a place no span crosses.
    case "continue":
      return exactly(value, ["ordinal", "kind", "from", "save"]) &&
        (value.from === null || isPlainRecord(value.from)) &&
        (value.save === null || isString(value.save))
        ? { kind, ordinal }
        : null;
    default:
      return null;
  }
}

const isRandomNext = (value: unknown): boolean => value === "random" || value === "untried";

/** Whether `value` is a random history snapshot (`RandomHistorySnapshot`), each site's labels within what it keeps. */
function isHistorySnapshot(value: unknown): boolean {
  return (
    isPlainRecord(value) &&
    exactly(value, ["revision", "sites"]) &&
    isCount(value.revision) &&
    everyItem(
      value.sites,
      (site) =>
        isPlainRecord(site) &&
        exactly(site, ["site", "counts", "complete", "labels", "dropped"]) &&
        isString(site.site) &&
        everyItem(
          site.counts,
          (count) =>
            Array.isArray(count) && count.length === 2 && isString(count[0]) && isId(count[1]),
        ) &&
        isBoolean(site.complete) &&
        everyItem(site.labels, isString) &&
        Array.isArray(site.labels) &&
        site.labels.length <= 1000 &&
        isCount(site.dropped),
    )
  );
}

const isCell = (value: unknown): boolean =>
  isPlainRecord(value) &&
  ((value.kind === "empty" && exactly(value, ["kind"])) ||
    (value.kind === "unavailable" &&
      exactly(value, ["kind", "reason"]) &&
      isString(value.reason)) ||
    (value.kind === "available" &&
      exactly(value, ["kind", "reference", "sidecar"]) &&
      isDigest(value.reference) &&
      isBoolean(value.sidecar)));

const isOrigin = (value: unknown): boolean =>
  isPlainRecord(value) &&
  ((value.kind === "package" && exactly(value, ["kind", "id"]) && isString(value.id)) ||
    (value.kind === "scenario" && exactly(value, ["kind", "name"]) && isString(value.name)));

/** Whether `value` has a save context's version and shape (`SaveContext`), each field and nested field checked. */
function isContextShape(value: unknown): value is SaveContext {
  if (!isPlainRecord(value) || value.version !== SAVE_CONTEXT_VERSION) return false;
  const { random, trace, form, release } = value;
  return (
    exactly(value, [
      "version",
      "owner",
      "planToken",
      "marks",
      "viewingCalls",
      "random",
      "trace",
      "form",
      "release",
      "stepping",
      "lowest",
    ]) &&
    (value.owner === null || isId(value.owner)) &&
    isString(value.planToken) &&
    isHistoryMarks(value.marks) &&
    isBoolean(value.viewingCalls) &&
    isPlainRecord(random) &&
    exactly(random, ["intent", "owner", "control", "bound", "settings", "history", "forgotAt"]) &&
    isCount(random.intent) &&
    isCount(random.owner) &&
    isBoolean(random.control) &&
    isBoolean(random.bound) &&
    everyItem(
      random.settings,
      (site) =>
        Array.isArray(site) && site.length === 2 && isString(site[0]) && isRandomNext(site[1]),
    ) &&
    isHistorySnapshot(random.history) &&
    isCount(random.forgotAt) &&
    isPlainRecord(trace) &&
    exactly(trace, ["on", "intent", "armed"]) &&
    isBoolean(trace.on) &&
    isCount(trace.intent) &&
    isBoolean(trace.armed) &&
    isPlainRecord(form) &&
    exactly(form, ["debug", "cell"]) &&
    isBoolean(form.debug) &&
    isCell(form.cell) &&
    (release === null ||
      (isPlainRecord(release) &&
        exactly(release, ["origin", "reference"]) &&
        isOrigin(release.origin) &&
        isDigest(release.reference))) &&
    isBoolean(value.stepping) &&
    isCount(value.lowest)
  );
}

/**
 * A save's context read whole (`SaveContext`), at revision `revision`, or `null`: of its own version and shape, and
 * consistent across fields: an armed restart only under a trace that is on, Step only in the debug form, the debug form
 * only once loaded, a reset and a control only after an intent, and the earliest accepted basis at most the revision.
 */
function readSaveContext(value: unknown, revision: number): SaveContext | null {
  if (!isContextShape(value)) return null;
  const context = value;
  const consistent =
    (!context.trace.armed || context.trace.on) &&
    (!context.stepping || context.form.debug) &&
    (!context.form.debug || context.form.cell.kind === "available") &&
    context.random.forgotAt <= context.random.intent &&
    (!context.random.control || context.random.intent > 0) &&
    context.lowest <= revision;
  return consistent ? context : null;
}

/** `value` read as the head of a recording in this writer's format, made by `build`; `null` otherwise. */
function readHead(value: unknown, build: BuildIdentity): boolean {
  return (
    isPlainRecord(value) &&
    exactly(value, ["format", "scope", "build"]) &&
    value.format === 1 &&
    isString(value.scope) &&
    isBuildIdentity(value.build) &&
    sameBuild(value.build, build)
  );
}

/** A build of one immutable identity: its commit known and its tree clean. */
const unambiguous = (build: BuildIdentity): boolean =>
  build.commit !== null && build.dirty === false;

/** Where a recording's rows stop being readable: the first row the reader cannot read, and why. */
interface ReadFault {
  readonly binding: Binding;
  readonly ordinal: number;
  readonly message: string;
}

export type RowOf<K extends Row["kind"]> = Extract<Row, { kind: K }>;

/** The index of the first of `sorted`, ascending by `key`, at or above `from`; its length where none is. */
export function firstAt<T>(sorted: readonly T[], from: number, key: (item: T) => number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (key(sorted[middle]!) >= from) high = middle;
    else low = middle + 1;
  }
  return low;
}

export const itself = (value: number) => value;

/** The first of `ordinals`, ascending, above `after`, or `undefined`. */
export function firstAbove(ordinals: readonly number[], after: number): number | undefined {
  return ordinals[firstAt(ordinals, after + 1, itself)];
}

/** The index of the last of `sorted`, ascending, below `limit`; -1 where none is. */
export function lastBelow(sorted: readonly number[], limit: number): number {
  return firstAt(sorted, limit, itself) - 1;
}

/** The least value added under any key at or above a given one: a Fenwick tree over the keys' ranks, from the top. */
class LeastFrom {
  readonly #keys: number[];
  readonly #tree: number[];

  constructor(keys: readonly number[]) {
    this.#keys = [...new Set(keys)].sort((left, right) => left - right);
    this.#tree = new Array<number>(this.#keys.length + 1).fill(Infinity);
  }

  add(key: number, value: number): void {
    const tree = this.#tree;
    for (
      let index = this.#keys.length - firstAt(this.#keys, key, itself);
      index < tree.length;
      index += index & -index
    )
      tree[index] = Math.min(tree[index]!, value);
  }

  /** The least value added under a key at or above `key`; `Infinity` where none is. */
  from(key: number): number {
    let least = Infinity;
    for (
      let index = this.#keys.length - firstAt(this.#keys, key, itself);
      index > 0;
      index -= index & -index
    )
      least = Math.min(least, this.#tree[index]!);
    return least;
  }
}

/**
 * The greatest of a fixed list of numbers over an index range, and the first index in a range whose number is at most a
 * bound: a segment tree of minima and maxima.
 */
class Extremes {
  readonly #size: number;
  readonly #least: Float64Array;
  readonly #greatest: Float64Array;

  constructor(values: readonly number[]) {
    let size = 1;
    while (size < values.length) size *= 2;
    this.#size = size;
    this.#least = new Float64Array(2 * size).fill(Infinity);
    this.#greatest = new Float64Array(2 * size).fill(-Infinity);
    for (let index = 0; index < values.length; index += 1)
      this.#least[size + index] = this.#greatest[size + index] = values[index]!;
    for (let node = size - 1; node > 0; node -= 1) {
      this.#least[node] = Math.min(this.#least[2 * node]!, this.#least[2 * node + 1]!);
      this.#greatest[node] = Math.max(this.#greatest[2 * node]!, this.#greatest[2 * node + 1]!);
    }
  }

  /** The greatest number at indexes `from` through `through`; `-Infinity` where the range is empty. */
  greatest(from: number, through: number): number {
    let most = -Infinity;
    for (
      let left = from + this.#size, right = through + this.#size + 1;
      left < right;
      left >>= 1, right >>= 1
    ) {
      if (left & 1) most = Math.max(most, this.#greatest[left++]!);
      if (right & 1) most = Math.max(most, this.#greatest[--right]!);
    }
    return most;
  }

  /** The first index from `from` and below `before` whose number is at most `bound`; -1 where none is. */
  firstAtMost(from: number, before: number, bound: number): number {
    const search = (node: number, low: number, high: number): number => {
      if (high <= from || low >= before || this.#least[node]! > bound) return -1;
      if (high - low === 1) return low;
      const middle = (low + high) >>> 1;
      const left = search(2 * node, low, middle);
      return left !== -1 ? left : search(2 * node + 1, middle, high);
    };
    return search(1, 0, this.#size);
  }
}

/**
 * A lineage's witnesses and events as every proof reads them: its first witness, the connection and session that names,
 * and the first witness that names another or none; its events rows, each one's end, and the first that does not follow
 * on.
 */
export interface LineageFacts {
  readonly first: number | undefined;
  readonly named: { readonly connection: string; readonly session: string | null } | null;
  readonly other: number | undefined;
  readonly witnesses: readonly number[];
  readonly events: readonly number[];
  readonly through: readonly number[];
  readonly gap: number | undefined;
}

/** A request of a connection's wire with its reply's serials: whether it is a halt, and the session a halt names. */
interface Replied {
  readonly request: RowOf<"request">;
  readonly reply: RowOf<"reply">;
  readonly at: number;
  readonly settled: number;
  readonly halt: boolean;
  readonly session: string | null;
}

/**
 * What every proof over one connection's wire reads, made once (design round 11): each fact with the row through which
 * a read of the rows knows it, so that a proof bounded before that row does not see it.
 */
export interface Wire {
  /** The first row at which the wire does not pair one posted request before its one reply. */
  readonly fault: ReadFault | null;
  readonly requests: ReadonlyMap<number, RowOf<"request">>;
  readonly replies: ReadonlyMap<number, RowOf<"reply">>;
  /** The wire's rows before its fault, and after each, the open posted request of least ID and open halt of least row. */
  readonly positions: readonly number[];
  readonly open: readonly {
    readonly request: { readonly id: number; readonly ordinal: number } | null;
    readonly halt: number;
  }[];
  /** Each session's viewed success replies: every one, those with an event count, and their counts and cursors. */
  readonly viewed: ReadonlyMap<
    string,
    {
      readonly all: number[];
      readonly counted: number[];
      readonly through: Map<number, number>;
      readonly from: Map<number, number | null>;
    }
  >;
  /** The replied requests with serials, by the host's serial at their receipt. */
  readonly replied: readonly Replied[];
  /** The row of each replied request's reply, in `replied`'s order, to find the next inside a bound. */
  readonly repliedRows: Extremes;
  /** Every recorded serial once, ascending, and the greatest over a range of the first reply's row that records each. */
  readonly serials: readonly number[];
  readonly recorded: Extremes;
  /** The first reply that shows a serial twice, two requests run at once, halts out of order, or a reply out of order. */
  readonly suffix: {
    readonly ordinal: number;
    readonly cursor: number | null;
    readonly message: string;
  } | null;
  /** The halts by their serial, and through each, the earliest row by which one is known inside an awaited request. */
  readonly fenceAt: readonly number[];
  readonly fences: readonly number[];
  /** Each session's successful halts by their serial, and through each, the earliest row by which one is known. */
  readonly halted: ReadonlyMap<string, { readonly at: number[]; readonly reply: number[] }>;
}

/**
 * The facts of one connection's wire, `ordinals` its rows in order, read by `rowOf`, with the posted envelopes
 * `envelopes` holds: as `RecordingRead.prove` checked them over the rows through each bound.
 */
function wireOf(
  ordinals: readonly number[],
  rowOf: (ordinal: number) => Row | null,
  envelopes: ReadonlyMap<number, BridgeRequest>,
): Wire {
  // One request per ID, before its one reply.
  let fault: ReadFault | null = null;
  const requests = new Map<number, RowOf<"request">>();
  const replies = new Map<number, RowOf<"reply">>();
  const positions: number[] = [];
  for (const ordinal of ordinals) {
    const row = rowOf(ordinal);
    if (row?.kind === "request") {
      if (requests.has(row.id))
        fault = { binding: "receipt", ordinal, message: `Request ${row.id} is recorded twice.` };
      else requests.set(row.id, row);
    } else if (row?.kind === "reply") {
      const request = requests.get(row.id);
      if (request === undefined || !request.posted || replies.has(row.id))
        fault = {
          binding: "receipt",
          ordinal,
          message: `The reply to request ${row.id} has no one posted request before it.`,
        };
      else replies.set(row.id, row);
    } else
      fault = {
        binding: "immutableWire",
        ordinal,
        message: `Row ${ordinal} of the connection cannot be read.`,
      };
    if (fault !== null) break;
    positions.push(ordinal);
  }

  // The posted requests open after each row: their reply not yet recorded.
  const nextOpen = new Heap<RowOf<"request">>((left, right) => left.id < right.id);
  const haltOpen = new Heap<RowOf<"request">>((left, right) => left.ordinal < right.ordinal);
  const answered = (request: RowOf<"request">, through: number) =>
    (replies.get(request.id)?.ordinal ?? Infinity) <= through;
  const open: Wire["open"][number][] = [];
  for (const ordinal of positions) {
    const row = rowOf(ordinal);
    if (row?.kind === "request" && row.posted)
      (envelopes.get(ordinal)!.op === "halt" ? haltOpen : nextOpen).push(row);
    for (const heap of [nextOpen, haltOpen])
      while (heap.top !== undefined && answered(heap.top, ordinal)) heap.pop();
    const request = nextOpen.top;
    open.push({
      request: request === undefined ? null : { id: request.id, ordinal: request.ordinal },
      halt: haltOpen.top?.ordinal ?? Infinity,
    });
  }

  // The replied requests, in the order the connection sent them, with their serials.
  const inOrder: Replied[] = [];
  for (const request of requests.values()) {
    const reply = replies.get(request.id);
    const evidence = reply?.reply.evidence;
    if (reply === undefined || evidence === undefined) continue;
    const envelope = envelopes.get(request.ordinal)!;
    const halt = envelope.op === "halt";
    inOrder.push({
      request,
      reply,
      at: evidence.serials[0],
      settled: evidence.serials[1],
      halt,
      session: halt ? (envelope.session ?? null) : null,
    });
  }

  // Viewed success replies by session.
  const viewed = new Map<
    string,
    {
      all: number[];
      counted: number[];
      through: Map<number, number>;
      from: Map<number, number | null>;
    }
  >();
  for (const reply of replies.values()) {
    const answer = reply.reply;
    if (!answer.ok || answer.view === null || answer.session === null) continue;
    let session = viewed.get(answer.session);
    if (session === undefined)
      viewed.set(
        answer.session,
        (session = { all: [], counted: [], through: new Map(), from: new Map() }),
      );
    session.all.push(reply.ordinal);
    session.from.set(reply.ordinal, answer.view.from);
    if (answer.eventsThrough !== null) {
      session.counted.push(reply.ordinal);
      session.through.set(reply.ordinal, answer.eventsThrough);
    }
  }

  // The suffix's faults, each known once both replies that show it are recorded.
  let suffix: Wire["suffix"] = null;
  const found = (ordinal: number, cursor: number | null, message: string) => {
    if (suffix === null || ordinal < suffix.ordinal) suffix = { ordinal, cursor, message };
  };
  const seen = new Map<number, number[]>();
  for (const { reply, at, settled } of inOrder)
    for (const serial of [at, settled]) indexed(seen, serial).push(reply.ordinal);
  for (const [serial, rows] of seen)
    if (rows.length > 1) {
      rows.sort((left, right) => left - right);
      found(rows[1]!, rows[1]!, `The host's serial ${serial} is recorded twice.`);
    }
  const ordinary = inOrder.filter((each) => !each.halt);
  const halts = inOrder.filter((each) => each.halt);
  const runs = new LeastFrom(ordinary.map((each) => each.settled));
  for (const { reply, at, settled } of ordinary) {
    const earlier = runs.from(at);
    if (earlier !== Infinity)
      found(
        Math.max(earlier, reply.ordinal),
        reply.ordinal,
        "Two requests ran at once by the host's serials.",
      );
    runs.add(settled, reply.ordinal);
  }
  const taken = new LeastFrom(halts.map((each) => each.at));
  for (const { reply, at } of halts) {
    const earlier = taken.from(at + 1);
    if (earlier !== Infinity)
      found(
        Math.max(earlier, reply.ordinal),
        reply.ordinal,
        "A halt was taken before one sent earlier.",
      );
    taken.add(at, reply.ordinal);
  }
  let previous: number | null = null;
  for (const reply of replies.values()) {
    const evidence = reply.reply.evidence;
    if (evidence === undefined) continue;
    if (previous !== null && evidence.serials[1] < previous) {
      found(reply.ordinal, null, "A reply is recorded before one the host settled earlier.");
      break;
    }
    previous = evidence.serials[1];
  }

  // Halts inside an awaited request: each known once the halt's reply and the earliest such request's are recorded.
  const byAt = (left: Replied, right: Replied) => left.at - right.at;
  const runsByAt = [...ordinary].sort(byAt);
  const haltsByAt = [...halts].sort(byAt);
  const awaited = new LeastFrom(runsByAt.map((each) => each.settled));
  const fences: number[] = [];
  let next = 0;
  for (const { at, reply } of haltsByAt) {
    for (; next < runsByAt.length && runsByAt[next]!.at < at; next += 1)
      awaited.add(runsByAt[next]!.settled, runsByAt[next]!.reply.ordinal);
    const inside = awaited.from(at + 1);
    fences.push(
      Math.min(
        fences.at(-1) ?? Infinity,
        inside === Infinity ? Infinity : Math.max(inside, reply.ordinal),
      ),
    );
  }

  // Successful halts by the session they name.
  const halted = new Map<string, { at: number[]; reply: number[] }>();
  for (const { at, reply, session } of haltsByAt) {
    if (session === null || !reply.reply.ok) continue;
    let ofSession = halted.get(session);
    if (ofSession === undefined) halted.set(session, (ofSession = { at: [], reply: [] }));
    ofSession.at.push(at);
    ofSession.reply.push(Math.min(ofSession.reply.at(-1) ?? Infinity, reply.ordinal));
  }

  const firstRecorded = new Map<number, number>();
  for (const { at, settled, reply } of inOrder)
    for (const serial of [at, settled])
      firstRecorded.set(serial, Math.min(firstRecorded.get(serial) ?? Infinity, reply.ordinal));
  const serials = [...firstRecorded.keys()].sort((left, right) => left - right);
  const replied = [...inOrder].sort(byAt);
  return {
    fault,
    requests,
    replies,
    positions,
    open,
    viewed,
    replied,
    repliedRows: new Extremes(replied.map((each) => each.reply.ordinal)),
    serials,
    recorded: new Extremes(serials.map((serial) => firstRecorded.get(serial)!)),
    suffix,
    fenceAt: haltsByAt.map((each) => each.at),
    fences,
    halted,
  };
}

/**
 * A recording's rows, read once for a host of one build, and the facts of its wires, lineages and saves, each made on
 * its first use: what `RecordingRead` proves, selects and shows from.
 */
export class RecordingFacts {
  /** The snapshot's length: a proof past it is refused before any fault. */
  readonly length: number;
  /** The rows read, each the reader's own copy; `null` for a row the writer marked inexact. */
  readonly rows: (Row | null)[] = [];
  /** The rolling digest before each row, from the head's. */
  readonly prefixes: string[];
  readonly fault: ReadFault | null = null;
  /** Each posted request's envelope, decoded, by its row. */
  readonly envelopes = new Map<number, BridgeRequest>();
  /** The rows of each connection's wire, in order, an inexact one's included. */
  readonly connections = new Map<string, number[]>();
  /** The rows of each lineage's events and of its witnesses, in order. */
  readonly lineages = new Map<
    string,
    { readonly events: number[]; readonly witnesses: number[] }
  >();
  /** The witnesses whose receipt names each connection, in order. */
  readonly witnesses = new Map<string, number[]>();
  readonly saves: number[] = [];
  readonly #continues: number[] = [];
  /** Each connection's wire facts (`wire`), each lineage's (`lineageFacts`), and each connection's witnesses by session. */
  readonly #wires = new Map<string, Wire>();
  readonly #lineageCache = new Map<string, LineageFacts>();
  readonly #sessionWitnesses = new Map<string, Map<string, number[]>>();
  /** Each save's context, validated, and the digest of its payload, by its descriptor's row (`saveFacts`). */
  readonly #saveCache = new Map<
    number,
    { readonly context: SaveContext | null; readonly digest: string }
  >();
  /** The requests and replies that answer them, through the read rows (`paired`). */
  #pairs: { readonly pairs: Map<number, number>; readonly answers: Set<number> } | null = null;

  /** Reads `snapshot` for a host of build `build`; refuses at `recording` a recording of another format or build. */
  constructor(snapshot: RecordingSnapshot, build: BuildIdentity) {
    if (!unambiguous(build) || !readHead(snapshot.head, build))
      fail("recording", null, "The recording is of another format or build, or of no one build.");
    const { rows: stored } = snapshot;
    this.length = Array.isArray(stored) ? stored.length : 0;
    this.prefixes = [textSha256(JSON.stringify(snapshot.head))];
    for (let ordinal = 1; ordinal <= this.length && this.fault === null; ordinal += 1)
      this.fault = this.#read(stored[ordinal - 1], ordinal);
  }

  /** Reads row `ordinal`, `value`, after the rows before it; gives why it cannot, or `null`. */
  #read(value: unknown, ordinal: number): ReadFault | null {
    if (!isPlainRecord(value) || value.ordinal !== ordinal)
      return {
        binding: "rowBounds",
        ordinal,
        message: `Row ${ordinal} is not where the recording's order puts it.`,
      };
    let read: { readonly json: string; readonly exact: boolean };
    try {
      read = exactJson(value);
    } catch {
      // A value JSON cannot write, such as a BigInt that structured cloning kept.
      read = { json: "", exact: false };
    }
    if (!read.exact)
      return {
        binding: "immutableWire",
        ordinal,
        message: `Row ${ordinal} is not what its JSON carries.`,
      };
    this.prefixes.push(chained(this.prefixes[ordinal - 1]!, value.kind, read.json));
    // The reader's own copy, from the JSON it carries exactly: a later change to the snapshot changes nothing read.
    const own: unknown = JSON.parse(read.json);
    const row = readRow(own);
    if (row === null) {
      if (!isPlainRecord(own) || own.inexact !== true)
        return {
          binding: "rowBounds",
          ordinal,
          message: `Row ${ordinal} is no row the reader can read.`,
        };
      // A row the journal marked inexact is read where a proof uses its connection (`immutableWire`).
      if (isString(own.connection)) indexed(this.connections, own.connection).push(ordinal);
      this.rows.push(null);
      return null;
    }
    if (row.kind === "request" && row.posted) {
      let envelope: BridgeRequest | string;
      try {
        // The read's own copy, decoded in place: a nested form's nodes are linked.
        envelope = readRequest(decodeMessage(row.message));
      } catch {
        envelope = "envelope";
      }
      if (typeof envelope === "string" || envelope.id !== row.id)
        return {
          binding: "receipt",
          ordinal,
          message: `Request ${row.id}'s row holds no envelope of it.`,
        };
      this.envelopes.set(ordinal, envelope);
    }
    this.rows.push(row);
    switch (row.kind) {
      case "request":
      case "reply":
        indexed(this.connections, row.connection).push(ordinal);
        break;
      case "events":
        this.#lineage(row.lineage).events.push(ordinal);
        break;
      case "witness":
        this.#lineage(row.lineage).witnesses.push(ordinal);
        indexed(this.witnesses, row.receipt.connection).push(ordinal);
        break;
      case "save":
        this.saves.push(ordinal);
        break;
      case "continue":
        this.#continues.push(ordinal);
        break;
      case "savePayload":
        break;
      // A thinned save is no anchor: no proof or recovery starts from it.
      case "thinned":
        if (this.saves.at(-1) === row.descriptor) this.saves.pop();
        break;
    }
    return null;
  }

  #lineage(lineage: string) {
    let rows = this.lineages.get(lineage);
    if (rows === undefined) this.lineages.set(lineage, (rows = { events: [], witnesses: [] }));
    return rows;
  }

  /** Row `ordinal` read, or `null`. */
  row(ordinal: number): Row | null {
    return ordinal >= 1 ? (this.rows[ordinal - 1] ?? null) : null;
  }

  /** The first Continue's row above `after` and at or before `through`, or `undefined`. */
  fence(after: number, through: number): number | undefined {
    const fence = firstAbove(this.#continues, after);
    return fence !== undefined && fence <= through ? fence : undefined;
  }

  /** Save `save`'s context, validated, and the digest of it with its payload `payload`, made once for every proof. */
  saveFacts(save: RowOf<"save">, payload: RowOf<"savePayload">) {
    let facts = this.#saveCache.get(save.ordinal);
    if (facts === undefined)
      this.#saveCache.set(
        save.ordinal,
        (facts = {
          context: readSaveContext(payload.context, save.revision),
          digest: saveDigest({
            id: save.receipt.id,
            session: save.session,
            revision: save.revision,
            delivered: save.delivered,
            context: payload.context,
            save: payload.save,
          }),
        }),
      );
    return facts;
  }

  /** The facts of connection `connection`'s wire, made on its first use (`wireOf`). */
  wire(connection: string): Wire {
    let wire = this.#wires.get(connection);
    if (wire === undefined)
      this.#wires.set(
        connection,
        (wire = wireOf(
          this.connections.get(connection) ?? [],
          (ordinal) => this.row(ordinal),
          this.envelopes,
        )),
      );
    return wire;
  }

  /**
   * The session of the success reply witness row `row`'s receipt names exactly on its connection's wire before the row,
   * or `null`: a proof bounded at or after the witness sees that reply too.
   */
  #sessionOf(row: RowOf<"witness">): string | null {
    const reply = this.wire(row.receipt.connection).replies.get(row.receipt.id);
    return reply?.ordinal === row.receipt.ordinal && reply.ordinal < row.ordinal && reply.reply.ok
      ? reply.reply.session
      : null;
  }

  /**
   * The lineage's witnesses' facts: the connection and session its first names, and the first witness that names
   * another, or one of no session (`#sessionOf`).
   */
  lineageFacts(lineage: string): LineageFacts {
    let facts = this.#lineageCache.get(lineage);
    if (facts !== undefined) return facts;
    const witnesses = this.lineages.get(lineage)?.witnesses ?? [];
    const named = (ordinal: number) => {
      // EVIDENCE: narrowing: `lineages` lists only witness rows under `witnesses`.
      const row = this.row(ordinal) as RowOf<"witness">;
      return { connection: row.receipt.connection, session: this.#sessionOf(row) };
    };
    const first = witnesses.length > 0 ? named(witnesses[0]!) : null;
    const other = witnesses.find((ordinal) => {
      const { connection, session } = named(ordinal);
      return session === null || connection !== first!.connection || session !== first!.session;
    });
    // The lineage's events: each row's end, and the first row that does not follow on, by position or by sequence.
    const events = this.lineages.get(lineage)?.events ?? [];
    const through: number[] = [];
    let gap: number | undefined;
    let sequence = 0;
    for (const ordinal of events) {
      // EVIDENCE: narrowing: `lineages` lists only events rows under `events`.
      const row = this.row(ordinal) as RowOf<"events">;
      if (
        gap === undefined &&
        (row.from !== (through.at(-1) ?? 0) || (row.events[0]?.sequence ?? Infinity) <= sequence)
      )
        gap = row.ordinal;
      sequence = row.events.at(-1)?.sequence ?? sequence;
      through.push(row.through);
    }
    facts = { first: witnesses[0], named: first, other, witnesses, events, through, gap };
    this.#lineageCache.set(lineage, facts);
    return facts;
  }

  /**
   * The latest witness on connection `connection` before row `before` of a success reply of session `session`, as
   * `#sessionOf` reads it, or `null`: its reply, before it, is before `before` too.
   */
  latestWitness(connection: string, session: string, before: number): number | null {
    let bySession = this.#sessionWitnesses.get(connection);
    if (bySession === undefined) {
      bySession = new Map();
      for (const ordinal of this.witnesses.get(connection) ?? []) {
        // EVIDENCE: narrowing: `witnesses` lists only witness rows.
        const named = this.#sessionOf(this.row(ordinal) as RowOf<"witness">);
        if (named !== null) indexed(bySession, named).push(ordinal);
      }
      this.#sessionWitnesses.set(connection, bySession);
    }
    const witnesses = bySession.get(session) ?? [];
    return witnesses[lastBelow(witnesses, before)] ?? null;
  }

  /**
   * Each answered request's reply, by the request's row, and the replies that answer one: a reply answers the posted
   * request before it that first took its ID on its connection, once; a reply that answers none pairs with nothing.
   */
  paired(): { readonly pairs: Map<number, number>; readonly answers: Set<number> } {
    if (this.#pairs !== null) return this.#pairs;
    const pairs = new Map<number, number>();
    const answers = new Set<number>();
    for (const ordinals of this.connections.values()) {
      const open = new Map<number, number>();
      const taken = new Set<number>();
      for (const ordinal of ordinals) {
        const row = this.row(ordinal);
        if (row?.kind === "request") {
          if (row.posted && !taken.has(row.id)) open.set(row.id, ordinal);
          taken.add(row.id);
        } else if (row?.kind === "reply") {
          const request = open.get(row.id);
          if (request === undefined) continue;
          open.delete(row.id);
          pairs.set(request, ordinal);
          answers.add(ordinal);
        }
      }
    }
    return (this.#pairs = { pairs, answers });
  }

  /** The reply row that answers request row `request`, read, or `null`. */
  answer(request: number): RowOf<"reply"> | null {
    const reply = this.row(this.paired().pairs.get(request) ?? 0);
    return reply?.kind === "reply" ? reply : null;
  }

  /** The successful reply witness row `witness`'s receipt names, where that reply answers a request, or `null`. */
  receiptOf(
    witness: RowOf<"witness"> | RowOf<"save">,
  ): Extract<RecordedReply, { ok: true }> | null {
    const { connection, id, ordinal } = witness.receipt;
    const reply = this.row(ordinal);
    if (
      ordinal >= witness.ordinal ||
      reply?.kind !== "reply" ||
      reply.connection !== connection ||
      reply.id !== id ||
      !this.paired().answers.has(ordinal) ||
      !reply.reply.ok
    )
      return null;
    return reply.reply;
  }
}

/** The list `map` holds under `key`, made where it holds none. */
function indexed<K, V>(map: Map<K, V[]>, key: K): V[] {
  let list = map.get(key);
  if (list === undefined) map.set(key, (list = []));
  return list;
}

/** Refuses the span by `binding` at `cursor` (`Unavailable`). */
export function fail(binding: Binding, cursor: number | null, message: string): never {
  throw new Unavailable(binding, cursor, message);
}
