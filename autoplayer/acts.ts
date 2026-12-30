// What a player did and what a draw gave, kept so exactly that it can be found again in another version of the script,
// compared with what is done there, and told in words. Only the world makes them, as it plays (`world.ts`).
import { createHash } from "node:crypto";
import type { FormField, FormUi, InteractionUiPayload } from "../src/plan/model.js";
import type { RuntimeFormStateSnapshot } from "../src/runtime/actions/model.js";
import type { RandomDrawView } from "../src/runtime/random/random-control.js";
import {
  canonicalOutcome,
  checkedOutcome,
  type RandomOutcome,
} from "../src/runtime/random/random-kinds.js";
import type { Fell, Input, Payload, Stop } from "./world.js";

export const printOf = (text: string): string =>
  createHash("sha256").update(text).digest("hex").slice(0, 12);

/** Where in a script something is asked or drawn, by what its line says. */
export interface Site {
  readonly line: string;
  /** Where in that line: one line can ask or draw twice. */
  readonly column: number;
  /** Which of the lines with that text it is, where there are more: "2 of 3". */
  readonly twin?: string;
  /** The calls that led there, the outermost first; none for a file's own code, `null` where they are not known. */
  readonly by?: readonly Call[] | null;
}

/** A call that led somewhere. One can go on over more lines than its site tells of, as with an argument on each. */
export interface Call extends Site {
  /** Of all that it says. Only what a watch found has it: an older autoplayer compares the other ways without. */
  readonly print?: string;
}

/** The line that made a button, a timer or a sound; where others read the same, also a print of the blocks it runs. */
export interface Made extends Site {
  readonly blocks?: string;
}

/** What comes due by itself while a player waits: `what`, `ms` later, and what made it, or `null` where that is open. */
export interface Due {
  readonly what: string;
  readonly ms: number;
  readonly by: Made | null;
}

/** One of several things on offer: an option, a button, a card. It is the `nth` of the `of` that say the same. */
export interface Chosen {
  /** Where it stood among all, which says nothing in another script. */
  readonly at: number;
  readonly text: string;
  /** What it stands for, as JSON, where the offer shows that. */
  readonly value?: string;
  readonly nth: number;
  readonly of: number;
}

/** A field of a form. One of `askBooleans`, which only numbers its fields, has no `id` and is known by its text. */
interface Field extends Chosen {
  readonly id?: string;
  readonly kind: FormField["kind"];
}

/** One edit of a form that the session took. */
export type Edit =
  | { readonly edit: "select"; readonly field: Field; readonly option: Chosen }
  | { readonly edit: "draft"; readonly field: Field; readonly text: string }
  | { readonly edit: "open" | "commit"; readonly field: Field };

export type Act =
  | { readonly act: "start" }
  | { readonly act: "choose"; readonly option: Chosen }
  | { readonly act: "type"; readonly kind: string; readonly text: string }
  /** `null`: only its hash is known. */
  | { readonly act: "password"; readonly text: string | null }
  | { readonly act: "import"; readonly text: string }
  | { readonly act: "picture" | "skip" | "photo" | "import nothing" | "close" }
  | { readonly act: "no photo"; readonly why: string }
  /** `button`: what the button of the form says that does it. */
  | { readonly act: "submit" | "cancel"; readonly button: string }
  | { readonly act: "press"; readonly on: "button" | "popup"; readonly button: Chosen }
  | { readonly act: "press"; readonly on: "permanent"; readonly button: Chosen; readonly by: Made }
  /** `on`: the end of what the script waits for, or whatever happens first. */
  | {
      readonly act: "wait";
      readonly on: "end" | "event";
      readonly ms: number;
      readonly due: readonly Due[];
    }
  | { readonly act: "think"; readonly ms: number; readonly due: readonly Due[] }
  /** `leaves`: the session had not ended. */
  | { readonly act: "again"; readonly leaves: boolean; readonly afterMs: number }
  | { readonly act: "again"; readonly leaves: boolean; readonly atMs: number }
  /** The runtime threw before it was clear what was done. */
  | { readonly act: "threw" };

/** All that one step did. */
export interface Done {
  readonly act: Act;
  /** The edits of the open form since the step before, also those of a form that was then refused. */
  readonly edits?: readonly Edit[];
  /** What the form held where this step sends it, or lets its time run out, untouched fields included. */
  readonly answers?: readonly { readonly field: Field; readonly value: Chosen | string }[];
}

/** What a draw gave: an outcome, or nothing where it could not be made. */
export type Outcome = RandomOutcome | { readonly kind: "failure" };

/** What a draw gave, and where. */
export type Drawn = Outcome &
  Partial<Site> & {
    readonly draw?: string;
    /** The function that drew. */
    readonly call?: string;
    /** What an index or an order stands for. */
    readonly got?: readonly Chosen[];
  };

// ---- One of many.

const jsonOf = (value: unknown): string => {
  const text = JSON.stringify(value);
  return text.length <= 200 ? text : createHash("sha256").update(text).digest("hex");
};

interface Offered {
  readonly text: string;
  readonly value?: unknown;
}

/** Where each text stands among `items`. */
function placesOf(items: readonly Offered[]): ReadonlyMap<string, readonly number[]> {
  const places = new Map<string, number[]>();
  items.forEach(({ text }, at) => {
    const known = places.get(text);
    if (known === undefined) places.set(text, [at]);
    else known.push(at);
  });
  return places;
}

/** The one at `at` as one of all `items`. */
export function chosenOf(items: readonly Offered[], at: number): Chosen {
  const { text, value } = items[at]!;
  let [nth, of] = [0, 0];
  for (let index = 0; index < items.length; index += 1) {
    if (items[index]!.text !== text) continue;
    of += 1;
    if (index <= at) nth += 1;
  }
  return { at, text, ...(value === undefined ? {} : { value: jsonOf(value) }), nth, of };
}

/** Where the one that `was` chosen stands among `items`: by its text, else by its place; -1 for neither. */
function placeOf(items: readonly Offered[], was: Chosen): number {
  const alike = items.flatMap(({ text }, at) => (text === was.text ? [at] : []));
  return alike[was.nth - 1] ?? alike[0] ?? (was.at < items.length ? was.at : -1);
}

const ORDINALS = ["1st", "2nd", "3rd"];
/** `text` in quotes, and which one of those that say the same. */
const quoted = ({ text, nth, of }: Chosen): string =>
  `${JSON.stringify(text)}${of === 1 ? "" : ` (the ${ORDINALS[nth - 1] ?? `${nth}th`} of ${of})`}`;

// ---- Forms.

const TOGGLE: readonly Offered[] = [
  { text: "off", value: false },
  { text: "on", value: true },
];
/** What a field can be set to; none for one that is typed. */
export const statesOf = (field: FormField): readonly Offered[] | null =>
  field.kind === "boolean" || field.kind === "cycle" ? (field.options ?? TOGGLE) : null;

const fieldOf = ({ shape, fields }: FormUi, at: number): Field => {
  const { id, kind } = fields[at]!;
  return { ...chosenOf(fields, at), ...(shape === "booleanList" ? {} : { id }), kind };
};

/** The edit that `update` makes in `ui`; the session has taken it. */
export function editOf(ui: FormUi, { kind, fieldId, optionIndex, text }: Payload): Edit {
  const at = ui.fields.findIndex(({ id }) => id === fieldId);
  const field = fieldOf(ui, at);
  if (kind === "select")
    return {
      edit: "select",
      field,
      option: chosenOf(statesOf(ui.fields[at]!)!, Number(optionIndex)),
    };
  if (kind === "draft") return { edit: "draft", field, text: String(text) };
  if (kind !== "edit" && kind !== "commit") throw new Error(`An unknown edit: ${kind}.`);
  return { edit: kind === "edit" ? "open" : "commit", field };
}

/** What makes `edit` in `ui`, or `null` where that has no such field or state. */
function updateOf(ui: FormUi, edit: Edit): Payload | null {
  const { field } = edit;
  const at =
    field.id === undefined
      ? placeOf(ui.fields, field)
      : ui.fields.findIndex(({ id }) => id === field.id);
  const now = ui.fields[at];
  if (now === undefined) return null;
  const fieldId = now.id;
  switch (edit.edit) {
    case "select": {
      const optionIndex = placeOf(statesOf(now) ?? [], edit.option);
      return optionIndex < 0 ? null : { kind: "select", fieldId, optionIndex };
    }
    case "draft":
      return { kind: "draft", fieldId, text: edit.text };
    case "open":
      return { kind: "edit", fieldId };
    case "commit":
      return { kind: "commit", fieldId };
  }
}

/** What the open form `ui` holds. */
export const answersIn = (
  ui: FormUi,
  { values }: RuntimeFormStateSnapshot,
): NonNullable<Done["answers"]> =>
  ui.fields.map((each, at) => {
    const value = values[at];
    const states = statesOf(each);
    const state =
      typeof value === "boolean" ? states?.findIndex((one) => one.value === value) : value;
    return {
      field: fieldOf(ui, at),
      value: states === null ? jsonOf(value) : chosenOf(states, Number(state)),
    };
  });

// ---- Acts.

/** Whether `act` says all that tells it from another one: not a password of which only the hash is known, say. */
export function isWhole(act: Act): boolean {
  const isKnown = (by: Made | null | undefined): boolean => by != null && by.by !== null;
  switch (act.act) {
    case "threw":
      return false;
    case "password":
      return act.text !== null;
    case "press":
      return act.on !== "permanent" || isKnown(act.by);
    case "wait":
    case "think":
      return act.due.every(({ by }) => isKnown(by));
    default:
      return true;
  }
}

/** What a player does who gives `payload` to `ui`. `typed`: the text of a password. */
export function actOf(ui: InteractionUiPayload | FormUi, payload: Payload, typed?: string): Act {
  const only = (text: string): Chosen => chosenOf([{ text }], 0);
  switch (ui.kind) {
    case "choice": {
      // A session also takes an option's own text for it.
      const at = ui.options.findIndex(({ text }) => text === payload.submittedText);
      return { act: "choose", option: chosenOf(ui.options, Number(payload.optionIndex ?? at)) };
    }
    case "text":
      return { act: "type", kind: "text", text: String(payload.submittedText) };
    case "number":
      return {
        act: "type",
        kind: ui.integer === true ? "integer" : "number",
        text: String(payload.submittedText),
      };
    case "temporal":
      return { act: "type", kind: ui.temporalKind, text: String(payload.submittedText) };
    case "password":
      return { act: "password", text: typed ?? null };
    case "image":
      return { act: payload.kind === "skip" ? "skip" : "picture" };
    case "import":
      return payload.kind === "import"
        ? { act: "import", text: String(payload.text) }
        : { act: "import nothing" };
    case "export":
      return { act: "close" };
    case "form":
      return { act: "cancel", button: ui.cancel?.text ?? "" };
    case "button":
      return { act: "press", on: "button", button: only(ui.buttonLabel) };
    case "popup":
      return { act: "press", on: "popup", button: only(ui.buttonText) };
  }
}

/**
 * `done` as text without what only says where a thing stood: two steps with the same one are the same answer. A field
 * with an `id` keeps it under another label.
 */
export function exact({ act, edits = [], answers = [] }: Done): string {
  const bare = (
    key: string,
    value: Partial<Field> | string,
  ): Partial<Field> | string | undefined => {
    if (key === "at") return undefined;
    if (key !== "field" || typeof value === "string" || value.id === undefined) return value;
    return { id: value.id, kind: value.kind! };
  };
  const held = answers.map((each) => JSON.stringify(each, bare)).sort();
  return JSON.stringify([act, edits, held], bare);
}

/**
 * `input`, which did `done` in another play, as it can be done where play stands now: with the option, the button or the
 * field of that name, wherever it is. Whether that is the same answer, only what the world then writes down can say.
 */
export function fitted(
  input: Input,
  done: Partial<Done>,
  stop: Stop,
  photo: () => string,
): Input | null {
  const action = stop.kind === "ask" ? stop.action : null;
  const ui = action?.kind === "interaction" ? action.ui : null;
  const updates = (edits: readonly Edit[]): Payload[] =>
    ui?.kind === "form" ? edits.flatMap((edit) => updateOf(ui, edit) ?? []) : [];
  const { act, edits = [] } = done;
  const own = input.do === "form" ? input.edits.length : 0;
  const before = updates(edits.slice(0, edits.length - own));
  const now = { ...input, ...(before.length === 0 ? {} : { before }) };
  if (now.do === "form")
    return act === undefined ? now : { ...now, edits: updates(edits.slice(edits.length - own)) };
  if (now.do !== "answer") return now;
  const { payload } = now;
  if (payload.kind === "selectedOption") {
    if (ui?.kind !== "choice") return null;
    // A report of before `act` names the option only in `key`.
    const named = ui.options.findIndex(
      ({ text }) => `choose ${JSON.stringify(text)}` === input.key,
    );
    const at = Number(payload.optionIndex);
    const optionIndex =
      act?.act === "choose"
        ? placeOf(ui.options, act.option)
        : named >= 0 || at >= ui.options.length
          ? named
          : at;
    return optionIndex < 0 ? null : { ...now, payload: { ...payload, optionIndex } };
  }
  // A session takes each picture once, and this process may have handed out the same name.
  if (payload.kind === "image") return { ...now, payload: { ...payload, reference: photo() } };
  if (payload.kind === "captured")
    return { ...now, payload: { ...payload, media: { kind: "image", reference: photo() } } };
  return now;
}

const UNITS = { day: 86_400_000, hour: 3_600_000, minute: 60_000, second: 1_000 };

/** A time to the millisecond, as "8 hours 1 minute". */
function spelled(ms: number): string {
  let left = ms;
  const parts = Object.entries(UNITS).flatMap(([unit, size]) => {
    const count = unit === "second" ? left / size : Math.floor(left / size);
    left -= count * size;
    return count === 0 ? [] : [`${count} ${unit}${count === 1 ? "" : "s"}`];
  });
  return parts.join(" ") || "0 seconds";
}

/** What `edits` leave in each field, in words. */
function filled(edits: readonly Edit[]): string {
  const fields = new Map<string, string>();
  for (const each of edits) {
    const name = quoted(each.field);
    if (each.edit === "select") {
      const { option } = each;
      const isPlain =
        each.field.kind === "boolean" && option.of === 1 && /^(?:on|off)$/u.test(option.text);
      fields.set(name, isPlain ? option.text : quoted(option));
    } else if (each.edit === "draft") fields.set(name, `${JSON.stringify(each.text)}, not entered`);
    else if (each.edit === "commit")
      fields.set(name, (fields.get(name) ?? "entered as it was").replace(/, not entered$/u, ""));
  }
  return [...fields].map(([name, value]) => `${name}: ${value}`).join(", ");
}

function actWords(act: Act): string {
  switch (act.act) {
    case "start":
      return "start";
    case "choose":
      return `choose ${quoted(act.option)}`;
    case "type":
      return `type ${JSON.stringify(act.text)}`;
    case "password":
      return `type the password ${act.text === null ? "" : JSON.stringify(act.text)}`.trim();
    case "import":
      return `import ${JSON.stringify(act.text)}`;
    case "picture":
      return "give a picture";
    case "skip":
      return "skip the picture";
    case "photo":
      return "take the photo";
    case "no photo":
      return "have no camera";
    case "import nothing":
      return "import nothing";
    case "close":
      return "close the text";
    case "cancel":
      return "cancel the form";
    case "submit":
      return "send the form";
    case "press": {
      const on = {
        button: "press",
        popup: "close the popup with",
        permanent: "press the permanent button",
      };
      return `${on[act.on]} ${quoted(act.button)}`;
    }
    case "wait":
      return "let time pass";
    case "think":
      return `think for ${spelled(act.ms)}`;
    case "again": {
      const when =
        "afterMs" in act
          ? `${spelled(act.afterMs)} later`
          : `at ${new Date(act.atMs).toISOString()}`;
      return `${act.leaves ? "leave, and " : ""}play again ${when}`;
    }
    case "threw":
      return "what the engine threw an error at";
  }
}

/** What the player did, for a reader. */
export function wordsOf({ act, edits = [] }: Done): string {
  const all = filled(edits);
  if (act.act === "submit") return `fill the form (${all || "as it is"})`;
  return all === "" ? actWords(act) : `fill in ${all}, and ${actWords(act)}`;
}

// ---- Luck.

const cardsOf = (items: readonly unknown[]): Offered[] =>
  items.map((item) => ({ text: jsonOf(item) }));

/** The draw `fell`, made at `site`, as a report keeps it. */
export function drawnOf(
  { site: _site, chain: _chain, at: _at, draw, call, items, ...outcome }: Fell,
  site: Site,
): Drawn {
  const kept = { ...outcome, ...site, draw, call };
  if (items === undefined || (outcome.kind !== "index" && outcome.kind !== "order")) return kept;
  const cards = cardsOf(items);
  const places = placesOf(cards);
  const card = (at: number): Chosen => {
    const { text } = cards[at]!;
    const alike = places.get(text)!;
    return { at, text, nth: alike.indexOf(at) + 1, of: alike.length };
  };
  return {
    ...kept,
    got: outcome.kind === "index" ? [card(outcome.index)] : outcome.order.map(card),
  };
}

/** An outcome without what a report says of it. */
export const plain = (drawn: Outcome | null): RandomOutcome | null =>
  drawn === null || drawn.kind === "failure" ? null : canonicalOutcome(drawn);

/**
 * The outcome that gives `draw` what `drawn` gave: the same number, or the same cards, wherever they lie now; `null`
 * where it cannot, or where a report of before `got` does not say what that was.
 */
function sameLuck(drawn: Drawn, { support }: RandomDrawView): RandomOutcome | null {
  if (drawn.draw !== support.kind || drawn.kind === "failure") return null;
  let outcome: RandomOutcome = drawn;
  if (drawn.kind === "index" || drawn.kind === "order") {
    const { got } = drawn;
    const items =
      "items" in support ? support.items : "candidates" in support ? support.candidates : [];
    if (got === undefined || (drawn.kind === "order" && got.length !== items.length)) return null;
    const places = placesOf(cardsOf(items));
    const order = got.map(({ text, nth, of }) => {
      const alike = places.get(text) ?? [];
      return alike.length === of ? alike[nth - 1]! : -1;
    });
    if (order.includes(-1)) return null;
    outcome =
      drawn.kind === "order" ? { kind: "order", order } : { kind: "index", index: order[0]! };
  }
  const checked = checkedOutcome(support, canonicalOutcome(outcome));
  return typeof checked === "string" ? null : checked;
}

/** The draws of an earlier way, each given back once, to the line that drew it: a guess at the same luck. */
export class Recall {
  readonly #left: { readonly step: number; readonly drawn: Drawn | null }[];

  constructor(steps: readonly { readonly draws: readonly (Drawn | null)[] }[]) {
    this.#left = steps.flatMap(({ draws }, step) => draws.map((drawn) => ({ step, drawn })));
  }

  /**
   * What `draw`, in `line`, gave in the steps `from` to `to` of that way: `null` where it could not be made, `undefined`
   * where those steps do not know it.
   */
  take(
    draw: RandomDrawView,
    line: string,
    [from, to]: readonly [from: number, to: number],
  ): RandomOutcome | null | undefined {
    const at = this.#left.findIndex(
      ({ step, drawn }) =>
        step >= from &&
        step <= to &&
        (drawn === null || drawn.line === undefined || drawn.line === line),
    );
    if (at < 0) return undefined;
    const { drawn } = this.#left.splice(at, 1)[0]!;
    if (drawn === null || drawn.kind === "failure") return null;
    const outcome = sameLuck(drawn, draw);
    if (outcome !== null) return outcome;
    const raw = checkedOutcome(draw.support, canonicalOutcome(drawn));
    return typeof raw === "string" ? undefined : raw;
  }
}
