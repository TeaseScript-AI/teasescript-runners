/** Plays a script on the plan that a checker gives it, at every choice, and holds each play against the judge. */
import { type Answer, type Played, played, type Program } from "../compile-and-play.js";
import { TOO_SHORT } from "../judge/answers.js";
import type { FollowedPlay, Judge } from "../judge/judge.js";
import type { Message } from "./told.js";

/** What a play on the plan comes to. The first four fail a script. */
export const OUTCOMES = [
  "a wrong value gets in",
  "a right play is stopped",
  "a stop that nothing tells",
  "a save changes the play",
  "stops earlier, and every way on goes wrong",
  "out of step",
  "not followed",
  "as the rules say",
] as const;
export type Outcome = (typeof OUTCOMES)[number];
const FAILING: ReadonlySet<Outcome> = new Set(OUTCOMES.slice(0, 4));
export const isFailing = (outcome: Outcome): boolean => FAILING.has(outcome);

export interface Note {
  readonly outcome: Outcome;
  readonly text: string;
}
export interface EveryWay {
  readonly notes: readonly Note[];
  readonly plays: number;
  /** The lines where some play stopped, as `main.tease:3`. */
  readonly stops: ReadonlySet<string>;
  /** Whether every choice was played; else the first ones of them. */
  readonly isWhole: boolean;
}
const MOST_PLAYS = 200;
const MOST_PRESSES = 2;
/** Behind so many waits a play takes one fixed way. */
const MOST_TURNS = 10;
const MAIN = "main.tease";

export const playOf = ({ says, stop, end }: Played): string => {
  const said = says.map((text) => `"${text}"`).join(", ");
  const own = stop === null ? "" : `; stops ${stop.line}`;
  return `${said || "nothing"}${own}${end === "halted" || stop !== null ? "" : `; ${end}`}`;
};
/** Whether a message stands at a line, or names it in its words. */
const isTold = (said: readonly Message[], line: number): boolean =>
  said.some(
    ({ at, text }) => at === `${MAIN}:${line}` || new RegExp(`\\bline ${line}\\b`, "u").test(text),
  );

export function everyWay(
  program: Program,
  judge: Judge,
  said: readonly Message[],
  saved: Readonly<Record<string, unknown>>,
): EveryWay {
  const world = {
    scriptStorage: Object.entries(saved).map(([key, value]) => ({
      key,
      // EVIDENCE: invariant: what is saved was read from JSON.
      value: value as string | number | boolean | null,
    })),
  };
  const notes: Note[] = [];
  const stops = new Set<string>();
  const todo: (readonly number[])[] = [[]];
  let plays = 0;
  for (; todo.length > 0 && plays < MOST_PLAYS; plays += 1) {
    const choices = plays % 2 === 0 ? todo.shift()! : todo.pop()!;
    const { play, taken, sizes, deeds } = oneWay(program, choices, false, world);
    for (let i = choices.length; i < sizes.length; i += 1)
      for (let other = 1; other < sizes[i]!; other += 1) todo.push([...taken.slice(0, i), other]);
    const again = oneWay(program, choices, true, world).play;
    const heard = `${JSON.stringify(deeds)}: ${playOf(play)}`;
    const note = (outcome: Outcome, text = ""): void => {
      notes.push({ outcome, text: text === "" ? heard : `${heard} | ${text}` });
    };
    if (playOf(again) !== playOf(play)) note("a save changes the play", playOf(again));
    if (play.stop !== null) {
      stops.add(`${MAIN}:${play.stop.line}`);
      if (!isTold(said, play.stop.line)) note("a stop that nothing tells", play.stop.message);
    }
    const [outcome, text] = heldToRules(play, deeds, judge);
    note(outcome, text);
  }
  return { notes, plays, stops, isWhole: todo.length === 0 };
}

function oneWay(
  program: Program,
  choices: readonly number[],
  isRestored: boolean,
  world: Parameters<typeof played>[3],
) {
  const taken: number[] = [];
  const sizes: number[] = [];
  const deeds: Answer[] = [];
  let presses = 0;
  const play = played(
    program,
    (asks, buttons) => {
      const at = taken.length;
      const captions = presses < MOST_PRESSES ? [...new Set(buttons)] : [];
      const ways: readonly Answer[] = [
        ...(asks ? ["Yes", "No"] : [null]),
        ...captions.map((press) => ({ press })),
      ];
      const isFixed = at >= MOST_TURNS;
      const own = choices[at] ?? (isFixed && asks ? ((at * 7 + 3) >> 2) & 1 : 0);
      const deed = ways[own]!;
      taken.push(own);
      sizes.push(isFixed ? 1 : ways.length);
      deeds.push(deed);
      if (typeof deed === "object" && deed !== null) presses += 1;
      return deed;
    },
    isRestored,
    world,
  );
  return { play, taken, sizes, deeds };
}

function heldToRules(
  { says, stop, end }: Played,
  deeds: readonly Answer[],
  judge: Judge,
): readonly [Outcome, string] {
  if (stop === null && end !== "halted") return ["not followed", end];
  const own = judge.follow(deeds);
  const at = stop === null ? null : `${MAIN}:${stop.line}`;
  if (own.lost === TOO_SHORT && at !== null)
    return canGoWell(judge, deeds)
      ? ["a right play is stopped", stop!.message]
      : ["stops earlier, and every way on goes wrong", stop!.message];
  if (own.lost !== null) return ["not followed", own.lost];
  const ruled =
    own.stop === null ? "" : `by the rules it stops at ${own.stop.at}: ${own.stop.text}`;
  if (own.stop === null) {
    if (at !== null) return ["a right play is stopped", stop!.message];
    const isLike = own.left === 0 && own.says.length === says.length;
    return isLike ? ["as the rules say", ""] : ["out of step", `by the rules ${saidBy(own)}`];
  }
  if (at === own.stop.at) return ["as the rules say", ""];
  // (a check may stand before the line of the fault, within the same step)
  if (at !== null && own.came.has(at) && own.left === 0 && own.says.length >= says.length)
    return ["stops earlier, and every way on goes wrong", ruled];
  return ["a wrong value gets in", ruled];
}
const saidBy = ({ says, left }: FollowedPlay): string => `${says.length} lines, ${left} deeds left`;

const MOST_WAYS_ON = 60;
/** Whether some way on from here keeps to the rules until the end. */
function canGoWell(judge: Judge, deeds: readonly Answer[]): boolean {
  const todo: (readonly Answer[])[] = [deeds];
  const captions = new Set(
    deeds.flatMap((deed) => (typeof deed === "object" && deed !== null ? [deed.press] : [])),
  );
  for (let i = 0; todo.length > 0 && i < MOST_WAYS_ON; i += 1) {
    const own = todo.shift()!;
    const { stop, lost } = judge.follow(own);
    if (stop === null && lost === null) return true;
    if (lost === TOO_SHORT)
      for (const next of [null, "Yes", "No", ...[...captions].map((press) => ({ press }))])
        todo.push([...own, next]);
  }
  return false;
}
