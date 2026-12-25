// The search: long plays from an archive of live sessions, kept wherever play showed something new. It learns answers and
// dates from what the script compares them with, and repeats a stretch of play that brings a missed comparison closer.
import type { RandomDrawView } from "../src/runtime/random/random-control.js";
import type { RandomOutcome } from "../src/runtime/random/random-kinds.js";
import type { FormUi } from "../src/plan/model.js";
import { CLOCK_FUNCTIONS } from "../src/language-facts.js";
import {
  type Drawn,
  type Earlier,
  type Found,
  LONG_MS,
  type Past,
  plain,
  Recall,
  said,
  type Witness,
} from "./earlier.js";
import { kindOf, lineOf, type Script, type Watch } from "./engine.js";
import { Place } from "./place.js";
import { PlayMap } from "./play-map.js";
import { fitting, foundPart, ofLength, partsOf, type Typed, typed, workedOut } from "./texts.js";
import {
  chance,
  hashOf,
  type Input,
  isClockField,
  type Payload,
  photo,
  type When,
  World,
} from "./world.js";

export interface Step {
  readonly from: Step | null;
  readonly input: Input;
  /** The outcomes chosen for the step's random draws, in order; `null` for one left to the session. */
  readonly draws: Draws;
  readonly depth: number;
  /** The place where play stood before it. */
  readonly at: number;
}

type Draws = readonly (RandomOutcome | null)[];

/** How the way of an earlier find ended: whether the find showed again, and what that rests on where it did not. */
interface Followed {
  readonly met: boolean;
  /** Why the way says nothing about the find, or "". */
  readonly unsure: string;
  /** Why the find is gone, where `unsure` is "". */
  readonly gone: string;
}

interface Node {
  readonly world: World;
  readonly path: Step | null;
  readonly cell: string;
  picks: number;
  /** How many things no play had shown before the step to this node showed. */
  readonly news: number;
}

/** A comparison seen with one result only, and the play that came closest to the other one. */
export interface Target {
  readonly place: number;
  readonly want: boolean;
  operator: string;
  best: number;
  first: number;
  left: unknown;
  right: unknown;
  node: Node | null;
  /** The stretches of play that brought it closer, the one with the most gain per step first. */
  routes: { readonly steps: readonly Input[]; rate: number }[];
  tries: number;
}

/** A condition that went one way only, though a run can take the other. */
interface Gate {
  readonly at: number;
  /** Where the way it has not taken leads. */
  readonly behind: number;
  /** The instructions that give it the value it waits for. */
  readonly suppliers: readonly number[];
  /** Whether a counter among them works toward that value. */
  readonly counts: boolean;
  tries: number;
}

export interface Finding {
  readonly kind: "crash" | "frozen" | "stuck" | "broken";
  readonly key: string;
  readonly code: string;
  readonly message: string;
  readonly instruction: number | null;
  path: Step | null;
  /** How often the search met it, without the ways of earlier finds. */
  seen: number;
  /** Whether the way of an earlier find led to it again. */
  earlier: boolean;
}

export interface Options {
  readonly seconds: number;
  /** At most this many steps, so that two runs can be compared whatever the machine's load. */
  readonly steps: number;
  readonly seed: number;
  /** The run stops once this many steps, or as many as it had made by then, brought nothing new. */
  readonly patience: number;
  readonly off: ReadonlySet<string>;
  /** What earlier reports found, by fault, with the ways to each: played again before the search. */
  readonly earlier?: readonly (readonly Earlier[])[];
}

const FLIP: Readonly<Record<string, (left: number, right: number, want: boolean) => number>> = {
  "==": (a, b, want) => (want ? Math.abs(a - b) : 1),
  "!=": (a, b, want) => (want ? 1 : Math.abs(a - b)),
  "<": (a, b, want) => (want ? a - b + 1 : b - a),
  "<=": (a, b, want) => (want ? a - b : b - a + 1),
  ">": (a, b, want) => (want ? b - a + 1 : a - b),
  ">=": (a, b, want) => (want ? b - a : a - b + 1),
};
const CELLS_PER_STAND = 24;
const NODES = 1500;
/** How many of the answers to one question a walk tries before it takes the last. */
const PEEKS = 12;
/** How many steps of an earlier way can be left out in a row, and how many unknown questions answered. */
const BESIDE = 8;
/** How often an earlier way is played that meets a question or a draw it does not know, each time with another answer. */
const FOLLOWS = 6;
/** How often the way's last answer is given again where play comes back to its question. */
const AGAIN = 30;
/** Longer texts are neither followed nor typed, and no more than so many texts worked out from answers are kept. */
const LONG_TEXT = 200;
const MOST_PIECES = 1_000;
const START: Input = { do: "start", key: "start" };
const TYPED: Readonly<Record<string, readonly string[]>> = {
  text: ["test", "x", "7919", ""],
  number: ["-1", "0", "1", "0.5", "7", "1000000", "999999999999999"],
  date: ["2026-10-02", "2000-02-29", "2031-12-31"],
  time: ["00:00", "09:30", "23:59"],
  datetime: ["2026-10-02T12:00", "2000-02-29T00:00", "2031-12-31T23:59"],
};

/** Whether `value` is of a kind that a player types. */
const isTyped = (value: unknown): value is string | number =>
  typeof value === "string" || typeof value === "number";

/** A text as a comparison without case or spaces around it would see it. */
const keyOf = (value: string | number): string => String(value).toLowerCase().trim();

/** Whether a text, by its `keyOf`, meets much in a script that has nothing to do with it: a number, a letter or two. */
const isVague = (key: string): boolean => /^(?:[-\d.:]*|.{0,2})$/u.test(key);

/** A number, a duration or a moment as a number that distances can be taken of; else `null`. */
export function amount(value: unknown): number | null {
  if (typeof value === "number") return value;
  if (typeof value !== "object" || value === null) return null;
  const parts = new Map<string, unknown>(Object.entries(value));
  const part = (name: string, otherwise = 0): number => {
    const found = parts.get(name);
    return typeof found === "number" ? found : otherwise;
  };
  if (parts.has("epochMilliseconds")) return part("epochMilliseconds");
  switch (kindOf(value)) {
    case "duration":
      return part("milliseconds");
    case "date":
    case "datetime":
      return Date.UTC(
        part("year"),
        part("month", 1) - 1,
        part("day", 1),
        part("hour"),
        part("minute"),
      );
    case "time":
      return (part("hour") * 60 + part("minute")) * 60_000;
    default:
      return null;
  }
}

export class Search implements Watch {
  readonly script: Script;
  readonly options: Options;
  /** What ran, by the meter's numbers: instructions, then each condition's two ways. */
  readonly seen: Uint8Array;
  readonly targets = new Map<number, Target>();
  readonly findings = new Map<string, Finding>();
  readonly done: Uint8Array;
  readonly results: Uint8Array;
  steps = 0;
  sessions = 1;
  ends = 0;
  longest: { ms: number; path: Step | null } = { ms: 0, path: null };
  /** How many sessions longer than `LONG_MS` the search itself played, and whether an earlier find of one showed again. */
  long = 0;
  longAgain = false;
  /** The earlier finds that did not show when their ways were played again. */
  readonly past: Past[] = [];
  /** What playing the earlier finds again took, and how much code that alone reached. */
  replayed = { finds: 0, shown: 0, steps: 0, seconds: 0, covered: 0 };
  lastNews = 0;
  stoppedBy = "";
  /** How many instructions had run by which step and second. */
  readonly curve: { step: number; seconds: number; covered: number }[] = [];

  readonly #archive: Node[] = [];
  readonly #cells = new Map<string, number>();
  readonly #stands = new Map<string, number>();
  readonly #tries = new Map<string, number>();
  readonly #refused = new Set<string>();
  /** What to answer at an ask's place, learnt from comparisons. */
  readonly #answers = new Map<number, Set<string>>();
  readonly #fields = new Map<string, Set<number>>();
  readonly #moments = new Set<number>();
  readonly #gaps = new Set<number>();
  readonly #draws = new Map<string, Map<string, number>>();
  readonly #ways: Uint8Array;
  /** The answers given on the way to where play stands, each by its `keyOf`. */
  #given = new Map<string, Typed>();
  /** The texts worked out from them, likewise; a vague one only in the step that worked it out. */
  readonly #pieces = new Map<string, Typed>();
  /** The lengths measured in this step, each with the text that has it. */
  readonly #lengths = new Map<number, { readonly text: string; readonly from: Typed }>();
  #clock = new Map<number, string>();
  #chosen: (RandomOutcome | null)[] = [];
  #replaying: Draws | null = null;
  /** While an earlier way is followed: decides its draws. */
  #recall: ((draw: RandomDrawView) => RandomOutcome | null) | null = null;
  /** While a way is written down: every outcome with the line that drew it. */
  #written: (Drawn | null)[] = [];
  /** The key of the finding met last. */
  #met = "";
  #closer: Target[] = [];
  readonly #map = new PlayMap();
  readonly #gates = new Map<number, Gate | null>();
  /** The answers that the question itself names, by the place of its ask. */
  readonly #words = new Map<number, readonly string[]>();
  #open: Gate[] = [];
  /** The news `#open` was last worked out at. */
  #openAt = -1;
  /** The start of a player who never played. */
  #root: Node | null = null;
  /** The text the player typed in this step. */
  #typed: string | null = null;
  /** Whether the script found something it asks for in `#typed`. */
  #held = false;
  /** What to type in place of `#typed`, by what it was compared with or searched for last. */
  #hint: string | null = null;
  /** How many steps repeated a route toward a comparison. */
  #driven = 0;
  #random: number;
  #started = 0;

  constructor(script: Script, options: Options) {
    this.script = script;
    this.options = options;
    const count = script.plan.instructions.length;
    this.seen = new Uint8Array(count * 3);
    this.#ways = new Uint8Array(count);
    this.done = new Uint8Array(script.placeInstruction.length);
    this.results = new Uint8Array(script.placeInstruction.length);
    this.#random = options.seed >>> 0 || 1;
  }

  /** The computer time this play took, so that a busy machine does not shorten it. */
  get seconds(): number {
    const { user, system } = process.cpuUsage();
    return (user + system) / 1e6 - this.#started;
  }

  #draw(): number {
    let x = this.#random;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.#random = x >>> 0;
    return this.#random / 2 ** 32;
  }
  #pick<T>(from: readonly T[]): T {
    return from[Math.floor(this.#draw() * from.length)]!;
  }

  // ---- What the script shows while it runs.

  compare(place: number, operator: string, left: unknown, right: unknown, result: boolean): void {
    if (this.#typed !== null) {
      const wanted = [this.#wanted(left, right), this.#wanted(right, left)].find(
        (each) => each?.from.text === this.#typed,
      );
      if (wanted) {
        [this.#hint = null] = wanted.answers;
        if (result) this.#held = true;
        // Both results are known here, though not yet together with the condition's other tests.
        if (this.done[place] === 1 && this.#waysAt(place) === 1)
          for (const answer of wanted.answers) this.#addAnswer(wanted.from.place, answer);
      }
    }
    if (this.done[place] === 1) return;
    const before = this.results[place]!;
    const now = before | (result ? 1 : 2);
    if (now === 3) {
      this.done[place] = 1;
      this.results[place] = 3;
      this.targets.delete(place);
      return;
    }
    this.results[place] = now;
    let target = this.targets.get(place);
    if (target === undefined) {
      target = {
        place,
        want: !result,
        operator,
        best: Infinity,
        first: Infinity,
        left,
        right,
        node: null,
        routes: [],
        tries: 0,
      };
      this.targets.set(place, target);
    }
    this.#learn(left, right);
    this.#learn(right, left);
    const a = amount(left);
    const b = amount(right);
    if (a === null || b === null) return;
    const distance = FLIP[operator]!(a, b, target.want);
    if (distance < target.best) {
      if (target.best === Infinity) target.first = distance;
      target.best = distance;
      target.left = left;
      target.right = right;
      if (!this.#closer.includes(target)) this.#closer.push(target);
    }
  }

  text(
    place: number,
    name: string,
    receiver: string,
    args: readonly unknown[],
    result: unknown,
  ): void {
    const from = this.#sourceOf(receiver);
    if (from === undefined) {
      const [part] = args;
      if (typeof part !== "string" || foundPart(name, result) !== false) return;
      const asked = this.#sourceOf(part);
      if (asked !== undefined) this.#teach(asked, partsOf(receiver, part));
      return;
    }
    if (name === "length") {
      if (typeof result === "number") this.#lengths.set(result, { text: receiver, from });
      return;
    }
    for (const [text, each] of workedOut(name, receiver, args, result, from))
      if (this.#pieces.size < MOST_PIECES) this.#pieces.set(keyOf(text), each);
    const found = foundPart(name, result);
    if (found === null) return;
    const now = from.text === this.#typed;
    if (found) this.#held ||= now;
    else if (this.#waysAt(place) < 2) {
      const texts = fitting(name, receiver, args[0], false);
      if (now && this.#held) texts.push(...fitting(name, receiver, args[0], true));
      this.#teach(from, texts);
    }
  }

  /** Makes answers of `texts`, each of which the script would have found where it looked for `from`. */
  #teach(from: Typed, texts: readonly string[]): void {
    for (const answer of texts.flatMap((text) => from.answers([text]))) {
      this.#addAnswer(from.place, answer);
      if (from.text === this.#typed) this.#hint = answer;
    }
  }

  clock(field: string, value: number): void {
    if (isClockField(field)) this.#clock.set(value, field);
  }

  /** Where `value` comes from, if from an answer: the latest one, since many questions first get the same text. */
  #sourceOf(value: string | number): Typed | undefined {
    if (typeof value === "string" && value.length >= LONG_TEXT) return undefined;
    const key = keyOf(value);
    return this.#pieces.get(key) ?? this.#given.get(key);
  }

  /** How many ways the condition at `place` has gone; 0 where its instruction is none. */
  #waysAt(place: number): number {
    const at = this.script.placeInstruction[place]!;
    const { length } = this.script.plan.instructions;
    return this.seen[length + 2 * at]! + this.seen[length + 2 * at + 1]!;
  }

  /**
   * The answers with which `value`, where an answer gave it, would be `other`, and for a number also one less and one
   * more; else `null`.
   */
  #wanted(value: unknown, other: unknown): { from: Typed; answers: string[] } | null {
    if (!isTyped(value) || !isTyped(other)) return null;
    const near = typeof other === "number" ? [other, other - 1, other + 1] : [other];
    const from = this.#sourceOf(value);
    if (from !== undefined)
      return { from, answers: near.flatMap((each) => from.answers([String(each)])) };
    const measured = typeof value === "number" ? this.#lengths.get(value) : undefined;
    if (measured === undefined) return null;
    const lengths = near.filter((each) => Number.isInteger(each) && Number(each) >= 0);
    return {
      from: measured.from,
      answers: lengths
        .filter((each) => Number(each) < LONG_TEXT)
        .flatMap((each) => measured.from.answers([ofLength(measured.text, Number(each))])),
    };
  }

  /** `value` met `other` in a comparison: where the player gave `value`, or the clock did, `other` is worth trying. */
  #learn(value: unknown, other: unknown): void {
    if (typeof value === "string" || typeof value === "number") {
      const wanted = this.#wanted(value, other);
      if (wanted !== null)
        for (const answer of wanted.answers) this.#addAnswer(wanted.from.place, answer);
      const field = typeof value === "number" ? this.#clock.get(value) : undefined;
      if (field !== undefined && typeof other === "number" && Number.isInteger(other)) {
        let values = this.#fields.get(field);
        if (values === undefined) this.#fields.set(field, (values = new Set()));
        if (values.size < 40) for (const each of [other, other - 1, other + 1]) values.add(each);
      }
      return;
    }
    const at = amount(value);
    const to = amount(other);
    if (at === null || to === null) return;
    const kind = kindOf(value);
    if (kind === "duration") {
      if (to > at && this.#gaps.size < 200) this.#gaps.add(to - at + 1000).add(to + 1000);
    } else if (kind !== "time" && this.#moments.size < 200) this.#moments.add(to);
  }

  #addAnswer(place: number, answer: string): void {
    let known = this.#answers.get(place);
    if (known === undefined) this.#answers.set(place, (known = new Set()));
    if (known.size < 60 && answer.length < LONG_TEXT) known.add(answer);
  }

  // ---- Random draws.

  #decide(draw: RandomDrawView): RandomOutcome | null {
    if (this.#recall !== null) {
      const recalled = this.#recall(draw);
      this.#chosen.push(recalled);
      return recalled;
    }
    if (this.#replaying !== null) {
      const next = this.#replaying[this.#chosen.length] ?? null;
      this.#chosen.push(next);
      const outcome = next ?? (draw.natural.kind === "failure" ? null : draw.natural);
      const line = this.script.wording.at(draw.site);
      this.#written.push(outcome === null ? null : { ...outcome, line });
      return next;
    }
    const outcome = this.#outcome(draw);
    this.#chosen.push(outcome);
    return outcome;
  }

  /** Half the time what the session draws, else the outcome of this place that play had least. */
  #outcome(draw: RandomDrawView): RandomOutcome | null {
    const { support } = draw;
    if (this.#draw() < 0.5) return null;
    let options: RandomOutcome[];
    if (support.kind === "chance") {
      if (support.percent <= 0 || support.percent >= 100) return null;
      options = [true, false].map((value) => ({ kind: "boolean", value }));
    } else if (support.kind === "integer") {
      const { min, max } = support;
      options =
        max - min < 24
          ? Array.from({ length: max - min + 1 }, (_, at) => ({ kind: "number", value: min + at }))
          : [min, max, min + Math.floor(this.#draw() * (max - min + 1))].map((value) => ({
              kind: "number",
              value,
            }));
    } else if (support.kind === "candidates" || support.kind === "weighted") {
      const all = support.candidates.length;
      options = Array.from({ length: Math.min(all, 40) }, (_, at) =>
        all <= 40 ? at : Math.floor(this.#draw() * all),
      )
        .filter((index) => support.kind === "candidates" || support.weights[index]! > 0)
        .map((index) => ({ kind: "index", index }));
    } else if (support.kind === "unit")
      options = [0, 0.5, 1 - 2 ** -53, this.#draw()].map((value) => ({ kind: "number", value }));
    else return null;
    let had = this.#draws.get(draw.site);
    if (had === undefined) this.#draws.set(draw.site, (had = new Map()));
    let least = Infinity;
    let best: RandomOutcome[] = [];
    for (const option of options) {
      const count = had.get(JSON.stringify(option)) ?? 0;
      if (count < least) {
        least = count;
        best = [option];
      } else if (count === least) best.push(option);
    }
    if (best.length === 0) return null;
    const chosen = this.#pick(best);
    const key = JSON.stringify(chosen);
    had.set(key, (had.get(key) ?? 0) + 1);
    return chosen;
  }

  // ---- What the player can do.

  /** The place an ask or a wait stands at, which its options are counted under. */
  #placeOf(world: World): number {
    return world.view.place ?? -1;
  }

  options_(world: World): Input[] {
    const { stop } = world;
    if (stop.kind === "ended" || stop.kind === "failed" || stop.kind === "stuck")
      return this.#again(world);
    if (stop.kind !== "ask" && stop.kind !== "pause") return [];
    const options: Input[] = [];
    for (const button of world.buttons)
      if (!button.busy)
        options.push({
          do: "press",
          key: `press ${JSON.stringify(button.text)}`,
          text: button.text,
        });
    const { action } = stop;
    if (stop.kind === "pause") {
      if (action !== null) options.push({ do: "wait", key: "let time pass" });
      return options;
    }
    const answer = (key: string, payload: Payload): void => {
      options.push({ do: "answer", key, payload });
    };
    if (action?.kind === "capture") {
      answer("take the photo", { kind: "captured", media: { kind: "image", reference: photo() } });
      answer("have no camera", { kind: "unavailable", reason: "denied" });
      return options;
    }
    if (action?.kind !== "interaction") return options;
    if (
      action.timeoutMs !== null ||
      world.view.backgroundActions.some(({ kind }) => kind === "timer")
    )
      options.push({ do: "wait", key: "let time pass" });
    const place = this.#placeOf(world);
    const learnt = [...(this.#answers.get(place) ?? []), ...this.#wordsAt(place)];
    const { ui } = action;
    switch (ui.kind) {
      case "choice":
        ui.options.forEach((option, optionIndex) =>
          answer(`choose ${JSON.stringify(option.text)}`, { kind: "selectedOption", optionIndex }),
        );
        break;
      case "text":
      case "number":
      case "temporal": {
        const kind = ui.kind === "temporal" ? ui.temporalKind : ui.kind;
        for (const text of new Set([
          ...TYPED[kind]!,
          ...learnt,
          ...(ui.prefill === undefined ? [] : [ui.prefill]),
        ]))
          answer(`type ${JSON.stringify(text)}`, { kind: "submittedText", submittedText: text });
        break;
      }
      case "password":
        for (const text of ["test", ...learnt])
          answer(`type the password ${JSON.stringify(text)}`, {
            kind: "submittedPassword",
            hash: hashOf(text),
          });
        break;
      case "image":
        answer("give a picture", { kind: "image", reference: photo() });
        if (ui.allowSkip) answer("skip the picture", { kind: "skip" });
        break;
      case "form":
        for (let count = 0; count < 4; count += 1) options.push(this.#form(ui, learnt));
        if (ui.cancel !== null) answer("cancel the form", { kind: "cancel" });
        break;
      case "export":
        answer("close the text", { kind: "close" });
        break;
      case "import":
        for (const text of ["test", ...learnt])
          answer(`import ${JSON.stringify(text)}`, { kind: "import", text });
        answer("import nothing", { kind: "cancel" });
        break;
      default: {
        const name = `press ${JSON.stringify(ui.kind === "button" ? ui.buttonLabel : ui.buttonText)}`;
        answer(name, { kind: "activate" });
        // The script keeps how long the press took.
        if (action.expectedResult === "duration") this.#gaps.add(5_000).add(90_000);
      }
    }
    return options;
  }

  /** The answers that the text of the question names. */
  #wordsAt(place: number): readonly string[] {
    let words = this.#words.get(place);
    if (words === undefined) {
      const instruction = Math.floor(Math.max(0, place) / 2);
      words = this.options.off.has("words") ? [] : this.script.knowledge.words(instruction);
      this.#words.set(place, words);
    }
    return words;
  }

  #form(ui: FormUi, learnt: readonly string[]): Input {
    const edits: Payload[] = [];
    const words: string[] = [];
    for (const field of ui.fields) {
      if (this.#draw() < 0.3) continue;
      const fieldId = field.id;
      if (field.kind === "boolean" || field.kind === "cycle") {
        const optionIndex = Math.floor(this.#draw() * (field.options?.length ?? 2));
        edits.push({ kind: "select", fieldId, optionIndex });
        words.push(`${fieldId}: option ${optionIndex + 1}`);
        continue;
      }
      const kind = field.kind === "integer" ? "number" : field.kind;
      const bounds = [field.min, field.max]
        .filter((bound) => typeof bound === "number")
        .map(String);
      const text = this.#pick([...(TYPED[kind] ?? TYPED.text!), ...learnt, ...bounds, ...bounds]);
      edits.push(
        { kind: "edit", fieldId },
        { kind: "draft", fieldId, text },
        { kind: "commit", fieldId },
      );
      words.push(`${fieldId}: ${text}`);
    }
    return { do: "form", key: `fill the form (${words.join(", ") || "as it is"})`, edits };
  }

  /** Playing again: soon, after some usual gaps, after the gaps and at the dates the script asks about. */
  #again(world: World): Input[] {
    const options: Input[] = [];
    const again = (key: string, when: When): void => {
      options.push({ do: "again", key: `play again ${key}`, when });
    };
    again("a minute later", { afterMs: 0 });
    for (const hours of [1, 8, 24, 24 * 7, 24 * 30])
      again(`${hours} hours later`, { afterMs: hours * 3_600_000 });
    for (const gap of [...this.#gaps].slice(0, 20))
      again(`${Math.round(gap / 1000)} seconds later`, { afterMs: gap });
    for (const moment of [...this.#moments].slice(-20))
      if (moment > world.nowMs) again(`at ${new Date(moment).toISOString()}`, { atMs: moment });
    if (this.#fields.size > 0)
      for (let count = 0; count < 6; count += 1) {
        const fields: Record<string, number> = {};
        for (const [name, values] of this.#fields)
          if (this.#draw() < 0.75) fields[name] = this.#pick([...values]);
        if (Object.keys(fields).length > 0)
          again(
            `when ${Object.entries(fields)
              .map(([name, value]) => `${name} is ${value}`)
              .join(" and ")}`,
            { fields },
          );
      }
    return options;
  }

  /** The option tried least at this place, mostly; now and then any, taking a while, or leaving to come back later. */
  #choose(world: World): Input | null {
    const place = this.#placeOf(world);
    if (world.stop.kind === "ask" || world.stop.kind === "pause") {
      const chosen = this.#draw();
      if (chosen < 0.01) {
        const back = this.#pick(this.#again(world));
        return { ...back, key: `leave, and ${back.key}` };
      }
      if (chosen < 0.08 && this.#gaps.size > 0 && world.stop.kind === "ask") {
        const ms = this.#pick([...this.#gaps]);
        return { do: "think", key: `think for ${Math.round(ms / 1000)} s`, ms };
      }
    }
    const options = this.options_(world).filter(({ key }) => !this.#refused.has(`${place} ${key}`));
    if (options.length === 0) return null;
    if (options.length === 1 || this.#draw() < 0.35) return this.#pick(options);
    let least = Infinity;
    let best: Input[] = [];
    for (const option of options) {
      const tries = this.#tries.get(`${place} ${option.key}`) ?? 0;
      if (tries < least) {
        least = tries;
        best = [option];
      } else if (tries === least) best.push(option);
    }
    return this.#pick(best);
  }

  // ---- One step, and what it showed.

  /** Does `input` in `world`; gives what no play had shown before, or `null` where the input does not fit. */
  #step(
    world: World,
    input: Input,
    path: Step | null,
    draws: Draws | null,
  ): { step: Step; news: number } | null {
    const { meter } = this.script;
    const place = world.view === null ? -1 : this.#placeOf(world);
    const { sceneMs } = world;
    meter.clear();
    this.#chosen = [];
    this.#replaying = draws;
    this.#clock.clear();
    this.#closer = [];
    this.#hint = null;
    this.#typed = null;
    this.#held = false;
    this.#lengths.clear();
    for (const key of this.#pieces.keys()) if (isVague(key)) this.#pieces.delete(key);
    this.#give(input, place);
    if (input.do === "answer" && typeof input.payload.submittedText === "string")
      this.#typed = input.payload.submittedText;
    const key = `${place} ${input.key}`;
    if (input.do === "again" && sceneMs > this.longest.ms) this.longest = { ms: sceneMs, path };
    if (input.do === "again" && sceneMs > LONG_MS && this.#recall === null) this.long += 1;
    const fits = world.do(input);
    this.steps += 1;
    if (input.do === "again") this.sessions += 1;
    if (!fits) {
      // A refused return is about the clock where this world stands, not about the place.
      if (world.stop.kind !== "broken" && input.do !== "again") this.#refused.add(key);
      return null;
    }
    this.#tries.set(key, (this.#tries.get(key) ?? 0) + 1);
    let news = 0;
    const count = this.script.plan.instructions.length;
    for (const id of meter.trail) {
      if (this.seen[id] === 0) {
        this.seen[id] = 1;
        news += 1;
      }
      if (id >= count) this.#ways[(id - count) >> 1] = 1 + ((id - count) & 1);
    }
    if (world.stop.kind !== "broken")
      this.#map.note(
        place,
        input.key,
        this.#placeOf(world),
        [...meter.trail].filter((id) => id < count),
      );
    const depth = (path?.depth ?? 0) + 1;
    const step: Step = { from: path, input, draws: this.#chosen, depth, at: place };
    if (news > 0) {
      this.lastNews = this.steps;
      this.#mark();
    }
    this.#judge(world, step);
    return { step, news };
  }

  /** Remembers the texts of `input` as answers to the question at `place`; a vague one of an `earlier` step teaches nothing. */
  #give(input: Input, place: number, earlier = false): void {
    const give = (text: unknown): void => {
      if (typeof text !== "string") return;
      const key = keyOf(text);
      this.#given.set(key, typed(earlier && isVague(key) ? -1 : place, text));
      this.#pieces.delete(key);
    };
    if (input.do === "answer") give(input.payload.submittedText);
    else if (input.do === "form") for (const { text } of input.edits) give(text);
  }

  #mark(): void {
    let covered = 0;
    for (let id = 0; id < this.script.plan.instructions.length; id += 1) covered += this.seen[id]!;
    this.curve.push({ step: this.steps, seconds: +this.seconds.toFixed(2), covered });
  }

  #judge(world: World, step: Step | null): void {
    const { stop } = world;
    if (stop.kind === "ended") this.ends += 1;
    if (stop.kind === "ask" || stop.kind === "pause" || stop.kind === "ended") return;
    let found: Omit<Finding, "path" | "seen" | "earlier">;
    if (stop.kind === "failed") {
      const { code, message } = stop.failure;
      const instruction = Math.floor(Math.max(0, world.view.place ?? 0) / 2);
      found = { kind: "crash", key: crashKey(world), code, message, instruction };
    } else if (stop.kind === "frozen")
      found = {
        kind: "frozen",
        // A long count and a loop without end can stand at one place, so each input that leads there is kept apart.
        key: `frozen after ${step?.input.key ?? "the start"}`,
        code: "FROZEN",
        message: "The script ran on without ever waiting for the player or the clock.",
        instruction: stop.instruction,
      };
    else if (stop.kind === "stuck")
      found = {
        kind: "stuck",
        key: `stuck@${world.view.place}`,
        code: "STUCK",
        message: "Nothing can happen any more: no question, no button, no timer.",
        instruction: Math.floor(Math.max(0, world.view.place ?? 0) / 2),
      };
    else
      found = {
        kind: "broken",
        key: `broken ${stop.error.slice(0, 120)}`,
        code: "RUNTIME",
        message: stop.error,
        instruction: null,
      };
    const known = this.findings.get(found.key);
    this.#met = found.key;
    // What an earlier way leads to is none of the search's own finds.
    const own = this.#recall === null ? 1 : 0;
    if (known === undefined) {
      this.findings.set(found.key, { ...found, path: step, seen: own, earlier: false });
      return;
    }
    known.seen += own;
    if ((step?.depth ?? 0) < (known.path?.depth ?? 0)) known.path = step;
  }

  // ---- The archive.

  #cellOf(world: World): { stand: string; cell: string } {
    const stand = `${world.stop.kind} ${world.view.place} ${world.sessions > 1 ? "later" : "first"}`;
    let hash = 0;
    for (let at = 0; at < this.#ways.length; at += 1)
      if (this.#ways[at] !== 0) hash = (Math.imul(hash, 31) + at * 3 + this.#ways[at]!) | 0;
    return { stand, cell: `${stand} ${hash}` };
  }

  /** Keeps a copy of `world` where the step to it showed something new or stands somewhere new. */
  #keep(world: World, path: Step | null, news: number): Node | null {
    if (world.stop.kind === "broken" || world.stop.kind === "frozen") return null;
    const { stand, cell } = this.#cellOf(world);
    const closer = this.#closer;
    const known = this.#cells.get(cell) ?? 0;
    const stands = this.#stands.get(stand) ?? 0;
    this.#cells.set(cell, known + 1);
    if (news === 0 && closer.length === 0 && (known > 0 || stands >= CELLS_PER_STAND)) return null;
    this.#stands.set(stand, stands + 1);
    const node: Node = { world: world.fork(), path, cell, picks: 0, news };
    this.#archive.push(node);
    for (const target of closer) {
      if (target.node !== null) this.#route(target, target.node, node);
      target.node = node;
    }
    if (this.#archive.length > NODES) this.#prune();
    return node;
  }

  #prune(): void {
    const held = new Set([...this.targets.values()].map(({ node }) => node));
    const kept = this.#archive
      .map((node, at) => ({
        node,
        worth: held.has(node) ? Infinity : (1 + node.news) / (1 + node.picks) + at / 1e6,
      }))
      .sort((a, b) => b.worth - a.worth)
      .slice(0, Math.floor(NODES * 0.7));
    this.#archive.length = 0;
    for (const { node } of kept) this.#archive.push(node);
  }

  /** The inputs between two nodes that each came closer to `target`: a stretch worth repeating. */
  #route(target: Target, from: Node, to: Node): void {
    const steps: Input[] = [];
    for (let at = to.path; at !== null && at !== from.path; at = at.from) {
      steps.push(at.input);
      if (steps.length > 2_000) return;
      if (at.from === null && from.path !== null) return;
    }
    if (steps.length === 0) return;
    steps.reverse();
    if (target.routes.length < 6) target.routes.push({ steps, rate: 1 / steps.length });
    else target.routes[Math.floor(this.#draw() * 6)] = { steps, rate: 1 / steps.length };
  }

  #select(): Node {
    const total = this.#archive.length;
    // A tournament: of a few nodes at random, the one picked least for what it showed; late nodes are drawn more often.
    let best: Node | null = null;
    let bestScore = -Infinity;
    for (let count = 0; count < 6; count += 1) {
      const draw = this.#draw();
      const node = this.#archive[Math.floor((count % 2 === 0 ? draw : Math.sqrt(draw)) * total)]!;
      const score = Math.log2(2 + node.news) / (1 + node.picks);
      if (score > bestScore) {
        best = node;
        bestScore = score;
      }
    }
    return best!;
  }

  // ---- Playing.

  #enter(node: Node): World {
    node.picks += 1;
    this.#given = new Map();
    this.#pieces.clear();
    this.#ways.fill(0);
    const steps: Step[] = [];
    for (let at = node.path; at !== null && steps.length < 200; at = at.from) steps.push(at);
    for (const { input, at } of steps.reverse()) this.#give(input, at, true);
    return node.world.fork();
  }

  #roll(node: Node, length: number): void {
    const world = this.#enter(node);
    let path = node.path;
    let without = 0;
    for (let count = 0; count < length; count += 1) {
      const input = this.#choose(world);
      if (input === null) return;
      const done = this.#step(world, input, path, null);
      if (done === null) {
        if (world.stop.kind === "broken") return;
        continue;
      }
      path = done.step;
      const kept = this.#keep(world, path, done.news);
      without = done.news > 0 ? 0 : without + 1;
      if (done.news > 0) length = Math.max(length, count + 40);
      void kept;
      if (world.stop.kind === "broken" || world.stop.kind === "frozen") return;
      if (count % 16 === 0 && this.seconds > this.options.seconds) return;
    }
  }

  /** Whether code that has not run lies behind the comparison of `target`, as far as its instruction shows. */
  #matters({ place }: Target): boolean {
    const { flow, knowledge, placeInstruction, plan } = this.script;
    const at = placeInstruction[place]!;
    const { kind } = plan.instructions[at]!;
    if (kind !== "jumpIfFalse" && kind !== "loopStart") return true;
    const ways = plan.instructions.length + 2 * at;
    return flow
      .successors(at)
      .some(
        ({ target }, way) =>
          target !== null && this.seen[ways + way] === 0 && knowledge.reachable[target] === 1,
      );
  }

  /** The missed comparisons that may keep code closed. */
  get missed(): Target[] {
    return [...this.targets.values()].filter((target) => this.#matters(target));
  }

  /** The conditions that still have a way to take, each with what the plan says they wait for. */
  #openGates(): readonly Gate[] {
    if (this.#openAt === this.lastNews) return this.#open;
    this.#openAt = this.lastNews;
    const { flow, knowledge, plan } = this.script;
    const count = plan.instructions.length;
    this.#open = [];
    for (let at = 0; at < count; at += 1) {
      const held = this.seen[count + 2 * at];
      if (held === this.seen[count + 2 * at + 1]) continue;
      let gate = this.#gates.get(at);
      if (gate === undefined) {
        const [holds, fails] = flow.successors(at);
        const behind = (held === 1 ? fails : holds)?.target ?? null;
        const { sets, moves } = knowledge.openers(at, held === 0);
        gate =
          behind === null || knowledge.reachable[behind] === 0
            ? null
            : {
                at,
                behind,
                suppliers: [...(sets.size > 0 ? sets : moves)],
                counts: sets.size === 0 && [...moves].some((id) => knowledge.isCounter(id)),
                tries: 0,
              };
        this.#gates.set(at, gate);
      }
      if (gate !== null) this.#open.push(gate);
    }
    return this.#open;
  }

  /** Of a few open conditions, the one with the most code behind it for how often it was tried. */
  #aimAtGate(): Gate | null {
    const open = this.#openGates();
    let best: Gate | null = null;
    let bestScore = -1;
    for (let count = 0; count < 5 && open.length > 0; count += 1) {
      const gate = this.#pick(open);
      const behind = this.script.knowledge.behind(gate.behind, this.seen);
      const score = Math.log2(2 + behind) / (1 + gate.tries);
      if (score > bestScore) {
        best = gate;
        bestScore = score;
      }
    }
    return best;
  }

  /**
   * Plays from `node` by the map: to code that gives `end` the value it waits for, to `end`, and back until it `opened`.
   * Now and then it strays, since what stands in the way is often the state and not the place. Where an input that led
   * to the code before does not, it goes back and tries the others, first what the script compared the answer with.
   */
  #walk(
    node: Node,
    end: number,
    supplied: readonly number[],
    opened: () => boolean,
    nearness: () => number,
    counts = false,
  ): void {
    // A declaration only starts a value over, which no walk needs.
    const suppliers = supplied.filter(
      (id) => this.seen[id] === 1 && !this.script.plan.instructions[id]!.kind.startsWith("declare"),
    );
    let goal = suppliers.length === 0 ? end : this.#pick(suppliers);
    const peeks = !this.options.off.has("peek");
    // How often to come by a supplier before `end`. A long count needs many, with hardly a step beside the way.
    const patient = counts && this.#draw() < 0.3;
    const visits = peeks ? this.#pick(patient ? [10, 30, 100] : [1, 1, 3, 10, 30]) : 1;
    let visited = 0;
    let world = this.#enter(node);
    let path = node.path;
    const used = new Map<string, number>();
    const length = this.#pick([20, 60, 200, 600]);
    const stray = this.#pick(patient ? [0, 0, 0.02] : [0, 0.05, 0.2, 0.5]);
    let left = length;
    let over = false;
    let before: { world: World; path: Step | null; tried: Set<string> } | null = null;
    let hint: string | null = null;
    while (left > 0 && this.seconds < this.options.seconds) {
      left -= 1;
      const place = this.#placeOf(world);
      let input: Input | null = null;
      let near = Infinity;
      if (!over && this.#draw() >= stray) {
        let least = Infinity;
        const options = this.options_(world)
          .filter(({ key }) => !this.#refused.has(`${place} ${key}`))
          .map((option) => ({ option, known: this.#map.distance(place, option.key, goal) }));
        const nearest = Math.min(...options.map(({ known }) => known));
        for (const { option, known } of options) {
          if (before?.tried.has(option.key) === true) continue;
          // What was never tried here may lead there as well as the others do.
          const distance = peeks && known === Infinity ? nearest + 0.5 : known;
          const told =
            hint !== null && option.do === "answer" && option.payload.submittedText === hint;
          const far = told
            ? -1
            : distance +
              Math.log2(1 + (used.get(`${place} ${option.key}`) ?? 0)) +
              this.#draw() / 2;
          if (far < least) {
            least = far;
            input = option;
            near = nearest;
          }
        }
      }
      hint = null;
      if (near !== 1 || !peeks) before = null;
      else before ??= { world: world.fork(), path, tried: new Set() };
      input ??= this.#choose(world);
      if (input === null) return;
      const way = `${place} ${input.key}`;
      used.set(way, (used.get(way) ?? 0) + 1);
      const best = nearness();
      const done = this.#step(world, input, path, null);
      if (done === null) {
        if (world.stop.kind === "broken") return;
        continue;
      }
      path = done.step;
      const there = this.script.meter.trail.includes(goal);
      this.#keep(world, path, done.news);
      if (world.stop.kind === "broken" || world.stop.kind === "frozen") return;
      if (done.news > 0) left = Math.max(left, 40);
      if (over) continue;
      if (before !== null && !there && !opened() && before.tried.size < PEEKS) {
        before.tried.add(input.key);
        world = before.world.fork();
        ({ path } = before);
        hint = this.#hint;
        if (hint !== null) this.#addAnswer(place, hint);
        continue;
      }
      before = null;
      if (opened()) {
        over = true;
        left = 40;
      } else if (there) {
        if (goal !== end) visited += 1;
        if (suppliers.length === 0 || (goal !== end && visited % visits === 0)) goal = end;
        else goal = this.#pick(suppliers);
        used.clear();
        if (nearness() < best) left = length;
      }
    }
  }

  /** Repeats the routes that brought `target` closer, as long as they do. */
  #drive(target: Target): void {
    target.tries += 1;
    const node = target.node!;
    // A goal a million points away takes all the time there is, so other play keeps most of it.
    const mayGoOn = (): boolean => this.#driven < this.steps / 3 + 3_000;
    for (const route of [...target.routes].sort((a, b) => b.rate - a.rate)) {
      if (this.done[target.place] === 1 || !mayGoOn()) return;
      let world = this.#enter(target.node ?? node);
      let path = (target.node ?? node).path;
      const from = target.best;
      let best = from;
      let spent = 0;
      let idle = 0;
      while (
        this.done[target.place] === 0 &&
        idle < 2 &&
        mayGoOn() &&
        this.seconds < this.options.seconds
      ) {
        for (const input of route.steps) {
          const done = this.#step(world, input, path, null);
          spent += 1;
          this.#driven += 1;
          if (done === null) {
            if (world.stop.kind === "broken") return;
            continue;
          }
          path = done.step;
          this.#closer = this.#closer.filter((each) => each !== target);
          if (done.news > 0) this.#keep(world, path, done.news);
          if (world.stop.kind === "broken" || world.stop.kind === "frozen") return;
        }
        if (target.best < best) {
          best = target.best;
          idle = 0;
          // Its own progress counts as progress: a goal a million points away is no loop while play gets nearer.
          this.lastNews = this.steps;
          target.node = { world: world.fork(), path, cell: "", picks: 0, news: 0 };
        } else idle += 1;
      }
      route.rate = (from - best) / Math.max(1, spent);
    }
    target.routes = target.routes.filter(({ rate }) => rate > 0);
  }

  run(): void {
    this.#started += this.seconds;
    this.script.watch.current = this;
    chance.decide = (draw) => this.#decide(draw);
    const { meter } = this.script;
    meter.clear();
    // As in `replay`, the session draws by itself before the player's first step.
    this.#replaying = [];
    const root = new World(this.script);
    for (const id of meter.trail) this.seen[id] = 1;
    this.#mark();
    this.#judge(root, null);
    this.#replayEarlier();
    if (root.stop.kind === "broken" || root.stop.kind === "frozen") {
      this.stoppedBy = "the first run";
      return;
    }
    this.#root = this.#keep(root, null, 1);
    for (let round = 0; ; round += 1) {
      if (this.seconds > this.options.seconds) {
        this.stoppedBy = "time";
        break;
      }
      if (this.steps - this.replayed.steps >= this.options.steps) {
        this.stoppedBy = "steps";
        break;
      }
      if (this.steps - this.lastNews > Math.max(this.options.patience, this.lastNews)) {
        this.stoppedBy = "nothing new";
        break;
      }
      if (round % 4 === 1 && !this.options.off.has("drive")) {
        const open = [...this.targets.values()].filter(
          ({ node, routes }) => node !== null && routes.length > 0,
        );
        if (open.length > 0) {
          this.#drive(open.reduce((a, b) => (b.tries < a.tries ? b : a)));
          continue;
        }
      }
      // Where hardly any new code comes, more of play goes to looking for crashes and sessions without end.
      const stale = this.steps - this.lastNews > Math.max(2_000, this.lastNews / 4);
      if (round % 4 === 3 && !(stale && this.#draw() < 0.5) && !this.options.off.has("gate")) {
        const gate = this.#aimAtGate();
        if (gate !== null) {
          gate.tries += 1;
          // What a stored answer decides may need a player who has not given it yet.
          const node = this.#root !== null && this.#draw() < 0.4 ? this.#root : this.#select();
          const opened = (): boolean => this.seen[gate.behind] === 1;
          this.#walk(node, gate.at, gate.suppliers, opened, () => 0, gate.counts);
          continue;
        }
      }
      if (round % 4 >= 2 && !this.options.off.has("aim")) {
        // On the way to a comparison that keeps no code closed there can still be a crash or a session without end.
        const any = this.#draw() < (stale ? 0.75 : 0.25);
        const open = [...this.targets.values()].filter(
          (target) => target.node !== null && (any || this.#matters(target)),
        );
        if (open.length > 0) {
          const target = this.#pick(open);
          target.tries += 1;
          this.#walk(
            target.node!,
            this.script.placeInstruction[target.place]!,
            [],
            () => this.done[target.place] === 1,
            () => target.best,
          );
          continue;
        }
      }
      const fresh = !this.options.off.has("fresh") && this.#root !== null && this.#draw() < 0.15;
      this.#roll(fresh ? this.#root! : this.#select(), this.#pick([8, 24, 80, 240]));
    }
    this.script.watch.current = null;
  }

  // ---- Playing earlier finds again.

  /** The text of the line where `world` stands. */
  #lineAt(world: World): string {
    const instruction = Math.floor(Math.max(0, world.view.place ?? 0) / 2);
    return this.script.wording.at(lineOf(this.script, instruction));
  }

  /** Plays the ways of what earlier reports found, each fault until one of its ways shows it. */
  #replayEarlier(): void {
    const { earlier = [], off } = this.options;
    if (off.has("earlier") || earlier.length === 0) return;
    let count = 0;
    for (const ways of earlier) {
      let shown = false;
      const past: Past[] = [];
      for (const found of ways) {
        const place = new Place(this.script, found);
        let { met, unsure, gone } = this.#follow(found, place, 0);
        for (let again = 1; again < FOLLOWS && !met && unsure !== ""; again += 1)
          ({ met, unsure, gone } = this.#follow(found, place, again));
        shown = met;
        if (shown) break;
        const state = unsure === "" ? "gone" : "unsure";
        past.push({ ...found, state, why: unsure || gone, added: [...found.added] });
      }
      if (shown) count += 1;
      else this.past.push(...past);
    }
    this.#recall = null;
    const covered = this.curve.at(-1)!.covered;
    const { steps, seconds } = this;
    this.replayed = { finds: earlier.length, shown: count, steps, seconds, covered };
    // What earlier plays found costs the search none of its own time.
    this.#started += this.seconds;
  }

  /** Whether `world` stands at the fault that `found` names. */
  #shows(world: World, { kind, code, line }: Found): boolean {
    const { stop } = world;
    if (kind === "long") return stop.kind !== "broken" && world.sceneMs > LONG_MS;
    if (kind === "frozen" || kind === "slow") return stop.kind === "frozen";
    if (kind === "broken") return stop.kind === "broken";
    if (
      kind === "crash"
        ? stop.kind !== "failed" || stop.failure.code !== code
        : stop.kind !== "stuck"
    )
      return false;
    // Where the line itself has changed, the same fault at the end of the same way is the one meant.
    return (
      line === undefined ||
      line === null ||
      line === this.#lineAt(world) ||
      !this.script.wording.has(line)
    );
  }

  /**
   * Plays the way of an earlier find as the player did, with the same answers and the same luck. Answers to a question
   * that is no longer there are left out. A question or a draw the way does not know gets an answer of its own, another
   * each `round`, and then the way says nothing about the find unless the find shows. Every other round takes a draw the
   * step does not know from the steps after it, as where the question between them is gone.
   */
  #follow(found: Found, place: Place, round: number): Followed {
    const { meter, wording } = this.script;
    const start = found.steps[0]?.input.do === "start" ? found.steps[0] : null;
    const way = start === null ? found.steps : found.steps.slice(1);
    let unsure = way.some(({ line }) => line === undefined)
      ? "the report does not say which questions its way answers"
      : "";
    let ending = way.length === 0;
    // Once the way was played to its end and past the place of the find, so that what comes is new play: how that shows.
    let beyond = "";
    const last = way.at(-1);
    /** Whether play is back at the question that the way answered last. */
    const back = (line: string): boolean =>
      last?.input.do !== "again" && last?.line === line && wording.linesOf(line).length === 1;
    const past = (question: number | null): boolean =>
      (beyond ||= ending ? place.passed(meter.trail, question) : "") !== "";
    const without = (
      gone = beyond || "the whole way was played, with nothing guessed",
    ): Followed => ({ met: false, unsure, gone });
    const later = (next: number) =>
      round % 2 === 1 ? way.slice(next, next + BESIDE).flatMap(({ draws }) => draws) : [];
    let recall = new Recall(start?.draws ?? [], later(0));
    this.#recall = (draw) => {
      const line = wording.at(draw.site);
      const outcome = recall.take(draw, line);
      if (outcome !== undefined) return outcome;
      if (!past(null)) unsure ||= `a draw it does not know, at ${line}`;
      return round === 0 ? null : this.#outcome(draw);
    };
    this.#given = new Map();
    this.#pieces.clear();
    this.#ways.fill(0);
    this.#chosen = [];
    meter.clear();
    const world = new World(this.script);
    for (const id of meter.trail) this.seen[id] = 1;
    let path: Step = { from: null, input: START, draws: this.#chosen, depth: 0, at: -1 };
    this.#judge(world, path);
    let before: string | null = null;
    for (let at = 0, asked = 0, repeated = 0; ;) {
      if (this.#shows(world, found)) {
        if (found.kind === "long") {
          this.longAgain = true;
          if (world.sceneMs > this.longest.ms) this.longest = { ms: world.sceneMs, path };
        } else this.findings.get(this.#met)!.earlier = true;
        return { met: true, unsure, gone: "" };
      }
      if (world.stop.kind === "broken" || world.stop.kind === "frozen") {
        unsure ||= `it now ends in ${world.stop.kind}`;
        return without();
      }
      const asks = world.stop.kind === "ask" || world.stop.kind === "pause";
      const over = at >= way.length;
      // Past the end of the way, a few more answers may still lead to the find: a question can have come before it.
      if (over && (!asks || asked >= BESIDE)) return without();
      const line = this.#lineAt(world);
      let done: { step: Step; news: number } | null = null;
      if (over && back(line)) {
        // More rounds can lie between the way's last answer and the find, so that answer is given again, until a round
        // changes nothing: then no later one can differ.
        // A session of days can still come of rounds that only take time.
        const time = found.kind === "long" ? `${world.sceneMs} ` : "";
        const known = world.known === null ? null : time + world.known;
        if (known !== null && known === before && !this.#readsClock(meter.trail))
          return without("the last answer was given again and changed nothing any more");
        if (repeated === AGAIN) {
          unsure ||= `more than ${AGAIN} rounds may lie before it, at ${line}`;
          return without();
        }
        before = known;
        const fitted = this.#fitted(way, way.length - 1, way.length - 1, world, line, false);
        repeated += 1;
        recall = new Recall(last!.draws);
        if (fitted !== null) done = this.#step(world, fitted, path, null);
      }
      for (let next = at; next < Math.min(way.length, at + BESIDE) && done === null; next += 1) {
        const fitted = this.#fitted(way, at, next, world, line, round % 2 === 1);
        if (fitted === null) continue;
        ending = next === way.length - 1;
        recall = new Recall(
          way.slice(at, next + 1).flatMap(({ draws }) => draws),
          later(next + 1),
        );
        done = this.#step(world, fitted, path, null);
        if (done === null) continue;
        const left = way.slice(at, next).find((step) => wording.has(step.line ?? ""));
        if (left !== undefined) unsure ||= `it no longer comes by ${left.line}`;
        if (way[next]!.line !== line && fitted.do !== "again")
          unsure ||= `a question it does not know, at ${line}`;
        if (fitted.key !== way[next]!.input.key)
          unsure ||= `the way's answer (${way[next]!.input.key}) is not there, at ${line}`;
        at = next + 1;
        asked = 0;
      }
      if (done === null) {
        // Where the session ends and the questions left are no longer there, the whole way was played.
        if (
          !asks &&
          way.slice(at).every((step) => step.line !== undefined && !wording.has(step.line))
        )
          return without();
        const other = asks && asked < BESIDE ? this.#choose(world) : null;
        if (!over || !past(Math.floor(world.place / 2)))
          unsure ||= asks ? `a question it does not know, at ${line}` : `it now ends at ${line}`;
        if (other === null) return without();
        asked += 1;
        // The draws left of the step before may come after this question now.
        done = this.#step(world, other, path, null);
        if (done === null) continue;
      }
      ({ step: path } = done);
      this.#keep(world, path, done.news);
    }
  }

  /** Whether code in `trail` asks what time it is. */
  #readsClock(trail: readonly number[]): boolean {
    const { instructions } = this.script.plan;
    return trail.some((id) => {
      const text = id < instructions.length ? JSON.stringify(instructions[id]) : "";
      return CLOCK_FUNCTIONS.some((name) => text.includes(`"${name}"`));
    });
  }

  /**
   * The input of the step `next` of an earlier way as it can be done in `world`, or `null` where it does not belong. The
   * steps from `at` on are still to do. With `edited`, a question no step of the way knows is taken for that of the step
   * `at`, whose text was changed, not for a new one.
   */
  #fitted(
    way: readonly Witness[],
    at: number,
    next: number,
    world: World,
    here: string,
    edited: boolean,
  ): Input | null {
    const { input, line } = way[next]!;
    const { stop } = world;
    const { wording } = this.script;
    const asks = stop.kind === "ask" || stop.kind === "pause";
    if (input.do === "again") {
      // A player can leave at any question, so this only waits while one before it can still come.
      const before = way.slice(at, next).some((step) => wording.has(step.line ?? ""));
      return asks && before ? null : input;
    }
    if (!asks) return null;
    if (line !== here && line !== undefined) {
      // A line that is in the script no more may be this one, changed, unless a later step knows this one.
      if (wording.has(line) && !(edited && next === at)) return null;
      const ahead = edited ? way : way.slice(next, next + BESIDE);
      if (ahead.some((step) => step.line === here)) return null;
    }
    if (input.do !== "answer") return input;
    const { payload } = input;
    if (payload.kind === "selectedOption") {
      // The option with that text, wherever it stands now, else the one in its place.
      const options = this.options_(world).filter((each) => each.do === "answer");
      return (
        options.find(({ key }) => key === input.key) ?? options[Number(payload.optionIndex)] ?? null
      );
    }
    // A session takes each picture once, and this process may have handed out the same name.
    if (payload.kind === "image")
      return { ...input, payload: { kind: "image", reference: photo() } };
    if (payload.kind === "captured")
      return { ...input, payload: { ...payload, media: { kind: "image", reference: photo() } } };
    return input;
  }

  // ---- Playing a path again.

  /**
   * Plays `steps` from the start; gives the world it ends in, or `null` where a step no longer fits. `written` gets the
   * steps as a report keeps them: with the session's own outcomes of chance too, and the line of each step and draw.
   */
  replay(steps: readonly Witness[], written: Witness[] = []): World | null {
    chance.decide = (draw) => this.#decide(draw);
    this.#given = new Map();
    const start = steps[0]?.input.do === "start" ? steps[0] : null;
    this.#replaying = (start?.draws ?? []).map(plain);
    this.#chosen = [];
    this.#written = [];
    const world = new World(this.script);
    if (this.#written.length > 0) written.push({ input: START, draws: this.#written });
    for (const { input, draws } of start === null ? steps : steps.slice(1)) {
      if (world.stop.kind === "broken" || world.stop.kind === "frozen") return null;
      this.#replaying = draws.map(plain);
      this.#chosen = [];
      this.#written = [];
      const line = this.#lineAt(world);
      if (!world.do(input)) return null;
      written.push({ input, draws: this.#written, line });
    }
    return world;
  }
}

export function stepsOf(path: Step | null): Step[] {
  const steps: Step[] = [];
  for (let at = path; at !== null; at = at.from) steps.push(at);
  return steps.reverse();
}

/**
 * Which crash a failed world met: its code, its place and what its message says apart from the values in it, since one
 * line can fail in two ways, as a timer both below zero and too long.
 */
export function crashKey(world: World): string {
  if (world.stop.kind !== "failed") return "";
  const { code, message } = world.stop.failure;
  return `${code}@${Math.floor(Math.max(0, world.view.place ?? 0) / 2)} ${said(message)}`;
}
