// What earlier reports found, so that a new play meets it again or can say that it is gone. The script may have changed
// since, so a line is known by what it says and not by its number.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { RandomDrawView } from "../src/runtime/random/random-control.js";
import {
  canonicalOutcome,
  checkedOutcome,
  type RandomOutcome,
} from "../src/runtime/random/random-kinds.js";
import type { Input } from "./world.js";

const printOf = (text: string): string =>
  createHash("sha256").update(text).digest("hex").slice(0, 12);

/** The lines of a script by what they say, since their numbers change with every edit above them. */
export class Wording {
  readonly #sources: ReadonlyMap<string, string>;
  /** Each `path:line` as `path: text`. */
  readonly #texts = new Map<string, string>();
  /** The how manieth line of its file with that text each `path:line` is. */
  readonly #counts = new Map<string, number>();
  /** The lines, as `path:line`, with each text. */
  readonly #lines = new Map<string, string[]>();

  constructor(sources: readonly { readonly path: string; readonly source: string }[]) {
    this.#sources = new Map(sources.map(({ path, source }) => [path, source]));
    for (const { path, source } of sources) {
      const had = new Map<string, number>();
      source.split("\n").forEach((line, index) => {
        const text = line.trim().slice(0, 160);
        const count = (had.get(text) ?? 0) + 1;
        had.set(text, count);
        const place = `${path}:${index + 1}`;
        this.#texts.set(place, `${path}: ${text}`);
        this.#counts.set(place, count);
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

  hasPart(text: string): boolean {
    return [...this.#sources.values()].some((source) => source.includes(text));
  }

  linesOf(text: string): readonly string[] {
    return this.#lines.get(text) ?? [];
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

/** The outcome of a draw, with the text of the line that drew it. */
export type Drawn = RandomOutcome & { readonly line?: string };

/** One step of a finding's way. `line` is the text of the line where play stood before it. */
export interface Witness {
  readonly input: Input;
  /** Every outcome of chance, in order; in a report of before `line` existed, `null` for one left to the session. */
  readonly draws: readonly (Drawn | null)[];
  readonly line?: string;
}

/**
 * A finding as a reader gets it. `ours`: a session that failed by a fault of the engine or the compiler (`isOwnFault`);
 * `slow`: a freeze that ends after all; `long`: a session of days; `save`: a save that the engine does not write,
 * refuses or reads back as another session.
 */
export interface Found {
  readonly kind: "crash" | "ours" | "frozen" | "stuck" | "broken" | "slow" | "long" | "save";
  readonly code: string;
  readonly at: string | null;
  /** The text of the line at `at`, which of the lines with that text it is, and how many there are. */
  readonly line?: string | null;
  readonly count?: number;
  readonly twins?: number;
  /** The kind of the instruction there. */
  readonly does?: string | null;
  /** For a failed session: the expression that failed, which one line can hold several of. For a save: `Fault.what`. */
  readonly part?: string;
  /** For a failure inside a function: the line that called it, and its text; `null` where many others do. */
  readonly calledAt?: string | null;
  readonly calledBy?: string | null;
  readonly message: string;
  /** How often the search met it, without the ways of earlier finds. */
  readonly seen: number;
  /** Whether the way of an earlier find led to it again. */
  readonly earlier?: boolean;
  readonly replayed: boolean;
  /** For a failure no session got past: the share of the reachable code that lies behind it, in percent. */
  readonly behind: number;
  readonly way: readonly string[];
  /** The same way with every answer and every outcome of chance, for `Search.replay`. */
  readonly steps: readonly Witness[];
}

/** A find of an earlier report, to be played again. */
export interface Earlier extends Found {
  /** The texts of the lines that the script got since that way led to it. */
  readonly added: ReadonlySet<string>;
}

/**
 * An earlier find that did not show this time: `gone`, or `unsure` where its way could not be played as it was; `why`
 * says what that rests on.
 */
export interface Past extends Found {
  readonly state: "gone" | "unsure";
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

/** Which fault a find is, the same for each way that leads to it. */
export function faultOf(found: Found): string {
  const { kind, code, at, line, count, message, part = "", calledBy = "" } = found;
  if (kind === "long") return kind;
  // The engine's fault, whichever line shows it.
  if (kind === "save") return `${kind} ${part}`;
  const where = typeof line === "string" ? `${line} ${count}` : (at ?? "");
  return isFailure(kind)
    ? `${code} ${where} ${said(message)} ${part} ${calledBy}`
    : `${code} ${where}`;
}

/** What the reports `DIR/<name>.json` found or still knew, by fault, with the shortest ways to each. */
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
    };
    const { findings, earlier = [], prints = [] } = report;
    const added = wording.newSince(prints);
    for (const found of [
      ...findings.map((each) => ({ ...each, added })),
      ...earlier.map((each) => ({ ...each, added: wording.newSince(prints, each.added) })),
    ]) {
      const fault = faultOf(found);
      const ways = faults.get(fault) ?? new Map<string, Earlier>();
      faults.set(fault, ways.set(JSON.stringify(found.steps), found));
    }
  }
  return [...faults.values()].map((ways) =>
    [...ways.values()].sort((a, b) => a.steps.length - b.steps.length).slice(0, WAYS),
  );
}

/** An outcome without its line. */
export const plain = (drawn: Drawn | null): RandomOutcome | null =>
  drawn === null ? null : canonicalOutcome(drawn);

/** The draws of a stretch of an earlier way, each given back to the line that drew it. */
export class Recall {
  readonly #left: (Drawn | null)[];
  readonly #later: (Drawn | null)[];

  /** `later`: the draws after that stretch, which count too where a question between them is gone. */
  constructor(draws: readonly (Drawn | null)[], later: readonly (Drawn | null)[] = []) {
    this.#left = [...draws];
    this.#later = [...later];
  }

  get empty(): boolean {
    return this.#left.length === 0;
  }

  /** What `draw`, at a line that says `line`, gave on that way; `undefined` where the way does not know it. */
  take(draw: RandomDrawView, line: string): RandomOutcome | null | undefined {
    const find = () =>
      this.#left.findIndex((each) => each?.line === undefined || each.line === line);
    let index = find();
    if (index < 0 && this.#later.some((each) => each?.line === line)) {
      this.#left.push(...this.#later.splice(0));
      index = find();
    }
    if (index < 0) return undefined;
    const [drawn] = this.#left.splice(index, 1);
    if (drawn === null || drawn === undefined) return null;
    const outcome = checkedOutcome(draw.support, plain(drawn));
    return typeof outcome === "string" ? undefined : outcome;
  }
}
