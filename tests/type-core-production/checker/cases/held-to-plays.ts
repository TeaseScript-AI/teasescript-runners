/** Holds the plan that a checker gives the scripts with a written play against those plays and against the judge. */
import type { Checker } from "../checker-type.js";
import { played, type Program, programOf } from "../compile-and-play.js";
import { Judge } from "../judge/judge.js";
import { NotTaken } from "../judge/stops.js";
import { everyWay, isFailing, OUTCOMES, playOf } from "./every-way.js";
import type { Script } from "./listed.js";
import type { PlayedScript } from "./played.js";
import { type Message, OWN, OWN_LIMIT, toldOf } from "./told.js";

const WRITTEN = [
  "scripts",
  "plays",
  "fails",
  "an owed error is missing",
  "an error where none belongs",
  "a written play goes another way",
  "a written stop that no play comes to",
  "a stop where none is written",
  ...OUTCOMES,
  "no judge",
  "no plan",
  "refused",
  "not every choice",
  "threw",
] as const;
type Column = (typeof WRITTEN)[number];
const FAILING: ReadonlySet<Column> = new Set([
  "an owed error is missing",
  "an error where none belongs",
  "a written play goes another way",
  "a written stop that no play comes to",
  "no plan",
  "threw",
  ...OUTCOMES.filter(isFailing),
]);
const MAIN = "main.tease";
const MOST_NOTES = 3;

/** One script, with each thing that is to be told of it under the column that counts it. */
interface Row {
  readonly script: PlayedScript;
  readonly notes: Map<Column, string[]>;
  plays: number;
}
export interface HeldToPlays {
  readonly table: string;
  readonly differences: readonly string[];
  readonly isFailed: boolean;
}

export async function heldToPlays(
  scripts: readonly PlayedScript[],
  checker: Checker,
): Promise<HeldToPlays> {
  const rows: Row[] = [];
  for (const script of scripts) {
    const row: Row = { script, notes: new Map(), plays: 0 };
    rows.push(row);
    try {
      await hold(row, checker);
    } catch (error) {
      put(row, "threw", error instanceof Error ? error.message : String(error));
    }
  }
  return {
    table: tableOf(rows),
    differences: rows.flatMap(linesOf),
    isFailed: rows.some(isFailed),
  };
}
function put({ notes }: Row, column: Column, text: string): void {
  notes.set(column, [...(notes.get(column) ?? []), text]);
}
const isFailed = ({ notes }: Row): boolean => [...notes.keys()].some((each) => FAILING.has(each));

async function hold(row: Row, checker: Checker): Promise<void> {
  const { script } = row;
  const project: Script = {
    files: [{ path: MAIN, source: script.source }],
    globals: {},
    hostFunctions: {},
    storage: {},
  };
  const told = toldOf(project, checker, { errors: "errors" });
  if (told.refusedBefore.length > 0) {
    const text = told.refusedBefore.map(({ at, code }) => `${at} ${code}`).join(", ");
    put(row, "refused", `${text}${script.refused === null ? "" : ", as written"}`);
    return;
  }
  holdErrors(row, told.said);
  const { plan, errors } = toldOf(project, checker, { errors: "warnings" });
  if (plan === null) {
    const isOwn =
      errors.length === 0 || errors.some(({ code }) => code === OWN_LIMIT || code === OWN);
    const text = errors.map(({ at, code, text: words }) => `${at} ${code} ${words}`).join(" ;; ");
    put(row, isOwn ? "no plan" : "refused", text);
    return;
  }
  const program = await programOf(plan);
  holdWrittenPlays(row, program);
  const stops = new Set<string>();
  let isWhole = true;
  for (const storage of script.saved) {
    const judge = judgeOf(row, { ...project, storage });
    if (judge === null) return;
    const ways = everyWay(program, judge, told.said, storage);
    row.plays += ways.plays;
    isWhole &&= ways.isWhole;
    for (const at of ways.stops) stops.add(at);
    for (const { outcome, text } of ways.notes) put(row, outcome, text);
  }
  if (!isWhole) put(row, "not every choice", `${row.plays} played`);
  holdStops(row, stops, isWhole);
}

function judgeOf(row: Row, world: ConstructorParameters<typeof Judge>[0]): Judge | null {
  let why: string | null;
  try {
    const judge = new Judge(world);
    ({ notTaken: why } = judge.judge());
    if (why === null) return judge;
  } catch (error) {
    if (!(error instanceof NotTaken)) throw error;
    why = error.message;
  }
  put(row, "no judge", why);
  return null;
}

/** The errors that the text owes, by line; a line where a play stops may have one too. */
function holdErrors(row: Row, said: readonly Message[]): void {
  const { at, errors, plays } = row.script;
  const own = said.filter(({ severity }) => severity === "error");
  for (const line of errors ?? [])
    if (!own.some((each) => each.at === `${MAIN}:${line}`))
      put(row, "an owed error is missing", `line ${line}`);
  if (at === "some") return;
  const known = [...(errors ?? []), ...(at ?? []), ...plays.flatMap(({ gives }) => stopOf(gives))];
  for (const each of own)
    if (!known.some((line) => each.at === `${MAIN}:${line}`))
      put(row, "an error where none belongs", `${each.at} ${each.text}`);
}
const stopOf = (gives: string): readonly number[] =>
  [...gives.matchAll(/stops (\d+)/gu)].map(([, line]) => Number(line));

function holdWrittenPlays(row: Row, program: Program): void {
  for (const { deeds, gives } of row.script.plays)
    for (const isRestored of [false, true]) {
      const left = [...deeds];
      const isJson = gives.includes(" check") || gives.includes(" use") || row.script.says !== null;
      // (the answers of `expected.txt` are those of its questions alone, and "No" once they have run out)
      const play = played(
        program,
        (asks) => (isJson ? (left.shift() ?? null) : asks ? (left.shift() ?? "No") : null),
        isRestored,
      );
      const heard = playOf(play);
      if (heard !== gives.replace(/(stops \d+) (?:check|use)$/u, "$1"))
        put(
          row,
          "a written play goes another way",
          `${JSON.stringify(deeds)}${isRestored ? " from saves" : ""}: ${heard} | written: ${gives}`,
        );
    }
}

function holdStops(row: Row, stops: ReadonlySet<string>, isWhole: boolean): void {
  const { at } = row.script;
  if (at === "some") {
    if (stops.size === 0) put(row, "a written stop that no play comes to", "any");
    return;
  }
  if (at === null) return;
  for (const line of at)
    if (isWhole && !stops.has(`${MAIN}:${line}`))
      put(row, "a written stop that no play comes to", `line ${line}`);
  for (const line of stops)
    if (!at.some((each) => line === `${MAIN}:${each}`))
      put(row, "a stop where none is written", line);
}

const PLAIN: ReadonlySet<Column> = new Set(["as the rules say", "not every choice"]);
function linesOf({ script, notes }: Row): readonly string[] {
  return [...notes]
    .filter(([column]) => !PLAIN.has(column))
    .map(([column, all]) =>
      [
        script.file,
        script.name,
        column,
        `${all.length}`,
        [...new Set(all)].slice(0, MOST_NOTES).join(" ;; "),
      ]
        .map((cell) => cell.replaceAll(/\s+/gu, " "))
        .join("\t"),
    );
}
/** For each column: the scripts that it holds for, and how often over all plays. */
function tableOf(rows: readonly Row[]): string {
  const sums = new Map<Column, readonly [scripts: number, times: number]>();
  for (const column of WRITTEN) {
    const own = rows.map(({ notes }) => notes.get(column)?.length ?? 0);
    sums.set(column, [own.filter((times) => times > 0).length, own.reduce((a, b) => a + b, 0)]);
  }
  sums.set("scripts", [rows.length, rows.length]);
  sums.set("plays", [
    rows.filter(({ plays }) => plays > 0).length,
    rows.reduce((sum, { plays }) => sum + plays, 0),
  ]);
  const failed = rows.filter(isFailed).length;
  sums.set("fails", [failed, failed]);
  return ["\tscripts\ttimes", ...[...sums].map((each) => each.flat().join("\t"))].join("\n");
}
