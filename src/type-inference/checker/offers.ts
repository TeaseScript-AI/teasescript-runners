/** What the stores bring to each place that has no written type, as one solve found it: an argument, a store, an item, a result. */
import type { SourceSpan } from "../../source.js";
import type { When } from "./choices.js";
import type { Came } from "./facts.js";
import type { Body, Step, Variable } from "./graph.js";
import type { Kind } from "./kinds.js";
import type { Given, Notes } from "./record.js";
import { isLeftOut } from "./returns.js";
import { takersOf } from "./takers.js";
import type { Tools } from "./tools.js";
import type { Place, Types } from "./types.js";
import type { Value } from "./values.js";

/** What one store brings to a place in one kind of call. */
export interface Offer {
  /** Its place among the stores: an argument and the start value of a declaration come first, the end of a function last. */
  readonly at: number;
  /** Where it stands in the text: an argument at its parameter, the end of a function behind its last line. */
  readonly inText: number;
  /** Null for an argument, and for the end of a function. */
  readonly step: Step | null;
  /** What a message points at. */
  readonly where: { readonly span: SourceSpan };
  readonly by: Kind;
  /** For a result the choices that set it apart from others of its function. */
  readonly apart: When;
  readonly value: Value;
  /** The kinds of it that a play surely brings, as far as the choices say: a limit may have made up the others. */
  readonly sure: Value;
  /** Whether a play brings it, and not only what lies past a line where the script stops. */
  readonly isPlayed: boolean;
  /** Whether a way comes there on sides that something takes, and not only a look into the others. */
  readonly isTaken: boolean;
}
export type Offers = ReadonlyMap<Place, readonly Offer[]>;
export type Record = ReadonlyMap<Kind, Notes>;
/** What a solve found: as a play goes, and past each stop; of code that cannot run only the second. */
export interface Solved {
  readonly played: Record;
  readonly passed: Record;
  /** The kind that stands for each function which no code that may run calls, once it looks at code that cannot. */
  readonly uncalled: ReadonlyMap<Body, Kind>;
}
type Found = Omit<Offer, "by" | "isPlayed"> & { readonly place: Place };

/** `compare` says which of two stores of one place goes first (`order.ts`). */
export function offersOf(
  solved: Solved,
  compare: (a: Offer, b: Offer) => number,
  tools: Tools,
  types: Types,
): Offers {
  const { played, passed } = solved;
  const all = new Map<Place, Offer[]>();
  const names = new Map<Place, Set<string>>();
  const taken = takenIn(solved);
  for (const [record, isPlayed] of [
    [played, true],
    [passed, false],
  ] as const)
    for (const [kind, notes] of record) {
      tools.looks(kind.body.steps.length + 1, kind);
      for (const { place, ...own } of offersIn(kind, notes, tools, types)) {
        // (a play stops at a store into a variable that is not made yet: V30 §29)
        if (isPlayed && own.step !== null && notes.unmade.get(own.step) === false) continue;
        // (past its stops a pass finds all once more that a play brings)
        const name = [kind.id, own.at, own.step?.number, own.apart.id, own.value.id].join("/");
        const known = names.get(place) ?? new Set();
        names.set(place, known);
        if (known.has(name)) continue;
        known.add(name);
        const offers = all.get(place) ?? [];
        all.set(place, offers);
        offers.push({ ...own, by: kind, isPlayed, isTaken: own.isTaken && taken.has(kind) });
      }
    }
  for (const offers of all.values()) offers.sort(compare);
  return all;
}
/** The kinds to which a way comes on sides that something takes: those of code that may run, and what others make on such a side. */
function takenIn({ played, passed, uncalled }: Solved): ReadonlySet<Kind> {
  const taken = new Set(uncalled.values());
  for (const kind of [...played.keys(), ...passed.keys()]) if (!kind.isAside) taken.add(kind);
  for (const from of taken) {
    const notes = passed.get(from);
    for (const [step, kinds] of notes?.runs ?? [])
      if (notes!.taken.has(step)) for (const kind of kinds) taken.add(kind);
  }
  return taken;
}

/** What one kind of call stores, by the lines to which some way comes; a line that cannot run counts where it is looked at. */
function* offersIn(kind: Kind, notes: Notes, tools: Tools, types: Types): Iterable<Found> {
  const { levels, facts, values, choices } = tools;
  const { given } = notes;
  const apart = choices.nothing;
  const ofVariable = (variable: Variable): Place => types.ofVariableIn(variable, kind);
  const { body } = kind;
  for (const { variable, node } of body.parameters) {
    const own = notes.began.get(variable);
    if (own === undefined || variable.written !== null || variable.stores.length === 0) continue;
    const place = ofVariable(variable);
    const inText = node.span.start.offset;
    yield {
      place,
      at: -1,
      inText,
      step: null,
      where: node,
      apart,
      isTaken: true,
      ...brings(own, tools),
    };
  }
  for (const step of body.steps) {
    if (!notes.isReached(step)) continue;
    const isTaken = notes.taken.has(step);
    if (step.kind === "store" || step.kind === "each") {
      const own = given.get(step.kind === "store" ? step.value : step);
      if (step.variable.written !== null || own === undefined) continue;
      const isStart = step.kind === "store" && step.isDeclaration;
      yield {
        place: ofVariable(step.variable),
        at: isStart ? 0 : step.at + 1,
        inText: step.at,
        step,
        where: step.kind === "store" ? step.value : step,
        apart,
        isTaken,
        ...brings(own, tools, levels.ofVariable(step.variable)),
      };
    } else if (step.kind === "list" && takersOf(step).length > 1) {
      const cells = step.cells.map((cell) => given.get(cell));
      if (values.isPlain(facts.sum(cells.map((cell) => cell?.fact ?? facts.none)).may)) continue;
      const place = types.of(step, kind);
      for (const [i, own] of cells.entries()) {
        const cell = step.cells[i]!;
        if (own !== undefined)
          yield {
            place,
            at: i,
            inText: cell.at,
            step: cell,
            where: cell,
            apart,
            isTaken,
            ...brings(own, tools),
          };
      }
    }
  }
  if (body.kind === "function" && body.writtenResult === null)
    yield* resultsIn(kind, notes, tools, types);
}
/** What the ways out of a function give. Each is held against those that the same call can reach (V30 §17). */
function* resultsIn(
  kind: Kind,
  { results, taken }: Notes,
  tools: Tools,
  types: Types,
): Iterable<Found> {
  const { choices, facts, values } = tools;
  const { body } = kind;
  const ways = [...results].flatMap(([step, all]) => {
    // (several calls may come out at one line by the same choices)
    const byChoice = new Map<When, Given>();
    for (const own of all) {
      const was = byChoice.get(own.apart);
      const both = was && {
        ...own,
        fact: facts.join(was.fact, own.fact),
        sure: values.join(was.sure, own.sure),
      };
      byChoice.set(own.apart, both ?? own);
    }
    return [...byChoice.values()].map((way) => ({ step, ...way }));
  });
  for (const own of new Set(ways.map((way) => way.apart))) {
    tools.looks(ways.length, kind);
    const place = types.of(body, kind, own);
    for (const { step, ...way } of ways) {
      if (isLeftOut(way.apart) !== isLeftOut(own) || choices.both(way.apart, own) === null)
        continue;
      const inText = step?.at ?? body.node!.span.end.offset;
      const where = step ?? body.node!;
      const isTaken = where.kind === "block" || taken.has(where);
      yield {
        place,
        at: step?.at ?? Infinity,
        inText,
        step,
        where,
        apart: way.apart,
        isTaken,
        ...brings(way, tools),
      };
    }
  }
}
function brings(
  { fact, sure }: Came,
  { values, facts }: Tools,
  levels = Infinity,
): Pick<Offer, "value" | "sure"> {
  const own = levels === Infinity ? fact : facts.cut(fact, levels);
  return { value: values.real(own.may), sure: values.real(values.cut(facts.typeOf(sure), levels)) };
}
