/**
 * Goes through the lines of one body as the script runs, from what it finds when it begins. Where ways part it follows each
 * that some value takes, and that is the one answer to which code runs (ADR 0021 rule 1.11).
 */
import { Calling } from "./calling.js";
import { Deciding } from "./deciding.js";
import { exitAt, leftBy } from "./exits.js";
import type { Walking } from "./frames.js";
import type { Parameter, Return, Side, Turn, Way } from "./graph.js";
import type { Here } from "./here.js";
import { COMES, DEAD, ENDED, Layer, type Moment, SHUT } from "./moments.js";
import { Placing } from "./placing.js";
import { Notes, type Run } from "./record.js";
import { Loop } from "./rounds.js";
import type { Arg } from "./starts.js";
import { Steps } from "./steps.js";
import { met } from "./times.js";

type Fork = Extract<Turn, { kind: "fork" }>;
type Round = Extract<Turn, { kind: "loop" }>;

export class Walk {
  readonly #here: Here;
  readonly #deciding: Deciding;
  readonly #placing: Placing;
  readonly #steps: Steps;
  readonly #calling: Calling;

  constructor(here: Here) {
    this.#here = here;
    this.#deciding = new Deciding(here);
    this.#placing = new Placing(here);
    this.#steps = new Steps(here, this.#deciding, this.#placing, (step) => this.#leave(step));
    this.#calling = new Calling(here, this.#steps, this.#deciding, this.#placing);
  }

  /** Goes through the body from its first line to its last. */
  *run(): Walking {
    const here = this.#here;
    const { body } = here.kind;
    here.charge(body.parameters.length + 1);
    for (const parameter of body.parameters) yield* this.#begin(parameter);
    if (!here.goesOn) return;
    yield* this.#follow(body.way);
    if (!here.goesOn || !here.now.reachesEnd) return;
    this.#leave(null);
  }
  /** What was found, once it is through. */
  finished(): Run {
    const { kind, start, found, pass, circle, begun } = this.#here;
    const { exits, notes } = found;
    return {
      kind,
      start,
      left: leftBy(exits, kind, pass.tools),
      notes,
      isInside: circle !== null,
      begun,
    };
  }

  // The ends of a body.
  *#begin(parameter: Parameter): Walking {
    const here = this.#here;
    const { start, looksAtDead } = here;
    let arg = start.args[parameter.index] ?? null;
    if (arg === null) arg = yield* this.#default(parameter);
    // (a default that a call does not use is code that this call does not run)
    else if (looksAtDead && parameter.fallback !== null) {
      const { now } = here;
      here.now = { ...now, top: new Layer(now.top), runs: DEAD };
      yield* this.#default(parameter);
      here.now = now;
    }
    if (arg !== null && here.goesOn) this.#placing.begin(parameter, arg);
  }
  *#default(parameter: Parameter): Walking<Arg | null> {
    const here = this.#here;
    const { sums, pass } = here;
    const { fallback } = parameter;
    if (fallback === null)
      return { cases: sums.one(pass.types.unsaid(parameter)), passed: null, came: null };
    here.isInDefault = true;
    yield* this.#follow(fallback.way);
    here.isInDefault = false;
    return here.goesOn ? this.#placing.default(parameter, here.given(fallback.value)) : null;
  }
  /** `step` is the `return`, or null at the last line. */
  #leave(step: Return | null): void {
    const here = this.#here;
    const { kind, sums, facts, choices, now } = here;
    if (kind.body.kind === "file") return;
    if (kind.body.kind === "block") {
      if (now.runs === COMES) here.found.exits.push(exitAt(here, sums.one(facts.null)));
      return;
    }
    const { value } = step ?? { value: null };
    const given =
      value === null
        ? { ...sums.one(facts.null), source: choices.written(null) }
        : here.given(value);
    const result = this.#placing.result(step, given);
    if (result !== null && now.runs === COMES) here.found.exits.push(exitAt(here, result));
  }

  // The lines.
  /** Behind the end of a way a look begins anew, and nothing of it goes on to where ways meet. */
  *#follow(way: Way): Walking {
    const here = this.#here;
    let isPast = false;
    for (const turn of way) {
      if (here.now.runs === ENDED) {
        if (!here.looksAtDead) return;
        isPast = true;
        here.now.runs = DEAD;
      }
      if (turn.kind === "line") here.passes(turn.node);
      else if (turn.kind === "fork") yield* this.#part(turn);
      else if (turn.kind === "loop") yield* this.#repeat(turn);
      else if (turn.step.kind === "call") yield* this.#calling.call(turn.step);
      else this.#steps.take(turn.step);
    }
    if (isPast) here.now.runs = ENDED;
  }

  // Ways that part.
  *#part(turn: Fork): Walking {
    const here = this.#here;
    const first = yield* this.#arm(turn, "first");
    const second = yield* this.#arm(turn, "second");
    const [lower, higher] = first.runs < second.runs ? [first, second] : [second, first];
    // (what a line puts there behind a flag that is off, a line behind the same flag finds)
    const isBesideDead =
      here.looksAtDead &&
      turn.test === null &&
      (lower.runs === DEAD || lower.runs === SHUT) &&
      higher.runs === COMES;
    if (lower.runs !== higher.runs && !isBesideDead) this.#goOnFrom(higher);
    else if (higher.runs === ENDED) here.now.runs = ENDED;
    else here.stands.meet([first, second], turn.last, met(turn.condition));
  }
  /** What stands at the end of a side. */
  *#arm(turn: Fork, side: Side): Walking<Moment> {
    const here = this.#here;
    const outer = here.now;
    here.now = { ...outer, top: new Layer(outer.top) };
    if (turn.runs !== "both" && turn.runs !== side) here.close(DEAD);
    if (here.goesOn) {
      if (turn.runs === "both" || here.looksAtDead)
        this.#deciding.goOn(turn.node, turn.condition, turn.test, side);
      if (here.goesOn) yield* this.#follow(turn[side]);
    }
    const end = here.now;
    here.now = outer;
    return end;
  }
  #goOnFrom({ top, ...moment }: Moment): void {
    const here = this.#here;
    const { now } = here;
    here.looks(top.size);
    now.top.add(top);
    Object.assign(now, moment);
  }

  // Loops.
  *#repeat(turn: Round): Walking {
    const here = this.#here;
    const { now: before, found } = here;
    const loop = new Loop(here, turn, before);
    let asked: Moment;
    let last: Moment;
    // (what the last round found is what every round finds)
    do {
      here.found = { notes: new Notes(), exits: [] };
      here.now = loop.begin();
      yield* this.#follow(turn.head);
      asked = here.now;
      here.now = { ...asked, top: new Layer(asked.top) };
      this.#enter(turn);
      if (here.goesOn) yield* this.#follow(turn.body);
      last = here.now;
    } while (turn.runs !== "never" && loop.goesRound(last) && !isOnce(turn));
    found.notes.add(here.found.notes, here.pass.tools);
    found.exits.push(...here.found.exits);
    here.found = found;
    here.now = before;
    if (turn.runs === "surely" || turn.runs === "endlessly") this.#leaveBehind(turn, last);
    else this.#leaveByCondition(turn, isOnce(turn) ? loop.begin() : asked);
  }
  #enter({ node, runs, condition, test }: Round): void {
    const here = this.#here;
    if (!here.goesOn) return;
    if (runs === "never") here.close(DEAD);
    else if (runs === "maybe" && condition !== null)
      this.#deciding.goOn(node, condition, test, "first");
  }
  /** Behind a loop that runs once at least: what stands at the end of a round. */
  #leaveBehind({ runs }: Round, last: Moment): void {
    const here = this.#here;
    const before = here.now;
    this.#goOnFrom({ ...last, top: here.since(before.top, last.top) });
    // (what stands behind a loop that never ends counts as code that may run: ADR 0021 rule 1.11)
    if (runs === "endlessly" && here.now.runs === COMES) here.neverEnds();
  }
  /** Behind a loop that its condition ends: what stands once that was asked for the last time. */
  #leaveByCondition({ node, test, condition, runs }: Round, asked: Moment): void {
    const here = this.#here;
    const before = here.now;
    here.now = { ...asked, top: here.since(before.top, asked.top) };
    if (condition !== null && runs === "maybe" && here.goesOn) {
      const { runs: came, isTaken } = here.now;
      this.#deciding.goOn(node, condition, test, "second");
      // (a loop that only its values keep going round may still end one day: what stands behind it is looked at like a stop's)
      if (test === null && isTaken && !here.now.isTaken) {
        if (here.pass.goes === "as it plays") here.pass.stopped();
        else Object.assign(here.now, { runs: came, isTaken });
      }
    }
    const end = here.now;
    here.now = before;
    this.#goOnFrom(end);
  }
}

/** A `for` over a list that is written out with one item does not come round. */
function isOnce({ body }: Round): boolean {
  const [first] = body;
  if (first?.kind !== "step" || first.step.kind !== "each") return false;
  const { of } = first.step;
  return of.kind === "list" && of.cells.length === 1;
}
