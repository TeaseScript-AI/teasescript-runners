/**
 * The answer as the messages and the plan ask for it: which kinds of call count for a body, which of its lines run, and what came
 * to a line. A line of code that may run is read as a play goes, and with what stands behind a stop; one that no way comes to
 * is read as the look at dead code found it.
 */
import { addTo } from "./circles.js";
import { Endings } from "./endings.js";
import type { Body, Call, Script, Show, Statement, Step } from "./graph.js";
import type { Kind } from "./kinds.js";
import { Order } from "./order.js";
import type { Notes } from "./record.js";
import type { Answer } from "./solving.js";

/** One kind of call, read in one of these ways. */
export interface View {
  readonly kind: Kind;
  /** What a play brings, or null where none comes. */
  readonly played: Notes | null;
  /** The same, with what stands behind a stop; or what a look at dead code found. */
  readonly all: Notes;
  readonly isAside: boolean;
}

export class Findings {
  readonly answer: Answer;
  readonly script: Script;
  readonly endings: Endings;
  /** The kinds of call that count for a body: those that may run, or, where none does, those that dead code makes. */
  readonly #views = new Map<Body, View[]>();
  readonly #dead = new Map<Kind, View>();
  readonly #live = new Set<Body>();
  /** The kinds of a body that may run which only dead code makes, with the call there that brings each. */
  readonly brought = new Map<View, Call>();
  readonly compare: Order["kinds"];

  constructor(answer: Answer) {
    const { tools, played, passed, dead, uncalled } = answer;
    this.answer = answer;
    this.script = tools.script;
    this.endings = new Endings(tools.script, tools);
    this.compare = new Order(tools, [passed, dead], uncalled).kinds;
    for (const [kind, all] of passed) {
      const own: View = { kind, played: played.get(kind) ?? null, all, isAside: false };
      addTo(this.#views, kind.body, own);
      this.#live.add(kind.body);
      const look = dead.get(kind);
      if (look !== undefined)
        this.#dead.set(kind, { kind, played: null, all: look, isAside: true });
    }
    this.#addDead();
    for (const views of this.#views.values()) views.sort((a, b) => this.compare(a.kind, b.kind));
  }
  /** What only dead code comes to: all that the dead lines run, and a function that nothing calls with what that runs. */
  #addDead(): void {
    const { dead, passed } = this.answer;
    const seen = new Set<Kind>();
    const next: { readonly kind: Kind; readonly by: Call | null }[] = [];
    const meet = (step: Call | Show, kind: Kind, by: Call | null): void => {
      if (!passed.has(kind)) next.push({ kind, by: by ?? (step.kind === "call" ? step : null) });
    };
    // (by the text, since of several calls that bring one kind the first is told of it)
    const inText = [...dead.keys()].sort(this.compare);
    const ranIn = ({ runs }: Notes): Iterable<readonly [Call | Show, Set<Kind>]> =>
      [...runs].sort(([a], [b]) => a.at - b.at || a.number - b.number);
    for (const kind of inText)
      if (passed.has(kind))
        for (const [step, kinds] of ranIn(dead.get(kind)!))
          if (this.isDead(step, kind.body)) for (const run of kinds) meet(step, run, null);
    for (const kind of this.answer.uncalled.values()) next.push({ kind, by: null });
    for (const { kind, by } of next) {
      const all = dead.get(kind);
      if (seen.has(kind) || all === undefined) continue;
      seen.add(kind);
      const view: View = { kind, played: null, all, isAside: true };
      const isBrought = by !== null && this.#live.has(kind.body);
      if (isBrought) this.brought.set(view, by);
      else addTo(this.#views, kind.body, view);
      this.#dead.set(kind, view);
      for (const [step, kinds] of ranIn(all))
        for (const run of kinds) meet(step, run, isBrought ? by : null);
    }
  }
  viewsOf(body: Body): readonly View[] {
    return this.#views.get(body) ?? [];
  }
  /** The kind that stands for a function which no code that may run calls. */
  uncalled(body: Body): View {
    return this.#dead.get(this.answer.uncalled.get(body)!)!;
  }
  isLive(body: Body): boolean {
    return this.#live.has(body);
  }
  /** The look at the dead lines of a kind, or null where ways come to all its lines. */
  deadIn({ kind, isAside }: View): View | null {
    return isAside ? null : (this.#dead.get(kind) ?? null);
  }
  /** Whether no kind that counts comes to a step or a line of a body. */
  isDead(where: Step | Statement, body: Body): boolean {
    return !this.viewsOf(body).some(({ all }) => all.came.has(where));
  }
  /** Whether that is so only by the values that are followed, which is not told to the creator. */
  isShut(where: Step | Statement, body: Body): boolean {
    return this.viewsOf(body).some((view) => this.deadIn(view)?.all.shut.has(where) === true);
  }
  /** The kind that a call makes or that a line shows, as a view, or null where none comes to it. */
  runBy(step: Call | Show, view: View): View | null {
    const [kind] = view.all.runs.get(step) ?? this.deadIn(view)?.all.runs.get(step) ?? [];
    if (kind === undefined) return null;
    const views = this.viewsOf(kind.body);
    this.answer.tools.looks(views.length, kind);
    const own = views.find((each) => each.kind === kind);
    if (own !== undefined) return own;
    const known = this.#dead.get(kind);
    if (known !== undefined) return known;
    // (a dead line of one kind runs it where another kind comes to that line)
    const all = this.answer.dead.get(kind);
    if (all === undefined) return null;
    const looked: View = { kind, played: null, all, isAside: true };
    this.#dead.set(kind, looked);
    return looked;
  }
}
