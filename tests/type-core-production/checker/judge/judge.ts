/**
 * Plays a project at every answer, chance and order of its interrupts by the rules of ADR 0044, and says where each
 * play stops and why. It reads the parser's tree itself, so that it shares no mistake with the checker.
 */
import type { Program } from "../../../../src/ast.js";
import { parse } from "../../../../src/parser.js";
import { type Deed, Followed, Given, Lost, typedFrom } from "./answers.js";
import { kindTests } from "./kind-tests.js";
import { landingsOf } from "./landings.js";
import { namesOf } from "./names.js";
import { type PlaceKind, Places } from "./places.js";
import { Play, type Story } from "./play.js";
import { type ShownKinds, shownKinds } from "./shown-kinds.js";
import { NotTaken, type Stop, type Why } from "./stops.js";
import { fromOutside, type Value } from "./values.js";

export interface World {
  readonly files: readonly { readonly path: string; readonly source: string }[];
  readonly globals?: Readonly<Record<string, unknown>>;
  readonly hostFunctions?: Readonly<Record<string, unknown>>;
  /** What earlier plays saved, by key. */
  readonly storage?: Readonly<Record<string, unknown>>;
}
export interface Found {
  /** `main.tease:3`. */
  readonly at: string;
  /**
   * `error`: a play stops there by what the player does, by chance or always, or a wrong kind stands there, also where
   * no play comes (rules 5 and 6). `warning`: only some values from outside stop it, a value that is not there is shown
   * (rule 9), or nothing starts the line.
   */
  readonly severity: "error" | "warning";
  readonly why: Why | "shown" | "wrong kind by the text";
  readonly text: string;
  /** The ways of a play that comes to it, for whoever plays it again; empty where the text alone shows it. */
  readonly ways: readonly number[];
}
export interface Judgement {
  readonly found: readonly Found[];
  /** The lines that some play came to. */
  readonly came: ReadonlySet<string>;
  readonly plays: number;
  /** Whether every play was made; else only what was found stands. */
  readonly isWhole: boolean;
  /** The form that the judge does not play, or null. Then nothing that it found is the whole answer. */
  readonly notTaken: string | null;
  /** The kinds of the variables of the files, by name, or `name[]` for what is in them. */
  readonly kinds: ReadonlyMap<string, PlaceKind | "open">;
}
export interface Limits {
  /** The most plays by what may really happen, and the most of the ways that no answer brings. */
  readonly plays: number;
  readonly forced: number;
}
const LIMITS: Limits = { plays: 1500, forced: 500 };
const MOST_ROUNDS = 12;
/** The choices of one play that are also made another way; a loop that a question keeps going has thousands. */
const MOST_TURNS = 48;

/** A project that the judge has read, to be played as often as asked. */
export class Judge {
  readonly #story: Story;
  readonly #shown: ShownKinds;
  readonly #paths: readonly string[];

  constructor(world: World) {
    const programs = world.files.map(({ path, source }) => {
      const { program, diagnostics } = parse(source);
      const error = diagnostics.find(({ severity }) => severity === "error");
      if (error !== undefined)
        throw new NotTaken(`what the parser refuses: ${path}:${error.span.start.line + 1}`);
      return { path, program };
    });
    const names = namesOf(programs);
    const landings = landingsOf(names);
    const isKindTest = kindTests(names);
    this.#shown = shownKinds(names, landings, isKindTest);
    this.#paths = programs.map(({ path }) => path);
    this.#story = {
      names,
      landings,
      isKindTest,
      places: new Places(this.#shown.byText, this.#shown.sourcesOf),
      typed: typedFrom(...literalsIn(programs.map(({ program }) => program))),
      globals: valuesOf(world.globals),
      hostFunctions: valuesOf(world.hostFunctions, true),
      storage: valuesOf(world.storage),
      brought: new Map(),
    };
  }
  readonly #at = (file: number, line: number): string => `${this.#paths[file]}:${line}`;

  /** Plays it in every way, with the kinds of the places settled first. */
  judge(limits: Limits = LIMITS): Judgement {
    try {
      let round = this.#round(limits);
      for (let i = 1; i < MOST_ROUNDS && this.#story.places.settle(); i += 1)
        round = this.#round(limits);
      return this.#told(round);
    } catch (error) {
      if (!(error instanceof NotTaken)) throw error;
      const found = this.#byText();
      const kinds = new Map<string, PlaceKind | "open">();
      return { found, came: new Set(), plays: 0, isWhole: false, notTaken: error.message, kinds };
    }
  }

  /** Every play once: those that can happen first, and behind them those with a way that no answer brings. */
  #round(limits: Limits): Round {
    const round: Round = {
      stops: new Map(),
      empties: new Map(),
      came: new Set(),
      plays: 0,
      isWhole: true,
    };
    const todo: (readonly number[])[] = [[]];
    const forced: (readonly number[])[] = [];
    let count = 0;
    const play = (ways: readonly number[]): void => {
      const fate = new Given(ways);
      const own = new Play(this.#story, fate);
      const { stop, isCut } = own.run();
      round.plays += 1;
      if (isCut && !fate.isForced) round.isWhole = false;
      if (stop !== null) this.#note(round, stop, fate);
      if (!fate.isForced) {
        for (const line of own.came) round.came.add(line);
        for (const line of own.empties)
          if (!round.empties.has(line) || !fate.isOutside) round.empties.set(line, fate.taken);
      }
      const isForcedAt = new Set(fate.forced);
      if (fate.sizes.length > MOST_TURNS && !fate.isForced) round.isWhole = false;
      for (let i = ways.length; i < Math.min(fate.sizes.length, MOST_TURNS); i += 1)
        for (let other = 1; other < fate.sizes[i]!; other += 1) {
          const next = [...fate.taken.slice(0, i), other];
          (isForcedAt.has(i) || fate.isForced ? forced : todo).push(next);
        }
    };
    // (from both ends by turns: the first ways soon, and the deep ones too)
    for (; todo.length > 0 && count < limits.plays; count += 1)
      play(count % 2 === 0 ? todo.shift()! : todo.pop()!);
    if (todo.length > 0) round.isWhole = false;
    for (let i = 0; forced.length > 0 && i < limits.forced; i += 1)
      play(i % 2 === 0 ? forced.shift()! : forced.pop()!);
    return round;
  }
  #note(round: Round, stop: Stop, fate: Given): void {
    // (in a play that no answer brings, a wrong kind alone is owed: rules 5 and 6)
    if (fate.isForced && stop.why !== "kind" && stop.why !== "place") return;
    const line = `${stop.file}:${stop.span.start.line + 1}`;
    const key = `${line} ${stop.why}`;
    const isSure = !fate.isOutside && !this.#hangsOnOutside(stop, fate);
    const own = round.stops.get(key);
    if (own === undefined || (isSure && !own.isSure))
      round.stops.set(key, { stop, isSure, ways: [...fate.taken] });
  }
  /**
   * Whether the play goes past the line where another value comes from outside. A wrong kind is wrong whichever way the
   * play goes, so there only a value of which nothing says the kind is another one.
   */
  #hangsOnOutside(stop: Stop, fate: Given): boolean {
    const isKind = stop.why === "kind" || stop.why === "place";
    const asked = fate.outside.filter(({ isKindKnown }) => !isKind || !isKindKnown);
    return asked.slice(0, 4).some(({ at }) => {
      for (let other = 1; other < fate.sizes[at]!; other += 1) {
        const ways = [...fate.taken.slice(0, at), other, ...fate.taken.slice(at + 1)];
        const again = new Play(this.#story, new Given(ways)).run().stop;
        if (again?.span.start.offset !== stop.span.start.offset) return true;
      }
      return false;
    });
  }

  #told(round: Round): Judgement {
    const found: Found[] = [...this.#byText()];
    for (const { stop, isSure, ways } of round.stops.values())
      found.push({
        at: this.#at(stop.file, stop.span.start.line + 1),
        severity: isSure && stop.why !== "conversion" ? "error" : "warning",
        why: stop.why,
        text: stop.text,
        ways,
      });
    for (const [line, ways] of round.empties) {
      const [file, number] = line.split(":").map(Number);
      const at = this.#at(file!, number!);
      found.push({ at, severity: "warning", why: "shown", text: "the player reads null", ways });
    }
    const kinds = new Map<string, PlaceKind | "open">();
    const { files, globals } = this.#story.names;
    for (const own of [
      ...files.flatMap(({ variables }) => [...variables.values()]),
      ...globals.values(),
    ])
      for (const [path, kind] of this.#story.places.kindsOf(own.id))
        kinds.set(own.name + path, kind);
    const came = new Set(
      [...round.came].map((line) => {
        const [file, number] = line.split(":").map(Number);
        return this.#at(file!, number!);
      }),
    );
    return { found, came, plays: round.plays, isWhole: round.isWhole, notTaken: null, kinds };
  }
  readonly #byText = (): readonly Found[] =>
    this.#shown.faults.map(({ at, isUnstarted, text }) => ({
      at: this.#at(at.file, at.line),
      severity: isUnstarted ? "warning" : "error",
      why: "wrong kind by the text",
      text,
      ways: [],
    }));

  /** Follows one play of the engine by what the player did in it. Ask `judge` first: it settles the kinds. */
  follow(deeds: readonly Deed[]): FollowedPlay {
    const fate = new Followed(deeds);
    const own = new Play(this.#story, fate);
    try {
      const { stop, isCut } = own.run();
      return {
        stop:
          stop === null
            ? null
            : { at: this.#at(stop.file, stop.span.start.line + 1), why: stop.why, text: stop.text },
        says: own.says,
        left: deeds.length - fate.taken,
        lost: isCut ? "too long" : null,
        came: this.#linesOf(own),
      };
    } catch (error) {
      if (!(error instanceof Lost) && !(error instanceof NotTaken)) throw error;
      const came = this.#linesOf(own);
      return { stop: null, says: own.says, left: 0, lost: error.message, came };
    }
  }
  readonly #linesOf = ({ came }: Play): ReadonlySet<string> =>
    new Set(
      [...came].map((line) => {
        const [file, number] = line.split(":").map(Number);
        return this.#at(file!, number!);
      }),
    );
}
interface Round {
  readonly stops: Map<
    string,
    { readonly stop: Stop; readonly isSure: boolean; readonly ways: readonly number[] }
  >;
  readonly empties: Map<string, readonly number[]>;
  readonly came: Set<string>;
  plays: number;
  isWhole: boolean;
}
/** What the judge makes of a play of the engine. */
export interface FollowedPlay {
  readonly stop: { readonly at: string; readonly why: Why; readonly text: string } | null;
  readonly says: readonly string[];
  /** What the player did in the engine's play behind the end of this one. */
  readonly left: number;
  /** Why it could not be followed, `TOO_SHORT` among them, or null. */
  readonly lost: string | null;
  /** The lines that it came to. */
  readonly came: ReadonlySet<string>;
}

const valuesOf = (
  record: Readonly<Record<string, unknown>> | undefined,
  isCall = false,
): ReadonlyMap<string, Value> =>
  new Map(
    Object.entries(record ?? {}).map(([name, raw]) => [
      name,
      // (the probe writes what a host's function gives as `{ "value": … }`)
      fromOutside(
        isCall && typeof raw === "object" && raw !== null && "value" in raw ? raw.value : raw,
      ),
    ]),
  );
/** The texts and the numbers that a script writes, which its player may type too. */
function literalsIn(programs: readonly Program[]): [readonly string[], readonly number[]] {
  const texts: string[] = [];
  const numbers: number[] = [];
  const walk = (part: unknown): void => {
    if (Array.isArray(part)) {
      for (const each of part) walk(each);
      return;
    }
    if (typeof part !== "object" || part === null || "offset" in part) return;
    if ("kind" in part && "value" in part) {
      if (part.kind === "stringText" && typeof part.value === "string") texts.push(part.value);
      if (part.kind === "numberLiteral" && typeof part.value === "number") numbers.push(part.value);
    }
    for (const inner of Object.values(part)) walk(inner);
  };
  for (const { statements } of programs) walk(statements);
  return [texts, numbers];
}
