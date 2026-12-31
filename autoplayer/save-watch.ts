// A watch on the engine: where a script waits, it writes the session's save, reads that back as a player's return does,
// and compares the session it gives with the one that plays on. It only reads the one that plays on.
import { instructionOfPlace } from "../src/plan/instruction-places.js";
import type { GeneratedBuild } from "../src/runtime/chain/build.js";
import {
  type GeneratedRuntimeSession,
  type GeneratedStateView,
  restoreGeneratedSession,
} from "../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../src/runtime/entries/library.js";
import { type Look, lookOf, said } from "./earlier.js";

/** What a watch saw at one look. */
export interface Sight {
  /** All that is wrong there, each as `Lost.what`. */
  readonly wrong: readonly string[];
  /** Whether it could tell of all that is there whether it is right. */
  readonly isWhole: boolean;
}

/** `looks` as a watch finds them again: by `lookOf`, without those that are not known. */
export const printsOf = (looks: readonly Look[]): ReadonlySet<string> =>
  new Set(looks.flatMap((look) => lookOf(look) ?? []));

/**
 * A fault of the engine or the compiler that a watch found: what a save lost, or an expression's value of a kind that the
 * compiler ruled out. `what` is the same for each value it shows with, and that of a save at each place.
 */
export interface Lost {
  readonly kind: "save" | "value";
  readonly what: string;
  readonly message: string;
  readonly instruction: number | null;
  /** For a value: where its expression begins, as `path:line:column`. */
  readonly place?: string;
  readonly look: Look;
}

type Saved = Pick<GeneratedRuntimeSession, "exportSave" | "inspectState" | "variables">;

/**
 * The share of the play's time that looking may take, at a wait it never looked at and at another, and the milliseconds
 * it may take besides, so that a short play is looked at too.
 */
const SHARE = { first: 0.05, again: 0.025, freeMs: 250 };

export class SaveWatch {
  /** How many saves it read back, and the milliseconds that took. */
  looks = 0;
  ms = 0;
  /** What it saw at each look of `wanted` that play came to. */
  readonly saw = new Map<string, Sight>();
  readonly #wanted: ReadonlySet<string> | null;
  /** How many looks there were at each line. */
  readonly #lines = new Map<string, number>();
  readonly #since = performance.now();
  /** How often play came to each wait, without the times that a look was due and there was no time for it. */
  readonly #met = new Map<string, number>();

  /**
   * Without `wanted` it looks at the first, second, fourth, eighth ... time that play comes to a wait. With it, it looks
   * each time in one play from the start, and keeps what it saw at those looks.
   */
  constructor(wanted: readonly Look[] | null = null) {
    this.#wanted = wanted && printsOf(wanted);
  }

  /** How many waits play came to, and at how many of them it looked. */
  get waits(): { readonly met: number; readonly looked: number } {
    const looked = [...this.#met.values()].filter((met) => met > 0).length;
    return { met: this.#met.size, looked };
  }

  /** Whether to look now that play is at the wait `place` names. */
  due(place: string): boolean {
    if (this.#wanted !== null) return true;
    const before = this.#met.get(place) ?? 0;
    const due = Number.isInteger(Math.log2(before + 1));
    const allowed = (performance.now() - this.#since) * (before === 0 ? SHARE.first : SHARE.again);
    const goes = due && this.ms - SHARE.freeMs <= allowed;
    this.#met.set(place, due && !goes ? before : before + 1);
    return goes;
  }

  /** Looks at the save of `session`, which stands `at` a wait. */
  look(
    build: GeneratedBuild<GeneratedLibrary>,
    session: Saved,
    at: Omit<Look, "nth">,
  ): readonly Lost[] {
    const started = performance.now();
    const live = session.inspectState();
    const place = live.chain.at(-1)?.place;
    const instruction = place === undefined ? null : instructionOfPlace(place);
    const line = `${at.line} ${at.twin}`;
    const nth = (this.#lines.get(line) ?? 0) + 1;
    this.#lines.set(line, nth);
    const faults = faultsOf(build, session, live);
    const look = { ...at, nth: this.#wanted === null ? null : nth };
    const key = lookOf(look);
    if (key !== null && this.#wanted!.has(key))
      this.saw.set(key, { wrong: faults.map(({ what }) => what), isWhole: true });
    this.looks += 1;
    this.ms += performance.now() - started;
    return faults.map((fault) => ({ kind: "save", ...fault, instruction, look }));
  }
}

/** What is wrong with the save of `session`, which `live` shows: each thing lost once. */
function faultsOf(
  build: GeneratedBuild<GeneratedLibrary>,
  session: Saved,
  live: GeneratedStateView,
): readonly Pick<Lost, "what" | "message">[] {
  const threw = (what: string, error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    return [{ what: `${what}: ${said(message)}`, message: `${what}: ${message}` }];
  };
  let save: string;
  try {
    save = session.exportSave();
  } catch (error) {
    return threw("The engine writes no save here", error);
  }
  try {
    const restored = restoreGeneratedSession(build, save);
    const lost = new Map<string, Difference>();
    compare(live, restored.inspectState(), "", lost);
    if (hasBlocks(live)) compare(keptBy(session), keptBy(restored), "kept", lost);
    if (lost.size === 0 && restored.exportSave() !== save)
      return [
        {
          what: "A second save differs",
          message: "The save of the session read back is not the same save.",
        },
      ];
    return [...lost].map(([what, { path, was, now }]) => ({
      what: `The save loses ${what}`,
      message: `A save read back differs at ${path}: ${shown(was)} became ${shown(now)}.`,
    }));
  } catch (error) {
    return threw("The engine refuses the save it wrote", error);
  }
}

/** Whether a block may still run for a timer, a button or a sound, whose variables only `keptBy` shows. */
function hasBlocks({ state, chain }: GeneratedStateView): boolean {
  return (
    state.backgroundActions.length > 0 ||
    state.pendingTimerHandlers.length > 0 ||
    chain.some(({ kind }) => kind === "block")
  );
}

/** The variables that only blocks still keep, as Debug previews them, without the numbers it gives the scopes anew. */
function keptBy(session: Saved) {
  return session.variables().variables.retainedScopes.map(({ id: _id, ...scope }) => scope);
}

type PlainRecord = Readonly<Record<string, unknown>>;

interface Difference {
  readonly path: string;
  readonly was: unknown;
  readonly now: unknown;
}

/**
 * Adds each place where two plain values differ to `lost`, by its path without the numbers of a list's elements. `-0` is
 * `0`, as everywhere in a script.
 */
function compare(was: unknown, now: unknown, path: string, lost: Map<string, Difference>): void {
  if (was === now) return;
  const differs = (at: string, before: unknown, after: unknown): void => {
    const what = at.replaceAll(/\[\d+\]/gu, "[]");
    if (!lost.has(what)) lost.set(what, { path: at, was: before, now: after });
  };
  if (typeof was !== "object" || typeof now !== "object" || was === null || now === null)
    differs(path, was, now);
  else if (Array.isArray(was) && Array.isArray(now)) {
    if (was.length !== now.length) differs(`${path}.length`, was.length, now.length);
    else was.forEach((each, at) => compare(each, now[at], `${path}[${at}]`, lost));
  } else if (Array.isArray(was) || Array.isArray(now)) differs(path, was, now);
  else {
    // EVIDENCE: what a session shows is plain data (`copyPlainData`), so what is no list here is a record.
    const [before, after] = [was as PlainRecord, now as PlainRecord];
    for (const key of new Set([...Object.keys(was), ...Object.keys(now)]))
      compare(before[key], after[key], path === "" ? key : `${path}.${key}`, lost);
  }
}

const shown = (value: unknown): string =>
  value === undefined ? "nothing" : JSON.stringify(value).slice(0, 80);
