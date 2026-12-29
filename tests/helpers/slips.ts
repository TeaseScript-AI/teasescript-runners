import { isDeepStrictEqual } from "node:util";
import { Script as VmScript } from "node:vm";

import { compileProject, type ProjectDiagnostic } from "../../src/compiler.js";
import type { InstructionPlan } from "../../src/plan/model.js";
import type { InterpreterEvent } from "../../src/runtime/events.js";
import { type GeneratedPlayInput, playGenerated } from "./generated-play/generated-play.js";
import type { PlayEnding } from "./generated-play/play.js";

/** `main.tease`, or each file of a package by its path, `main.tease` among them. */
export type Script = string | Readonly<Record<string, string>>;

/**
 * One thing a player meets: a text said without a speaker as it is, anything else as its kind and what belongs to it,
 * such as `["wait", 90]`, `["choice", "Yes", "No"]` or `["say as", "vera", "Hi"]`.
 */
export type Met = string | readonly (string | number | boolean)[];

/** A slip of a creator, what they must hear, and what comes out for who does exactly that. */
export interface Slip {
  /** What went wrong, in a few words: the test's title. */
  readonly name: string;
  readonly slip: Script;
  /**
   * What the first error must say to do, in the order it says it, from V30 or the issue and never copied from what the
   * compiler happens to say. No other code may stand before it in the error.
   */
  readonly hears: string | readonly string[];
  /** The first error's line, counted from 1. */
  readonly line: number;
  /** The file it stands in, where that is not `main.tease`. */
  readonly file?: string;
  readonly errors: number;
  /**
   * Doing what `hears` says and no more, also where that is not what was meant: `from` stands once in the slip, and `to`
   * takes its place. `to` must hold all code that `hears` quotes and `from` lacks.
   */
  readonly from: string;
  readonly to: string;
  /**
   * The code that `to` takes from the error, where the error does not quote it as it is written: a word of a list
   * without quotes, or the fixed part of an example such as 'greet(...)'.
   */
  readonly takes?: string;
  /** What the creator meant to write. */
  readonly meant: Script;
  /** What `meant` gives the player, and so what the slip must give after `from` became `to`. */
  readonly comesOut: readonly Met[];
}

/** A slip whose answer is still poor names the step or issue that repairs it. */
export type KnownSlip = Slip & { readonly poor?: string };

/** A script without a slip, which must stay without an error or a warning. */
export type RightScript = Pick<Slip, "name" | "comesOut"> & { readonly right: Script };

const MAIN = "main.tease";
const FRESH = { seed: 20260713 };
/** Reading times count too, so a loop that says something for ever ends its play here. */
const END = { answers: 30 };
/** The most ms one run may take before its play is cut off; a small script's takes a few. */
const RUN_MS = 5_000;
const RUN = new VmScript("run()");
const SHOWN_LINES = 12;

const filesOf = (script: Script): [path: string, source: string][] =>
  typeof script === "string" ? [[MAIN, script]] : Object.entries(script);

const textOf = (script: Script): string =>
  filesOf(script)
    .map(([path, source]) => (path === MAIN ? source : `--- ${path}\n${source}`))
    .join("\n");

const compiled = (script: Script) =>
  compileProject(filesOf(script).map(([path, source]) => ({ path, source })));

const indented = (text: string): string => text.replaceAll(/^/gmu, "    ");

const placed = ({ path, severity, code, message, span }: ProjectDiagnostic): string =>
  `${path === MAIN ? "" : `${path}, `}line ${span.start.line + 1}: ${severity} ${code}: ${message}`;

/** `lines`, cut to `SHOWN_LINES` around the one at `at`. */
function listed(lines: readonly string[], at = 0): string {
  if (lines.length === 0) return "    (nothing)";
  const from = Math.max(0, at - SHOWN_LINES / 2);
  const to = from + SHOWN_LINES;
  return indented(
    [
      ...(from > 0 ? [`… ${from} before`] : []),
      ...lines.slice(from, to),
      ...(lines.length > to ? [`… ${lines.length - to} more`] : []),
    ].join("\n"),
  );
}

/** Errors first, so that a cut list still shows the first one. */
const answers = (diagnostics: readonly ProjectDiagnostic[]): string =>
  listed(
    [
      ...diagnostics.filter(({ severity }) => severity === "error"),
      ...diagnostics.filter(({ severity }) => severity !== "error"),
    ].map(placed),
  );

/** What the player meets at `event`, or `null` where they meet nothing. */
function metAt(event: InterpreterEvent): Met | null {
  if (event.kind === "say")
    return event.speaker === null ? event.text : ["say as", event.speaker.identifier, event.text];
  if (event.kind === "messageUpdated") return ["message now", event.text];
  if (event.kind === "messageRemoved") return ["message removed"];
  if (event.kind === "runtimeFailure") return ["stops with an error", event.message];
  if (event.kind !== "actionRequested") return null;
  const { action } = event;
  switch (action.kind) {
    case "delay":
      return ["wait", (action.deadlineMs - action.createdAtMs) / 1000];
    case "interaction": {
      const { kind: _kind, accessibleName: _name, ...ui } = action.ui;
      return action.ui.kind === "choice"
        ? ["choice", ...action.ui.options.map(({ text }) => text)]
        : [
            action.interactionKind,
            ...Object.entries(ui).flatMap(([field, value]) =>
              value === null || typeof value === "object" ? [] : [`${field}: ${String(value)}`],
            ),
          ];
    }
    case "media":
      return [action.media.media, action.media.source, `volume: ${action.media.volume}`];
    case "timer":
      return ["timer", action.timer.roundDurationMs / 1000];
    case "permanentButton":
      return ["permanent button", action.button.text];
    case "mediaPlayback":
    case "chatPacingGate":
      return null;
    default:
      return [action.kind];
  }
}

/** The picture on the Stage after an operation, from its projected state. */
function pictureIn(state: unknown): string | null {
  const image: unknown =
    typeof state === "object" && state !== null && "stageImage" in state ? state.stageImage : null;
  return typeof image === "string" ? image : null;
}

/**
 * What a play of `plan` gives a player who takes the first button and types "test" or 1: the texts, waits, questions,
 * sounds, timers, buttons and errors, with the fields `metAt` names and no others. A picture counts where the play next
 * stops, so one that another replaces before that is not seen.
 */
async function comesOut(plan: InstructionPlan): Promise<Met[]> {
  const events: InterpreterEvent[] = [];
  const records: NonNullable<GeneratedPlayInput["records"]> = [];
  let ended: PlayEnding | "cut off, one run took too long";
  try {
    ({ ended } = await playGenerated({
      plan,
      fresh: FRESH,
      end: END,
      events,
      records,
      wrap: (side) => ({
        ...side,
        run: () => {
          let done: ReturnType<typeof side.run> | undefined;
          RUN.runInNewContext({ run: () => (done = side.run()) }, { timeout: RUN_MS });
          return done!;
        },
      }),
    }));
  } catch (error) {
    // (an error of the other context is no `instanceof` this one's `Error`)
    const code = typeof error === "object" && error !== null && "code" in error ? error.code : null;
    if (code !== "ERR_SCRIPT_EXECUTION_TIMEOUT") throw error;
    ended = "cut off, one run took too long";
  }
  const all: Met[] = [];
  let at = 0;
  let picture: string | null = null;
  for (const { events: given, state } of records) {
    const count = Array.isArray(given) ? given.length : 0;
    for (const event of events.slice(at, at + count)) {
      const met = metAt(event);
      if (met !== null) all.push(met);
    }
    at += count;
    const shown = pictureIn(state);
    if (shown !== picture) all.push(shown === null ? ["no picture"] : ["picture", shown]);
    picture = shown;
  }
  if (ended !== "halted" && ended !== "failed") all.push(["goes on", ended]);
  return all;
}

/** Why `script`, named `role`, does not compile clean and give `expected`; empty where it does. */
async function scriptFaults(
  role: string,
  script: Script,
  expected: readonly Met[],
): Promise<string[]> {
  const { plan, diagnostics } = compiled(script);
  if (diagnostics.length > 0 || plan === null)
    return [`${role} does not compile clean:\n${answers(diagnostics)}`];
  const given = await comesOut(plan);
  const differs = Array.from({ length: Math.max(given.length, expected.length) }).findIndex(
    (_, index) => !isDeepStrictEqual(given[index], expected[index]),
  );
  return differs === -1
    ? []
    : [
        `${role} gives, other than it must from number ${differs + 1} on:\n` +
          `${listed(
            given.map((met) => JSON.stringify(met)),
            differs,
          )}\n  and must give:\n` +
          listed(
            expected.map((met) => JSON.stringify(met)),
            differs,
          ),
      ];
}

/** Whether `piece` stands in `text` with no letter, digit or '_' of a longer word against it. */
const holds = (text: string, piece: string): boolean =>
  [...text.matchAll(new RegExp(RegExp.escape(piece), "gu"))].some(
    ({ index }) =>
      !/\w\w/u.test(text.slice(Math.max(index - 1, 0), index) + piece[0]) &&
      !/\w\w/u.test(piece.at(-1)! + text.charAt(index + piece.length)),
  );

const quotedIn = (sentences: string): string[] =>
  [...sentences.matchAll(/(?<!\w)'(.+?)'(?!\w)/gu)].map(([, piece]) => piece!);

const wordsOf = ({ hears }: Slip): readonly string[] =>
  typeof hears === "string" ? [hears] : hears;

/** Why `to` is not the doing of what `hears` says; it asks nothing of the compiler, so it holds for a poor row too. */
function doingFaults(row: Slip): string[] {
  const { from, to, takes } = row;
  const words = wordsOf(row);
  if (takes !== undefined && !words.some((each) => each.includes(takes)))
    return [`\`hears\` does not hold what the row takes from it: ${takes}`];
  const code =
    takes === undefined ? words.flatMap(quotedIn).filter((piece) => !holds(from, piece)) : [takes];
  const undone = code.filter((piece) => !holds(to, piece));
  return undone.length === 0
    ? []
    : [`\`to\` does not do what \`hears\` says; it lacks: ${undone.join("  ")}`];
}

/** Why `message` does not say `hears`, each of its words after the one before it, as the first thing to do. */
function hearingFaults(message: string, row: Slip): string[] {
  let start: number | undefined;
  let end = 0;
  for (const each of wordsOf(row)) {
    const at = message.indexOf(each, end);
    if (at === -1) return [`the first error does not say in its place: ${each}`];
    start ??= at;
    end = at + each.length;
  }
  // (an error shows a path as it is, without the script's escape)
  const slip = textOf(row.slip).replaceAll("\\\\", "\\");
  const other = quotedIn(message.slice(0, start)).filter((piece) => !holds(slip, piece));
  return other.length === 0
    ? []
    : [`before what the creator must hear, the first error shows: ${other.join("  ")}`];
}

/** What is wrong with the first error and the number of errors; empty where the creator hears what they must. */
function answerFaults(row: Slip, errors: readonly ProjectDiagnostic[]): string[] {
  const first = errors[0]!;
  const file = row.file ?? MAIN;
  return [
    ...hearingFaults(first.message, row),
    ...(first.path !== file || first.span.start.line + 1 !== row.line
      ? [`the first error must stand at ${file === MAIN ? "" : `${file}, `}line ${row.line}`]
      : []),
    ...(errors.length === row.errors
      ? []
      : [`there must be this many errors: ${row.errors}, not ${errors.length}`]),
  ];
}

/** Why the meant script, or the slip with `to` in place of `from`, does not compile clean and give `comesOut`. */
async function repairFaults({
  slip,
  from,
  to,
  meant,
  comesOut: expected,
}: Slip): Promise<string[]> {
  const faults = await scriptFaults("`meant`", meant, expected);
  const times = filesOf(slip).reduce((sum, [, source]) => sum + source.split(from).length - 1, 0);
  if (times !== 1) return [...faults, `\`from\` must stand once in the slip, not ${times} times`];
  const followed = Object.fromEntries(
    filesOf(slip).map(([path, source]) => [path, source.replace(from, () => to)]),
  );
  return [
    ...faults,
    ...(await scriptFaults("the slip with `to` in place of `from`", followed, expected)),
  ];
}

function report(script: Script, faults: readonly string[]): void {
  if (faults.length > 0)
    throw new Error(
      `\n${indented(textOf(script))}\n${faults.map((fault) => `- ${fault}`).join("\n")}`,
    );
}

/** Fails, naming all that is wrong, unless the creator hears what the row says and gets what they meant by doing it. */
export const checkSlip = (row: Slip): Promise<void> => check(row, undefined);

/**
 * `checkSlip`, but a `poor` row fails once its answer is good. Only what the compiler says may be wrong there: the slip
 * must still give an error, and `to`, `meant` and `comesOut` must be right.
 */
export const checkKnownSlip = ({ poor, ...row }: KnownSlip): Promise<void> => check(row, poor);

async function check(row: Slip, poor: string | undefined): Promise<void> {
  const { diagnostics } = compiled(row.slip);
  const errors = diagnostics.filter(({ severity }) => severity === "error");
  const answer = errors.length === 0 ? [] : answerFaults(row, errors);
  const faults = [
    ...(errors.length === 0 ? ["the slip gives no error"] : []),
    ...(poor === undefined ? answer : []),
    ...(poor !== undefined && errors.length > 0 && answer.length === 0
      ? [`the answer is good now: take \`poor: ${JSON.stringify(poor)}\` out of the row`]
      : []),
    ...doingFaults(row),
    ...(await repairFaults(row)),
  ];
  if (faults.length > 0) faults.push(`the compiler says:\n${answers(diagnostics)}`);
  report(row.slip, faults);
}

/** Fails, naming what comes instead, unless a right script compiles clean and gives what its row says. */
export async function checkRightScript({ right, comesOut: expected }: RightScript): Promise<void> {
  report(right, await scriptFaults("the script", right, expected));
}
