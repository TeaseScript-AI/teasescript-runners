import { exactly, isPlainRecord } from "../../engine-bridge/argument-checks.js";
import { type BridgeRequest, type BuildIdentity } from "../../engine-bridge/protocol.js";
import type { SaveContext } from "../../engine-bridge/save-spacing.js";
import { isNativeStackExhaustion } from "../../../src/stack-exhaustion.js";
import { decodeMessage, encodeMessage } from "../../engine-bridge/transport.js";
import { isHistoryMarks } from "../../debug/debug-history-marks.js";
import type { PlayerEvent } from "../../runtime/runtime-adapter.js";
import { textSha256 } from "../../../src/text-hash.js";
import { canonicalJson } from "./publication-witness.js";
import {
  type Binding,
  fail,
  firstAbove,
  firstAt,
  isCount,
  isString,
  itself,
  lastBelow,
  type LineageFacts,
  type ReceiptRef,
  type RecordedReply,
  RecordingFacts,
  type RecordingSnapshot,
  type Row,
  type RowOf,
  Unavailable,
  type Wire,
} from "./recording-facts.js";

/*
 * A recording's reader (#3040 design round 10): from one snapshot of a recording, one save descriptor and one target
 * witness, the span a replay may run (`ProvedSpan`), or the first binding of the report's closed table that the rows do
 * not prove (`Unavailable`). It trusts no row: each it uses is read whole, and each binding is checked once.
 */

/** A request the span replays: its envelope as it was posted, decoded, and the reply its receipt holds. */
export interface SpanStep {
  /** The request's row. */
  readonly ordinal: number;
  readonly envelope: BridgeRequest;
  readonly receipt: RecordedReply;
}

/**
 * A span's steps in execution order, each found and copied when a pass reaches it: a pass that ends early reads no
 * more. A step is named by its place, which only `next` gives.
 */
export interface SpanSteps {
  /** The place of the step after the one at `place` (`-1`: of the span's first), or `null` past the span's last. */
  next(place: number): number | null;
  /** The host's serial at the receipt of the step at `place`, and its request's ID, read without copying the step. */
  receivedAt(place: number): number;
  id(place: number): number;
  /** The step at `place`, copied. */
  at(place: number): SpanStep;
}

const PROVED = Symbol("proved");

/**
 * A span the reader proved (`RecordingRead.prove`): its connection and Worker session, the anchor's save with its validated
 * context, the lineage's events (`events`), the requests whose execution falls between the anchor's reply and the
 * target's, the target, witnessed, and the build it was proved for. Only the reader makes one.
 */
export class ProvedSpan {
  constructor(
    token: typeof PROVED,
    readonly build: BuildIdentity,
    readonly connection: string,
    readonly session: string,
    readonly anchor: {
      readonly id: number;
      readonly revision: number;
      readonly delivered: number;
      /** The save's context, whose release build's load the reader required. */
      readonly context: SaveContext & { readonly release: NonNullable<SaveContext["release"]> };
      readonly save: string;
      /** The host's serial at the anchor's reply's settlement. */
      readonly serial: number;
    },
    readonly target: {
      readonly revision: number;
      readonly eventsThrough: number;
      readonly publication: string;
      readonly serial: number;
    },
    /**
     * The lineage's events from `from` up to `through`, copied, of those its rows hold before `prove`'s `eventsBefore`, at
     * least the target's witness, and before the lineage's first gap in them.
     */
    readonly events: (from: number, through: number) => PlayerEvent[],
    readonly steps: SpanSteps,
  ) {
    if (token !== PROVED) throw new TypeError("Only the recording's reader proves a span.");
    Object.freeze(this);
  }
}

/** `value` copied by native clone, or, nested past its limit, through the transport's flat form (`encodeMessage`). */
function owned<T>(value: T): T {
  try {
    return structuredClone(value);
  } catch (error) {
    if (!isNativeStackExhaustion(error)) throw error;
  }
  // EVIDENCE: validation: decoding the clone of a value's own encoding gives a value of its shape.
  return decodeMessage(structuredClone(encodeMessage(value))) as T;
}

/** The Start or Continue a recovery is of: its first request, by its connection and ID, as the page pinned it. */
export interface Activation {
  readonly connection: string;
  readonly id: number;
}

/**
 * A request whose reply the read rows do not hold: its row, connection and ID, whether it was posted, and its op where it
 * was (an unposted request keeps no message).
 */
export interface Attempt {
  readonly ordinal: number;
  readonly connection: string;
  readonly id: number;
  readonly posted: boolean;
  readonly op: string | null;
}

/** A witness or a save of the activation, by its row, with the serial at which its reply settled. */
export interface Settled {
  readonly ordinal: number;
  readonly serial: number;
}

/** A lineage's first or terminal presentation, with its events through its witness, for display only. */
export interface ShownPresentation {
  readonly witness: number;
  readonly presentation: unknown;
  readonly events: readonly PlayerEvent[];
}

/** A pair the reader checked: what its span is made from (`RecordingRead.prove`). */
interface Checked {
  readonly save: RowOf<"save">;
  readonly payload: RowOf<"savePayload">;
  readonly context: ProvedSpan["anchor"]["context"];
  readonly connection: string;
  readonly wire: Wire;
  readonly anchorSerial: number;
  readonly target: RowOf<"witness">;
  readonly targetSerial: number;
  readonly bound: number;
  readonly lineage: LineageFacts;
}

/** A witness as a save's target: the target the replay checks at its cut, or why the reader refused the pair. */
export type Cut =
  | {
      readonly witness: number;
      readonly target: ProvedSpan["target"];
      readonly refusal?: undefined;
    }
  | { readonly witness: number; readonly target?: undefined; readonly refusal: Unavailable };

/** What a replay checks at a cut: the witness's revision, event end and publication, at the target reply's serial. */
const targetOf = (target: RowOf<"witness">, serial: number): ProvedSpan["target"] => ({
  revision: target.revision,
  eventsThrough: target.events,
  publication: target.publication,
  serial,
});

/** The statuses of a session that has not ended (`publication-witness.ts`). */
const UNENDED = ["ready", "running", "waiting"];
/** A session's statuses (`RuntimeStatus`). */
const STATUSES = [...UNENDED, "halted", "failed"];

const isCountOrNull = (value: unknown) => value === null || isCount(value);

/**
 * Whether `value` has the outer form of a publication's normalized projection (`normalizedPublication`): a state of a
 * session's status, the facts' four, a call view's calls, history marks, and an incident's five. Within a state, fact
 * or call is the writer's type, not checked again (#5660 comment 75295): only a recording altered with its digests
 * recomputed holds another there.
 */
function isPresentation(value: unknown): value is { readonly state: { readonly status: string } } {
  if (!isPlainRecord(value) || !exactly(value, ["state", "facts", "callView", "marks", "incident"]))
    return false;
  const { state, facts, callView, marks, incident } = value;
  return (
    isPlainRecord(state) &&
    isString(state.status) &&
    STATUSES.includes(state.status) &&
    isPlainRecord(facts) &&
    exactly(facts, ["owners", "next", "calls", "steps"]) &&
    isPlainRecord(facts.owners) &&
    (facts.next === null || isPlainRecord(facts.next)) &&
    Array.isArray(facts.calls) &&
    (facts.steps === null || isPlainRecord(facts.steps)) &&
    (callView === null ||
      (isPlainRecord(callView) && exactly(callView, ["calls"]) && Array.isArray(callView.calls))) &&
    isHistoryMarks(marks) &&
    (incident === null ||
      (isPlainRecord(incident) &&
        exactly(incident, ["errorName", "run", "stop", "revision", "eventsThrough"]) &&
        isString(incident.errorName) &&
        isCount(incident.run) &&
        isCount(incident.stop) &&
        isCountOrNull(incident.revision) &&
        isCountOrNull(incident.eventsThrough)))
  );
}

/**
 * One owned read of a recording (design round 11, #3040 comment 74569), by a host of one build: its rows read once, in
 * order, each one's JSON exact and chained into the prefix once, through the row before the first it cannot read, whose
 * ordinal and reason it keeps; and what each proof, recovery's selection, its attempts and its display read of them. A
 * proof sees only the rows through its own bound, as one from a read of only those rows would.
 */
export class RecordingRead {
  readonly #build: BuildIdentity;
  readonly #facts: RecordingFacts;
  /** Each activation's selection, by its connection and ID (`#activation`). */
  readonly #activations = new Map<
    string,
    {
      readonly session: string | null;
      readonly witnesses: readonly Settled[];
      readonly saves: readonly Settled[];
      readonly owned: readonly number[];
      readonly owns: ReadonlySet<number>;
    }
  >();

  /** Reads `snapshot` for a host of build `build`; refuses at `recording` a recording of another format or build. */
  constructor(snapshot: RecordingSnapshot, build: BuildIdentity) {
    this.#facts = new RecordingFacts(snapshot, build);
    this.#build = build;
  }

  /** The pair of the save whose descriptor is row `descriptor` and the witness row `witness`, checked (`prove`). */
  #check(descriptor: number, witness: number): Checked {
    const bound = Math.max(descriptor + 1, witness);
    if (this.#facts.length < bound)
      fail(
        "rowBounds",
        this.#facts.length + 1,
        "The recording ends before the rows the span needs.",
      );
    if (this.#facts.fault !== null && this.#facts.fault.ordinal <= bound)
      fail(this.#facts.fault.binding, this.#facts.fault.ordinal, this.#facts.fault.message);
    const prefixes = this.#facts.prefixes;
    /** Row `ordinal`, read; refused by `binding` where it is no row of its kind. */
    const rowAt = <K extends Row["kind"]>(ordinal: number, kind: K, binding: Binding): RowOf<K> => {
      const row = ordinal <= bound ? this.#facts.row(ordinal) : null;
      if (row?.kind !== kind)
        return fail(binding, ordinal, `Row ${ordinal} is no ${kind} row the reader can read.`);
      // EVIDENCE: narrowing: `row.kind` is `kind`, which names this member of `Row`.
      return row as RowOf<K>;
    };

    // Separate descriptor and payload, each accounted.
    const save = rowAt(descriptor, "save", "descriptorPayload");
    const payload = rowAt(descriptor + 1, "savePayload", "descriptorPayload");
    if (payload.descriptor !== descriptor)
      fail("descriptorPayload", payload.ordinal, "The save's payload names another descriptor.");
    if (save.prefix !== prefixes[descriptor - 1])
      fail(
        "accountedPrefix",
        descriptor,
        "The save's descriptor does not name the rows before it.",
      );
    const target = rowAt(witness, "witness", "target");
    if (target.prefix !== prefixes[witness - 1])
      fail("accountedPrefix", witness, "The witness does not name the rows before it.");
    // A span is one activation's: no Continue's rows begin between its save and its target.
    const across = this.#facts.fence(Math.min(descriptor, witness), Math.max(descriptor, witness));
    if (across !== undefined)
      fail("rowBounds", across, "A Continue lies between the save and the target.");

    // The connection's requests and replies through the bound: one request per ID, before its one reply.
    const { connection } = save.receipt;
    const wire = this.#facts.wire(connection);
    if (wire.fault !== null && wire.fault.ordinal <= bound)
      fail(wire.fault.binding, wire.fault.ordinal, wire.fault.message);
    /**
     * The reply a receipt triple of row `cursor` names: of this connection, by its ID and its row, before `cursor`, which
     * is at or before the bound.
     */
    const replyAt = (receipt: ReceiptRef, binding: Binding, cursor: number) => {
      const reply = wire.replies.get(receipt.id);
      if (
        receipt.connection !== connection ||
        reply?.ordinal !== receipt.ordinal ||
        reply.ordinal >= cursor
      )
        return fail(binding, cursor, "The receipt names no reply of the save's connection.");
      return reply;
    };
    // A replied request's envelope, decoded as its row was read.
    const envelopeOf = (id: number): BridgeRequest =>
      this.#facts.envelopes.get(wire.requests.get(id)!.ordinal)!;

    // The save's request and execution cursor, and the save's revision.
    const anchorReply = replyAt(save.receipt, "saveRequest", descriptor);
    const anchorEnvelope = envelopeOf(save.receipt.id);
    const anchorAnswer = anchorReply.reply;
    if (
      anchorEnvelope.saves !== true ||
      !anchorAnswer.ok ||
      anchorAnswer.evidence === undefined ||
      anchorAnswer.session !== save.session
    )
      fail(
        "saveRequest",
        descriptor,
        "The save follows no recorded success reply that asked for it.",
      );
    // EVIDENCE: narrowing: the check above refused a reply that is not a success with evidence.
    const anchorOk = anchorAnswer as Extract<RecordedReply, { ok: true }>;
    const anchorSerial = anchorOk.evidence!.serials[1];
    if (anchorOk.revision !== save.revision)
      fail("saveRevision", descriptor, "The save's revision is not its reply's.");

    // Save context, bytes' digest identity.
    const { context, digest } = this.#facts.saveFacts(save, payload);
    if (context === null)
      fail("saveContext", payload.ordinal, "The save's context is not one whole context.");
    // Settled capture: the host takes no save while a catch-up's copy is in flight, as one is after the save's own op
    // where that op began one on the release build or stepped one without ending it.
    const { op } = anchorEnvelope;
    if (
      (op === "beginCatchUp" && !context.form.debug) ||
      (op === "stepCatchUp" && anchorOk.result !== "dropped")
    )
      fail("settledCapture", descriptor, "The save was taken while its session's catch-up ran.");
    if (digest !== save.digest)
      fail(
        "saveDigest",
        payload.ordinal,
        "The save's payload does not give its descriptor's digest.",
      );

    // The target, exact: a witness of a viewed success reply of this connection, of its revision and event end.
    const targetReply = replyAt(target.receipt, "target", witness);
    const targetAnswer = targetReply.reply;
    if (
      !targetAnswer.ok ||
      targetAnswer.view === null ||
      !isCount(targetAnswer.view.from) ||
      targetAnswer.view.from > target.events ||
      targetAnswer.evidence === undefined ||
      targetAnswer.revision !== target.revision ||
      targetAnswer.eventsThrough !== target.events
    )
      fail(
        "target",
        witness,
        "The witness is not of a published success reply of its revision and events.",
      );
    // EVIDENCE: narrowing: the check above refused a reply that is not a success with evidence.
    const targetOk = targetAnswer as Extract<RecordedReply, { ok: true }>;
    const targetSerial = targetOk.evidence!.serials[1];
    if (anchorSerial > targetSerial)
      fail("target", witness, "The save was taken after the target's reply.");
    // Nor between the save's reply and the target's, where the save's descriptor came after its target.
    const receipts = this.#facts.fence(
      Math.min(anchorReply.ordinal, targetReply.ordinal),
      Math.max(descriptor, witness),
    );
    if (receipts !== undefined)
      fail("rowBounds", receipts, "A Continue lies between the save's reply and the target's.");

    // Save lineage: the target's receipt names the save's session; every witness of its lineage through the target names
    // the same session on the same connection.
    if (targetOk.session !== save.session)
      fail("saveLineage", witness, "The witness is of another session than the save.");
    const lineage = this.#facts.lineageFacts(target.lineage);
    if (lineage.first! < witness) {
      const { named } = lineage;
      if (named!.connection !== connection || named!.session !== save.session)
        fail("saveLineage", lineage.first!, "The lineage is joined to another session.");
      if (lineage.other !== undefined && lineage.other < witness)
        fail("saveLineage", lineage.other, "The lineage is joined to another session.");
    }

    // The save's witness: the latest witness of its session before the descriptor, or none, as the descriptor names it.
    const latest = this.#facts.latestWitness(connection, save.session, descriptor);
    if (save.witness !== latest)
      fail("saveWitness", descriptor, "The save names another witness than its session's latest.");
    // EVIDENCE: narrowing: `latestWitness` gives only a witness row's ordinal.
    const latestRow = latest === null ? null : (this.#facts.row(latest) as RowOf<"witness">);
    if (
      latestRow !== null &&
      anchorOk.view === null &&
      latestRow.receipt.ordinal >= anchorReply.ordinal
    )
      fail("saveWitness", descriptor, "A viewless save's witness is not of an earlier reply.");

    // Save event cursor: the events the host had handed out at the save's reply; for a session whose earlier
    // publications the recording does not hold, where the next viewed reply continues it.
    const viewed = wire.viewed.get(save.session);
    const counted = viewed?.counted[lastBelow(viewed.counted, anchorReply.ordinal + 1)];
    let cursor = counted === undefined ? null : viewed!.through.get(counted)!;
    if (cursor === null && viewed !== undefined) {
      const next = firstAbove(viewed.all, anchorReply.ordinal);
      if (next !== undefined && next <= targetReply.ordinal) cursor = viewed.from.get(next)!;
    }
    if (cursor !== save.delivered)
      fail(
        "saveEventCursor",
        descriptor,
        "The save's event count is not the host's cursor at its reply.",
      );

    // Event contents: the lineage's events rows, dense from its first event through the target's end.
    const eventRows = lastBelow(lineage.events, witness) + 1;
    if (lineage.gap !== undefined && lineage.gap < witness)
      fail("eventContents", lineage.gap, "The lineage's events have a gap or overlap.");
    const held = eventRows === 0 ? 0 : lineage.through[eventRows - 1]!;
    if (held < target.events || save.delivered > target.events)
      fail("eventContents", witness, "The lineage's events do not reach the target or the save.");

    // Exact artifacts: the save names the load of its plan's release build.
    if (context.release === null)
      fail("artifacts", payload.ordinal, "The save names no load of its plan's build.");

    // Posted disposition: no request posted through the bound whose reply is not recorded through it, where it could
    // have had an effect before the target: a halt sent before the target's reply, or another sent before its request.
    const at = lastBelow(wire.positions, bound + 1);
    const open = wire.open[at];
    const targetEnvelope = envelopeOf(target.receipt.id);
    if (open !== undefined) {
      if (open.request !== null && open.request.id < targetEnvelope.id)
        fail(
          "postedDisposition",
          open.request.ordinal,
          `Request ${open.request.id} was posted, and its outcome is not recorded.`,
        );
      if (open.halt < targetReply.ordinal)
        fail(
          "postedDisposition",
          open.halt,
          `The halt of row ${open.halt} was posted, and its outcome is not recorded.`,
        );
    }
    // Complete suffix: every serial recorded once, ordinary requests one at a time and halts in their order, replies in
    // the order they settled, each fault from the reply that shows it.
    if (wire.suffix !== null && wire.suffix.ordinal <= bound)
      fail("suffix", wire.suffix.cursor, wire.suffix.message);
    // Every serial between the save's and the target's is recorded through the bound: found from those that occur,
    // never by counting up to a recorded serial.
    const { serials, recorded } = wire;
    const from = firstAt(serials, anchorSerial + 1, itself);
    const through = firstAt(serials, targetSerial + 1, itself) - 1;
    if (
      targetSerial > anchorSerial &&
      (through - from !== targetSerial - anchorSerial - 1 ||
        serials[from] !== anchorSerial + 1 ||
        recorded.greatest(from, through) > bound)
    ) {
      // The first that fails, found by halving: past it, every serial skips one or a row past the bound has recorded one.
      let low = from;
      let high = through + 1;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (
          serials[middle] !== anchorSerial + 1 + middle - from ||
          recorded.greatest(from, middle) > bound
        )
          high = middle;
        else low = middle + 1;
      }
      fail(
        "suffix",
        null,
        `The host's serial ${anchorSerial + 1 + low - from} between the save and the target is not recorded.`,
      );
    }
    // Receipt-time fence: no halt up to the target's reply reached the host while an awaited request ran.
    const fenced = wire.fences[lastBelow(wire.fenceAt, targetSerial + 1)];
    if (fenced !== undefined && fenced <= bound)
      fail("fence", null, "A halt reached the host while an awaited request ran.");
    // Settled capture: the host takes no save of a session it halted.
    const halted = wire.halted.get(save.session);
    const haltedBefore = halted?.reply[lastBelow(halted.at, anchorSerial)];
    if (haltedBefore !== undefined && haltedBefore <= bound)
      fail("settledCapture", descriptor, "The save was taken after its session was halted.");

    return {
      save,
      payload,
      context: { ...context, release: context.release },
      connection,
      wire,
      anchorSerial,
      target,
      targetSerial,
      bound,
      lineage,
    };
  }

  /**
   * The span `checked` holds, made: its steps and events copied as a pass reads them, so that nothing done to them
   * changes this read, and a pass that ends early copies no more. Its events are its lineage's rows' before the later of
   * its target and row `eventsBefore`, where those rows follow on (`lineageFacts`).
   */
  #span(checked: Checked, eventsBefore: number): ProvedSpan {
    const { save, payload, context, wire, anchorSerial, target, targetSerial, bound } = checked;
    const { lineage } = checked;
    const eventRows =
      lastBelow(
        lineage.events,
        Math.min(Math.max(eventsBefore, target.ordinal), lineage.gap ?? Infinity),
      ) + 1;
    const { replied } = wire;
    // A step's place: its index among the wire's replied requests, of those received after the save's reply.
    const first = firstAt(replied, anchorSerial + 1, (each) => each.at);
    const last = firstAt(replied, targetSerial + 1, (each) => each.at);
    const envelopes = this.#facts.envelopes;
    const steps: SpanSteps = Object.freeze({
      next(place: number): number | null {
        const following = place < 0 ? first : place + 1;
        if (following < last && replied[following]!.reply.ordinal <= bound) return following;
        // A request whose reply was recorded after the bound is no step of this span: skipped by the index, not walked.
        const index = wire.repliedRows.firstAtMost(following, last, bound);
        return index < 0 ? null : index;
      },
      receivedAt: (place: number) => replied[place]!.at,
      id: (place: number) => replied[place]!.request.id,
      at(place: number): SpanStep {
        const step = replied[place]!;
        return {
          ordinal: step.request.ordinal,
          envelope: owned(envelopes.get(step.request.ordinal)!),
          receipt: owned(step.reply.reply),
        };
      },
    });
    const rowOf = (ordinal: number) => this.#facts.row(ordinal);
    const held = eventRows === 0 ? 0 : lineage.through[eventRows - 1]!;
    // The events of those rows, whatever the target's end: each cut reads the events its own steps handed out.
    // A read from where the last one ended goes on from that one's row; another is searched for.
    let resume = { from: -1, index: 0 };
    const events = (from: number, through: number): PlayerEvent[] => {
      const found: PlayerEvent[] = [];
      const end = Math.min(through, held);
      if (from >= end) return found;
      let index = from === resume.from ? resume.index : firstAt(lineage.through, from + 1, itself);
      for (; index < eventRows; index += 1) {
        // EVIDENCE: narrowing: `lineages` lists only events rows under `events`.
        const row = rowOf(lineage.events[index]!) as RowOf<"events">;
        if (row.from >= end) break;
        // One at a time: a row's events can outnumber the arguments a call takes.
        for (let at = Math.max(from, row.from); at < Math.min(end, row.through); at += 1)
          found.push(row.events[at - row.from]!);
        if (row.through > end) break;
      }
      resume = { from: end, index };
      return owned(found);
    };
    return new ProvedSpan(
      PROVED,
      this.#build,
      checked.connection,
      save.session,
      {
        id: save.receipt.id,
        revision: save.revision,
        delivered: save.delivered,
        context: structuredClone(context),
        save: payload.save,
        serial: anchorSerial,
      },
      targetOf(target, targetSerial),
      events,
      steps,
    );
  }

  /**
   * The span from the save whose descriptor is row `descriptor` to the publication whose witness is row `witness`, the
   * closed table checked over the rows through the later of the witness and the save's payload, in dependency order,
   * with the events of the lineage's rows before row `eventsBefore` too (`#span`). Throws `Unavailable` at the first
   * binding that fails.
   */
  prove(descriptor: number, witness: number, eventsBefore = witness): ProvedSpan {
    return this.#span(this.#check(descriptor, witness), eventsBefore);
  }

  /**
   * Each of `witnesses` as a target of the save whose descriptor is row `descriptor`, checked as `prove` checks it at
   * that pair's own bound: its target, or why the pair is refused (design round 12, #3040 comment 74742). Nothing is
   * copied: the passing pairs' spans are prefixes of the furthest one's.
   */
  cuts(descriptor: number, witnesses: readonly number[]): Cut[] {
    return witnesses.map((witness): Cut => {
      try {
        const { target, targetSerial } = this.#check(descriptor, witness);
        return { witness, target: targetOf(target, targetSerial) };
      } catch (error) {
        if (!(error instanceof Unavailable)) throw error;
        return { witness, refusal: error };
      }
    });
  }

  /**
   * Every request the read rows hold no reply to, in the recording's order, whatever any point (design report 64190):
   * its disposition, and the op its posted envelope names.
   */
  attempts(): Attempt[] {
    const { pairs } = this.#facts.paired();
    const attempts: Attempt[] = [];
    for (const row of this.#facts.rows)
      if (row?.kind === "request" && !pairs.has(row.ordinal))
        attempts.push({
          ordinal: row.ordinal,
          connection: row.connection,
          id: row.id,
          posted: row.posted,
          op: row.posted ? this.#facts.envelopes.get(row.ordinal)!.op : null,
        });
    return attempts;
  }

  /**
   * What recovery of activation `activation` may try, each row's receipt on its connection: the lineage its session's
   * first such witness begins, newest first, as `owned`; those of its witnesses whose reply records its settlement, as
   * `witnesses`, and the session's saves that record theirs, nearest first. A recording kept in memory records no
   * settlement: its witnesses are owned, for display only.
   */
  targets(activation: Activation): {
    readonly session: string | null;
    readonly witnesses: Settled[];
    readonly saves: Settled[];
    readonly owned: number[];
  } {
    const { session, witnesses, saves, owned } = this.#activation(activation);
    return { session, witnesses: [...witnesses], saves: [...saves], owned: [...owned] };
  }

  /** `targets` of activation `activation`, made once, with its owned witnesses as a set. */
  #activation(activation: Activation): {
    readonly session: string | null;
    readonly witnesses: readonly Settled[];
    readonly saves: readonly Settled[];
    readonly owned: readonly number[];
    readonly owns: ReadonlySet<number>;
  } {
    const key = JSON.stringify([activation.connection, activation.id]);
    const known = this.#activations.get(key);
    if (known !== undefined) return known;
    const made = this.#select(activation);
    const selected = { ...made, owns: new Set(made.owned) };
    this.#activations.set(key, selected);
    return selected;
  }

  /** The selection `targets` gives (`#activation`). */
  #select(activation: Activation): {
    readonly session: string | null;
    readonly witnesses: Settled[];
    readonly saves: Settled[];
    readonly owned: number[];
  } {
    const none = { session: null, witnesses: [], saves: [], owned: [] };
    const ordinals = this.#facts.connections.get(activation.connection) ?? [];
    const first = ordinals.find((ordinal) => {
      const row = this.#facts.row(ordinal);
      return row?.kind === "request" && row.posted && row.id === activation.id;
    });
    const activates = (ordinal: number) => {
      const op = this.#facts.envelopes.get(ordinal)?.op;
      return op === "start" || op === "restoreKept";
    };
    if (first === undefined || !activates(first)) return none;
    // The connection's next Start or Continue: the replies after it are another activation's.
    const end = ordinals.find((ordinal) => ordinal > first && activates(ordinal)) ?? Infinity;
    const answer = this.#facts.answer(first)?.reply;
    if (answer?.ok !== true) return none;
    const { session } = answer;
    /** The reply of row `ordinal`'s receipt where the row is this activation's, else `null`. */
    const ours = (ordinal: number): Extract<RecordedReply, { ok: true }> | null => {
      const row = this.#facts.row(ordinal);
      if (ordinal <= first || (row?.kind !== "witness" && row?.kind !== "save")) return null;
      // Its receipt this activation's: on its connection, after its request and before the connection's next one.
      const { receipt } = row;
      if (
        receipt.connection !== activation.connection ||
        receipt.ordinal <= first ||
        receipt.ordinal > end
      )
        return null;
      const reply = this.#facts.receiptOf(row);
      return reply?.session === session ? reply : null;
    };
    // A replay target or save: one of this activation's, its settlement recorded.
    const settled = (ordinal: number): Settled[] => {
      const serial = ours(ordinal)?.evidence?.serials[1];
      return serial === undefined ? [] : [{ ordinal, serial }];
    };
    const pinned = (this.#facts.witnesses.get(activation.connection) ?? []).find(
      (ordinal) => ours(ordinal) !== null,
    );
    const lineage = pinned === undefined ? null : this.#facts.row(pinned);
    // A lineage begun before the activation is another's.
    if (lineage?.kind !== "witness" || this.#facts.lineageFacts(lineage.lineage).first !== pinned)
      return { session, witnesses: [], saves: [], owned: [] };
    const saves = this.#facts.saves.flatMap((ordinal) => {
      const row = this.#facts.row(ordinal);
      return row?.kind === "save" &&
        row.receipt.connection === activation.connection &&
        row.session === session
        ? settled(ordinal)
        : [];
    });
    saves.sort((left, right) => right.serial - left.serial || right.ordinal - left.ordinal);
    const owned = (this.#facts.lineages.get(lineage.lineage)?.witnesses ?? []).filter(
      (ordinal) => ours(ordinal) !== null,
    );
    owned.reverse();
    return { session, witnesses: owned.flatMap(settled), saves, owned };
  }

  /**
   * A copy of the presentation witness row `witness` keeps, for display only, where `targets` gives it for activation
   * `activation`, or `null`: its receipt a published reply that answers its request, with no Continue between;
   * its lineage's events in order through it, and its lineage's witnesses before it on its connection and session; the
   * lineage's first or an ended session's, of the outer form `isPresentation` checks, whose digest it names.
   */
  presentation(witness: number, activation: Activation): ShownPresentation | null {
    const { session, owns } = this.#activation(activation);
    const row = this.#facts.row(witness);
    if (
      !owns.has(witness) ||
      row?.kind !== "witness" ||
      !("presentation" in row) ||
      row.prefix !== this.#facts.prefixes[witness - 1]
    )
      return null;
    const reply = this.#facts.receiptOf(row);
    if (
      reply === null ||
      reply.session !== session ||
      reply.view === null ||
      !isCount(reply.view.from) ||
      reply.view.from > row.events ||
      reply.revision !== row.revision ||
      reply.eventsThrough !== row.events
    )
      return null;
    const lineage = this.#facts.lineageFacts(row.lineage);
    const { presentation } = row;
    if (
      // The lineage this receipt's from its first witness to this one, with no Continue after the receipt.
      (lineage.other !== undefined && lineage.other <= witness) ||
      this.#facts.fence(row.receipt.ordinal, witness) !== undefined ||
      !isPresentation(presentation) ||
      (lineage.witnesses[0] !== witness && UNENDED.includes(presentation.state.status)) ||
      textSha256(canonicalJson(presentation)) !== row.publication ||
      (lineage.gap !== undefined && lineage.gap < witness)
    )
      return null;
    const events: PlayerEvent[] = [];
    for (const ordinal of lineage.events) {
      if (ordinal >= witness) break;
      // EVIDENCE: narrowing: `lineages` lists only events rows under `events`.
      for (const event of (this.#facts.row(ordinal) as RowOf<"events">).events) events.push(event);
    }
    return events.length === row.events
      ? { witness, presentation: owned(presentation), events: owned(events) }
      : null;
  }
}

/**
 * The span from the save whose descriptor is row `descriptor` to the publication whose witness is row `witness`, read
 * from `snapshot` by a host of build `build` (`RecordingRead.prove`). Throws `Unavailable` at the first binding that
 * fails.
 */
export function proveSpan(
  snapshot: RecordingSnapshot,
  descriptor: number,
  witness: number,
  build: BuildIdentity,
): ProvedSpan {
  return new RecordingRead(snapshot, build).prove(descriptor, witness);
}
