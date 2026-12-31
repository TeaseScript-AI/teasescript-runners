// What earlier reports found, so that a new play meets it again or can say that it is gone. The script may have changed
// since, so a line is known by what it says and not by its number.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Done, type Drawn, exact, isWhole, printOf, type Site } from "./acts.js";
import type { Change } from "./kinds-watch.js";
import type { Input } from "./world.js";

/** The lines of a script by what they say, since their numbers change with every edit above them. */
export class Wording {
  readonly #sources: ReadonlyMap<string, string>;
  /** Each `path:line` as `path: text`. */
  readonly #texts = new Map<string, string>();
  /** The how manieth line of its file with that text each `path:line` is. */
  readonly #counts = new Map<string, number>();
  /** How far each `path:line` is indented, which an edit around it changes. */
  readonly #indents = new Map<string, number>();
  /** The lines, as `path:line`, with each text. */
  readonly #lines = new Map<string, string[]>();

  constructor(sources: readonly { readonly path: string; readonly source: string }[]) {
    this.#sources = new Map(sources.map(({ path, source }) => [path, source]));
    for (const { path, source } of sources) {
      const had = new Map<string, number>();
      source.split("\n").forEach((line, index) => {
        const whole = line.trim();
        // A longer line is told apart by its print, not by its first part.
        const text = whole.length <= 160 ? whole : `${whole.slice(0, 145)}… ${printOf(whole)}`;
        const count = (had.get(text) ?? 0) + 1;
        had.set(text, count);
        const place = `${path}:${index + 1}`;
        this.#texts.set(place, `${path}: ${text}`);
        this.#counts.set(place, count);
        this.#indents.set(place, line.length - line.trimStart().length);
        this.#lines.set(`${path}: ${text}`, [...this.linesOf(`${path}: ${text}`), place]);
      });
    }
  }

  /** The text of the line at `place`, which starts with `path:line`. */
  at(place: string): string {
    const [line] = /^.*?:\d+/u.exec(place)!;
    return this.#texts.get(line) ?? line;
  }

  count(line: string): number {
    return this.#counts.get(line) ?? 1;
  }

  has(text: string): boolean {
    return this.#lines.has(text);
  }

  /** What the file `path` says from offset `start` to `end`. */
  part(path: string, start: number, end: number): string {
    return this.#sources.get(path)?.slice(start, end) ?? "";
  }

  linesOf(text: string): readonly string[] {
    return this.#lines.get(text) ?? [];
  }

  /** The site at `place`, `path:line:column`, without the calls that led there. */
  site(place: string): Site {
    const [, at, column] = /^(.*?:\d+):(\d+)$/u.exec(place)!;
    const line = this.at(place);
    const { length } = this.linesOf(line);
    const twin = length < 2 ? {} : { twin: `${this.count(at!)} of ${length}` };
    return { line, column: Number(column) - (this.#indents.get(at!) ?? 0), ...twin };
  }

  /** A fingerprint of each line, twins included: what a report keeps to tell later which lines are new. */
  prints(): string[] {
    return [...this.#texts.values()].map(printOf);
  }

  /** The texts that this script has more often than the one with `prints` had, or that are in `known` already. */
  newSince(prints: readonly string[], known: readonly string[] = []): ReadonlySet<string> {
    const left = new Map<string, number>();
    for (const print of prints) left.set(print, (left.get(print) ?? 0) + 1);
    const added = new Set(known.filter((text) => this.has(text)));
    for (const [text, lines] of this.#lines)
      if (lines.length > (left.get(printOf(text)) ?? 0)) added.add(text);
    return added;
  }
}

/**
 * One step of a finding's way: what does it again in the same script, and what was done, exactly. A report of before
 * `act` has only the first, which leads to the find where it still can, but proves nothing of it. The site is where play
 * stood before it.
 */
export interface Witness extends Partial<Done>, Partial<Site> {
  readonly input: Input;
  /** Every outcome of chance, in order; in a report of before `line` existed, `null` for one left to the session. */
  readonly draws: readonly (Drawn | null)[];
}

/**
 * A fault, by all that tells it from another one in this script and in a later version of it. `ours`: a session that
 * failed by a fault of the engine or the compiler (`isOwnFault`); `slow`: a freeze that ends after all; `long`: a session
 * of days; `save`: a save that the engine does not write, refuses or reads back as another session; `value`: an expression
 * that left a value of a kind that the compiler had ruled out; `scene`: no fault, see `NOT_THERE`.
 */
export interface Fault extends Omit<Partial<Site>, "line"> {
  readonly kind:
    "crash" | "ours" | "frozen" | "stuck" | "broken" | "slow" | "long" | "save" | "value" | "scene";
  readonly code: string;
  readonly message: string;
  readonly at: string | null;
  /** The text of the line at `at`; the rest of its `Site` is where in it the fault is, with `by` only for a `long` one. */
  readonly line?: string | null;
  /** For a failed session: the expression that failed, and how far into its statement it stands. For a watch: `Lost.what`. */
  readonly part?: string;
  readonly within?: number;
  /** What a value can break there (`Risk.what`), or `null`. */
  readonly does?: string | null;
  /** For a failure inside a function: what called it; `null` where many others do. */
  readonly calledAt?: string | null;
  readonly caller?: Site | null;
  /** For what a watch found: which look showed it, of a watch that looks each time. */
  readonly look?: Look;
  /** For a value: what GOD had put in from outside, where only such a play showed it. */
  readonly changed?: Changed;
}

/** A `Change` as a report tells it, by the line that reads the value. */
export interface Changed extends Omit<Change, "at"> {
  readonly at: string;
}

/**
 * What a report's way tells, by the version of what is told. Only a way with this one, which its own report played again,
 * can prove anything: an older report may leave out what it did not know, down to the draws of a start.
 */
export const EVIDENCE = 1;
/**
 * The same for a find of a watch, which goes by the very look that showed it too. A report of before 2 did not keep that,
 * or not all of it, so its finds can lead to that look again but prove nothing of it.
 */
export const WATCH_EVIDENCE = 2;

/** A finding as a reader gets it. */
export interface Found extends Fault {
  /** How often the search met it, without the ways of earlier finds. */
  readonly seen: number;
  /** Whether the way of an earlier find led to it again. */
  readonly earlier?: boolean;
  /** The earlier finds, by `proofOf`, whose ways showed it as they were or, for a `Past`, are gone. */
  readonly proofs?: readonly string[];
  readonly replayed: boolean;
  /** `EVIDENCE`, or `WATCH_EVIDENCE`, of when it was found, where its way tells all that it did. */
  readonly evidence?: number;
  /** For a failure no session got past: the share of the reachable code that lies behind it, in percent. */
  readonly behind: number;
  readonly way: readonly string[];
  /** The same way as it was played, with every answer and every outcome of chance, for `Search.replay`. */
  readonly steps: readonly Witness[];
}

/** One thing that a way did: an answer, or a draw that came after it. */
export interface Deed {
  /** Two are the same where this is; `null` where the report does not say what was done or drawn. */
  readonly text: string | null;
  /** Whether it is also known where, and by which calls play came there. */
  readonly isSited: boolean;
  /** The line that asked or drew; none for a return. */
  readonly line?: string;
  /** Whether it goes with that line, as an answer or a draw does: a press of a permanent button does not. */
  readonly isBound: boolean;
  readonly isDraw: boolean;
  /** Which of the steps did it. */
  readonly step: number;
}

/** Whether `input` answers the question at which play stands: the player can do anything else at another one too. */
export const isAnswer = (input: Input): boolean => input.do === "answer" || input.do === "form";

/** What `steps` did, one after another. */
export function deedsOf(steps: readonly Witness[]): Deed[] {
  const lineOf = (line: string | undefined): { line?: string } =>
    line === undefined ? {} : { line };
  return steps.flatMap((each, step) => {
    const draws = each.draws.map((drawn): Deed => ({
      text: exactDraw(drawn),
      isSited: drawn !== null && isSited(drawn),
      ...lineOf(drawn?.line),
      isBound: true,
      isDraw: true,
      step,
    }));
    if (each.input.do === "start") return draws;
    const line = each.input.do === "again" ? undefined : each.line;
    const isBound = isAnswer(each.input);
    const isKnown = isSited(each) || (each.act?.act === "again" && !each.act.leaves);
    const text = exactAnswer(each);
    return [{ text, isSited: isKnown, ...lineOf(line), isBound, isDraw: false, step }, ...draws];
  });
}

const isSited = (site: Parameters<typeof exactSite>[0]): boolean => exactSite(site) !== null;

function exactAnswer({ act, edits, answers, ...where }: Witness): string | null {
  if (act === undefined || !isWhole(act)) return null;
  // Where a session ended says nothing of the return that comes after it.
  const site = act.act === "again" && !act.leaves ? "" : exactSite(where);
  const done = { act, ...(edits && { edits }), ...(answers && { answers }) };
  return JSON.stringify([exact(done), site]);
}

function exactDraw(drawn: Drawn | null): string | null {
  if (drawn === null) return null;
  const site = exactSite(drawn);
  const { kind, draw, call, got } = drawn;
  if (kind === "failure") return JSON.stringify([kind, draw, call, site]);
  // Where a card lay among the others says nothing.
  const gave = "value" in drawn ? drawn.value : got?.map(({ text, nth, of }) => [text, nth, of]);
  return gave === undefined ? null : JSON.stringify([kind, draw, call, gave, site]);
}

/** The same for two sites that are one, or `null` where not all of it is known. */
export const exactSite = ({
  line,
  column,
  twin,
  by,
}: Pick<Fault, "line" | "column" | "twin" | "by">): string | null =>
  typeof line !== "string" || column === undefined || by === null
    ? null
    : JSON.stringify([line, column, twin, by]);

/**
 * Which look of a watch it was: at the save of which wait, or at the value of which expression, in which step, by which
 * calls, and the how manieth there since the start of play; `null` where the watch did not look each time.
 */
export interface Look extends Site {
  /** For a value: a print of the whole text of the expression that begins there. */
  readonly of?: string;
  readonly step: number;
  readonly nth: number | null;
}

/** The same for two looks that are one, in two versions of a script; `null` where not all of it is known. */
export function lookOf(look: Look | undefined): string | null {
  if (look === undefined || look.nth === null) return null;
  const site = exactSite(look);
  return site === null ? null : JSON.stringify([look.of ?? "save", site, look.step, look.nth]);
}

/** Whether `steps` say what was done and drawn, so that a player can do it again. */
export const isDoable = (steps: readonly Witness[]): boolean =>
  deedsOf(steps).every(({ text }) => text !== null);
/** Whether they also say where. */
export const isTold = (steps: readonly Witness[]): boolean =>
  isDoable(steps) && deedsOf(steps).every((each) => each.isSited);

/** Whether two ways did exactly the same. */
export const isSameWay = (one: readonly Witness[], other: readonly Witness[]): boolean =>
  isDoable(one) && textsOf(one) === textsOf(other);
const textsOf = (steps: readonly Witness[]): string =>
  JSON.stringify(deedsOf(steps).map(({ text }) => text));

/** Whether the way of `found` led to it when its report played it again, and tells all that it did. */
export const isProven = ({ kind, replayed, evidence }: Found): boolean =>
  replayed && evidence === (isWatched(kind) ? WATCH_EVIDENCE : EVIDENCE);

/**
 * The same for one fault by one way alone, of a watch's find by one look too; `null` where the report does not prove it.
 */
export function proofOf(found: Found): string | null {
  if (!isProven(found)) return null;
  if (!isWatched(found.kind)) return printOf(`${faultOf(found)} ${textsOf(found.steps)}`);
  const look = lookOf(found.look);
  if (look === null || !isTold(found.steps)) return null;
  return printOf(JSON.stringify([WATCH_EVIDENCE, faultOf(found), look, textsOf(found.steps)]));
}

/** Of two ways to one fault, the lower is kept: one that proves it first, then fewer steps, then fewer words. */
export type Worth = readonly [proves: 0 | 1, steps: number, words: number];
export const byWorth = (a: Worth, b: Worth): number => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
const worthOf = (found: Found): Worth => [
  isProven(found) ? 0 : 1,
  found.steps.length,
  found.way.join().length,
];
export const byWay = (a: Found, b: Found): number => byWorth(worthOf(a), worthOf(b));

/** A find of an earlier report, to be played again. */
export interface Earlier extends Found {
  /** The texts of the lines that the script got since that way led to it. */
  readonly added: ReadonlySet<string>;
}

/**
 * An earlier find that did not show this time: `gone`, or `unsure` where its way could not be played as it was. Of a
 * watch, each find of each earlier report, with the answer to it alone: `same` where its very look showed it again. `why`
 * says what that rests on.
 */
export interface Past extends Found {
  readonly state: "same" | "gone" | "unsure";
  readonly why: string;
  /** `Earlier.added`, for the next play. */
  readonly added: readonly string[];
}

/** A session longer than this is worth a question to the script's creator. */
export const LONG_MS = 24 * 3_600_000;
/** How many ways to one fault are kept, so that one that is gone or unsure costs each play little. */
const WAYS = 3;

/** What a message says apart from the values in it. A duration is one value: "-1 hour 30 minutes". */
export const said = (message: string): string =>
  message.replace(
    /'[^']*'|"[^"]*"|-?\d[\d.]*(?:(?: (?:calendar )?(?:year|month|day|hour|minute|second|millisecond)s?)(?: \d[\d.]*(?= ))?)*/gu,
    "#",
  );

/** Whether a find is a session that failed, by a fault of the script or by one of ours. */
export const isFailure = (kind: Found["kind"]): boolean => kind === "crash" || kind === "ours";
/** Whether a session ends where a find of `kind` is, so that nothing behind it runs. */
export const isStop = (kind: Found["kind"]): boolean => isFailure(kind) || kind === "scene";

/** The code with which a session stops at a scene that is not there yet. That is no fault. */
export const NOT_THERE = "TSR073";
/**
 * Which scene that message names, up to its last quote: a file that is not written yet and then has nothing to play is one
 * scene. There is one find for each, whatever leads to it.
 */
export const sceneOf = (message: string): string => message.slice(0, message.lastIndexOf("'"));

/** The name by which `--off` knows the watch that finds each kind. */
export const WATCH_OF = { save: "save", value: "values" } as const;
/** Whether a find is a watch's. */
export const isWatched = (kind: Found["kind"]): kind is keyof typeof WATCH_OF =>
  Object.hasOwn(WATCH_OF, kind);

/**
 * What two versions of this tool, or two plays, both call one kind: a freeze is `slow` where a longer wait ended it, and
 * a `scene` was a crash before #9654.
 */
export const kindOfFault = ({ kind, code }: Fault): string =>
  `${kind === "slow" ? "frozen" : isStop(kind) ? "crash" : kind} ${code}`;

/** Which fault it is, the same for each way that leads to it in one version of a script. */
export function faultOf(fault: Fault): string {
  const { kind, at, line = at, column, twin, message, part, within, caller, look, changed } = fault;
  if (kind === "long") return kind;
  if (fault.code === NOT_THERE) return sceneOf(message);
  // The engine's fault, whichever line shows it.
  if (kind === "save") return `${kind} ${part}`;
  // The expression's, whichever call led there. One that only a value of GOD's own brings is another one: it can be right.
  if (kind === "value")
    return JSON.stringify([kind, line, column, twin, look?.of, part, changed !== undefined]);
  const [first] = said(message).split("\n");
  const failed = isFailure(kind) ? [part, within, caller] : [];
  return JSON.stringify([
    kindOfFault(fault),
    line,
    column,
    twin,
    ...(kind === "frozen" || kind === "slow" ? [] : [first, ...failed]),
  ]);
}

/**
 * Whether `now` is the fault `then` of an earlier version of the script, by all that says which one it is. Where a line
 * was reworded, or one of several that read the same is gone, nothing says so. What a save loses is one fault anywhere.
 */
export function isSameFault(then: Fault, now: Fault): boolean {
  if (kindOfFault(then) !== kindOfFault(now)) return false;
  if (isWatched(then.kind)) return faultOf(then) === faultOf(now);
  if (then.kind === "long") return true;
  if (then.code === NOT_THERE) return sceneOf(then.message) === sceneOf(now.message);
  const isAt = then.line === now.line && then.twin === now.twin && isOr(then.column, now.column);
  if (then.kind === "frozen" || then.kind === "slow") return isAt;
  if (said(then.message).split("\n")[0] !== said(now.message).split("\n")[0]) return false;
  if (then.kind === "broken" || typeof then.line !== "string") return true;
  // `null` stands for any call. An older report does not say which call it was, and nothing is known by it.
  const isCaller =
    then.caller === null ||
    now.caller === null ||
    ((then.caller !== undefined || typeof then.calledAt !== "string") &&
      JSON.stringify(then.caller) === JSON.stringify(now.caller));
  return isAt && isOr(then.within, now.within) && isOr(then.part, now.part) && isCaller;
}
/** A report of before it was told names no `then`. */
const isOr = (then: unknown, now: unknown): boolean => then === undefined || then === now;

/**
 * What the reports `DIR/<name>.json` found or still knew, by fault, with the shortest ways to each. Of a watch's faults
 * each find is there, in an order that is not the folders': every one is answered by itself, so none may stand in for
 * another.
 */
export function readEarlier(
  folders: readonly string[],
  name: string,
  wording: Wording,
): Earlier[][] {
  const faults = new Map<string, Map<string, Earlier>>();
  for (const folder of new Set(folders)) {
    const file = join(folder, `${name}.json`);
    if (!existsSync(file)) continue;
    // EVIDENCE: `play.ts` wrote the file from a `Report`; one of an older version lacks `earlier` and `prints`.
    const report = JSON.parse(readFileSync(file, "utf8")) as {
      readonly findings: readonly Found[];
      readonly earlier?: readonly Past[];
      readonly prints?: readonly string[];
      readonly watchEvidence?: number;
    };
    const { findings, earlier = [], prints = [], watchEvidence } = report;
    const added = wording.newSince(prints);
    for (const each of [
      ...findings.map((each) => ({ ...each, added })),
      ...earlier.map((each) => ({ ...each, added: wording.newSince(prints, each.added) })),
    ]) {
      // A report of before can have carried a find that a later one proved, without what proves it.
      const isOlder = isWatched(each.kind) && watchEvidence !== WATCH_EVIDENCE;
      const found: Earlier = {
        ...each,
        ...(isOlder && { evidence: 0 }),
        // One of before #9654 calls it a crash.
        ...(each.code === NOT_THERE && { kind: "scene" }),
      };
      const fault = faultOf(found);
      const ways = faults.get(fault) ?? new Map<string, Earlier>();
      const isAsked = isWatched(found.kind);
      const way = isAsked ? requestOf(found) : wayOf(found);
      const known = ways.get(way);
      if (known === undefined || (isAsked ? byRequest : byWay)(found, known) < 0)
        ways.set(way, found);
      faults.set(fault, ways);
    }
  }
  const all = [...faults].map(([fault, ways]) => ({ fault, ways: [...ways.values()] }));
  const isAsked = ({ ways }: (typeof all)[number]): boolean => isWatched(ways[0]!.kind);
  return [
    ...all.filter((each) => !isAsked(each)).map(({ ways }) => ways.sort(byWay).slice(0, WAYS)),
    ...all
      .filter(isAsked)
      .sort((a, b) => (a.fault < b.fault ? -1 : 1))
      .map(({ ways }) => ways.sort(byRequest)),
  ];
}

const wayOf = ({ steps }: Found): string =>
  isTold(steps) ? textsOf(steps) : JSON.stringify(steps);
/**
 * The same for two finds of a watch that ask the same of a play: that look, by the very steps, with as much to prove it.
 * Two ways that do the same can still part in another version of the script, where only the place of an option is left.
 */
const requestOf = (found: Found): string => JSON.stringify([statusOf(found), found.steps]);
const statusOf = (found: Found): string =>
  JSON.stringify([faultOf(found), found.look, isProven(found)]);
const textOfRow = (found: Found): string =>
  JSON.stringify([requestOf(found), found.at, found.message, found.evidence, found.replayed]);
/** The shorter way first. The rest is only there so that the order of the reports says nothing. */
const byRequest = (a: Found, b: Found): number =>
  byWay(a, b) || (textOfRow(a) < textOfRow(b) ? -1 : 1);

/**
 * Of a watch's finds, answered, what the next play shall ask again: of each look three ways, those that are open first,
 * without what `findings` tells already.
 */
export function askedAgain(past: readonly Past[], findings: readonly Found[]): Past[] {
  const shown = new Set(findings.map(requestOf));
  const looks = new Map<string, Past[]>();
  for (const each of past) {
    if (each.state === "same" && shown.has(requestOf(each))) continue;
    looks.set(statusOf(each), [...(looks.get(statusOf(each)) ?? []), each]);
  }
  const isOpen = ({ state }: Past): number => (state === "unsure" ? 0 : 1);
  return [...looks.values()].flatMap((each) =>
    each.sort((a, b) => isOpen(a) - isOpen(b) || byRequest(a, b)).slice(0, WAYS),
  );
}

/** What became of one fault that earlier reports found, told from all of its finds. */
export interface Outcome extends Pick<
  Past,
  "kind" | "code" | "at" | "calledAt" | "changed" | "message" | "state" | "why"
> {
  readonly fault: string;
  /** Of how many of its finds nothing is known. The rest of this is of the first of those, if there is one. */
  readonly open: number;
}

export function outcomesOf(past: readonly Past[]): Outcome[] {
  const faults = new Map<string, Past[]>();
  for (const each of past) faults.set(faultOf(each), [...(faults.get(faultOf(each)) ?? []), each]);
  return [...faults].map(([fault, all]) => {
    const open = all.filter(({ state }) => state === "unsure");
    const { kind, code, at, calledAt, changed, message, state, why } = open[0] ?? all.at(-1)!;
    return {
      ...(calledAt !== undefined && { calledAt }),
      ...(changed && { changed }),
      fault,
      kind,
      code,
      at,
      message,
      state,
      why,
      open: open.length,
    };
  });
}
