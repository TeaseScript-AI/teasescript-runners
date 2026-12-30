// Whether a player who does what a report's ways say comes to its finds. It plays each way in a session of its own, step
// by step, from what the way tells and not from its inputs, and shares none of the code that compares two ways or judges
// a find (`acts.ts`, `gone.ts`). What the world then writes down of that play must be what the report tells.
import { createHash } from "node:crypto";
import type { Act, Chosen, Drawn, Edit, Site } from "../../../autoplayer/acts.js";
import {
  type Found,
  isFailure,
  LONG_MS,
  type Past,
  type Witness,
} from "../../../autoplayer/earlier.js";
import { lineOf, placeIn, type Script } from "../../../autoplayer/engine.js";
import type { Report } from "../../../autoplayer/report.js";
import { lookPrint, SaveWatch } from "../../../autoplayer/save-watch.js";
import { toldStep } from "../../../autoplayer/ways.js";
import {
  chance,
  hashOf,
  type Input,
  type Payload,
  watching,
  World,
} from "../../../autoplayer/world.js";
import type { FormField, FormUi } from "../../../src/plan/model.js";
import type { RandomDrawView } from "../../../src/runtime/random/random-control.js";
import { checkedOutcome, type RandomOutcome } from "../../../src/runtime/random/random-kinds.js";

const placeText = (script: Script, place: number): string =>
  lineOf(script, Math.floor(Math.max(0, place) / 2));

/** A value as a report keeps it: a long one by its hash. */
const told = (value: unknown): string => {
  const text = JSON.stringify(value);
  return text.length <= 200 ? text : createHash("sha256").update(text).digest("hex");
};

/** What an earlier way did is not there: with the reason. */
class Missing extends Error {}

const wanted = (holds: boolean, text: string): void => {
  if (!holds) throw new Missing(text);
};

interface Offered {
  readonly text: string;
  readonly value?: unknown;
}

/** Where the one that `was` chosen stands in `items` now, which must have as many of that text as then. */
function indexIn(items: readonly Offered[], was: Chosen): number {
  const alike = items.flatMap(({ text }, at) => (text === was.text ? [at] : []));
  wanted(alike.length === was.of, `${alike.length} say ${was.text}, not ${was.of}`);
  const at = alike[was.nth - 1]!;
  if (was.value !== undefined)
    wanted(told(items[at]!.value) === was.value, `${was.text} is another value`);
  return at;
}

const statesOf = (field: FormField): readonly Offered[] =>
  (field.kind === "boolean" || field.kind === "cycle" ? field.options : null) ?? [
    { text: "off", value: false },
    { text: "on", value: true },
  ];

function fieldIn({ fields, shape }: FormUi, was: Edit["field"]): FormField {
  const field =
    shape === "booleanList" ? fields[indexIn(fields, was)] : fields.find(({ id }) => id === was.id);
  wanted(field?.kind === was.kind, `no such field: ${was.text}`);
  return field!;
}

function updateFor(ui: FormUi, edit: Edit): Payload {
  const field = fieldIn(ui, edit.field);
  const fieldId = field.id;
  if (edit.edit === "select")
    return { kind: "select", fieldId, optionIndex: indexIn(statesOf(field), edit.option) };
  return edit.edit === "draft"
    ? { kind: "draft", fieldId, text: edit.text }
    : { kind: edit.edit === "open" ? "edit" : "commit", fieldId };
}

const formIn = ({ stop }: World): FormUi | null =>
  stop.kind === "ask" && stop.action.kind === "interaction" && stop.action.ui.kind === "form"
    ? stop.action.ui
    : null;

/** Whether the form takes `updates` and then holds the answers that `step` tells; tried in a copy of `world`. */
function holdForm(world: World, updates: readonly Payload[], { act, answers }: Witness): void {
  const { session, stop } = world.fork();
  const action = stop.kind === "ask" ? stop.action : null;
  for (const update of updates) {
    const { outcome } = session.updateInteraction({
      actionId: action!.actionId,
      actionKind: "interaction",
      interactionKind: "form",
      update,
    });
    wanted(/^(?:updated|unchanged)$/u.test(outcome.kind), `an edit is refused: ${update.kind}`);
  }
  const now = session.view().foregroundAction;
  const ui = formIn(world)!;
  const values = now?.kind === "interaction" ? (now.form?.values ?? []) : [];
  wanted(answers !== undefined || act?.act !== "submit", "it does not say what the form held");
  if (answers === undefined) return;
  wanted(answers.length === values.length, "the form has other fields");
  for (const { field, value } of answers) {
    const here = fieldIn(ui, field);
    const held = values[ui.fields.indexOf(here)];
    const isSame =
      typeof value === "string"
        ? told(held) === value
        : here.kind === "cycle"
          ? held === indexIn(statesOf(here), value)
          : statesOf(here)[indexIn(statesOf(here), value)]!.value === held;
    wanted(isSame, `${field.text} holds another answer`);
  }
}

/** The payload that does `act` where `world` asks, of `payload` only what is no answer: a picture's name. */
function payloadFor(world: World, act: Act, payload: Payload): Payload {
  const { stop } = world;
  const action = stop.kind === "ask" ? stop.action : null;
  if (action?.kind === "capture") {
    wanted(act.act === "photo" || act.act === "no photo", "it asks for a photo");
    const isPhoto = act.act === "photo";
    wanted(payload.kind === (isPhoto ? "captured" : "unavailable"), "its input says otherwise");
    if (act.act === "no photo") wanted(act.why === payload.reason, "it gives another reason");
    return payload;
  }
  const ui = action?.kind === "interaction" ? action.ui : null;
  const types = ui?.kind === "number" && ui.integer === true ? "integer" : ui?.kind;
  const typed = ui?.kind === "temporal" ? ui.temporalKind : types;
  const only = (kind: string, more: Omit<Payload, "kind"> = {}): Payload => {
    const takes: Readonly<Record<string, string>> = {
      choose: "choice",
      password: "password",
      picture: "image",
      skip: "image",
      import: "import",
      "import nothing": "import",
      close: "export",
      cancel: "form",
    };
    const asked = act.act === "type" ? act.kind : act.act === "press" ? act.on : takes[act.act];
    wanted(asked === (act.act === "type" ? typed : ui?.kind), `it asks for ${ui?.kind}`);
    return { kind, ...more };
  };
  switch (act.act) {
    case "choose": {
      wanted(ui?.kind === "choice", "it offers no choice");
      const options = ui?.kind === "choice" ? ui.options : [];
      return only("selectedOption", { optionIndex: indexIn(options, act.option) });
    }
    case "type":
      return only("submittedText", { submittedText: act.text });
    case "password":
      return only("submittedPassword", { hash: hashOf(act.text ?? "") });
    case "picture":
      return only("image", { reference: payload.reference! });
    case "skip":
      return only("skip");
    case "import":
      return only("import", { text: act.text });
    case "cancel":
      wanted(ui?.kind === "form" && ui.cancel?.text === act.button, "another button cancels it");
      return only("cancel");
    case "import nothing":
      return only("cancel");
    case "close":
      return only("close");
    case "press": {
      const here =
        ui?.kind === "button" ? ui.buttonLabel : ui?.kind === "popup" ? ui.buttonText : null;
      wanted(here === act.button.text, `the button says ${here}`);
      return only("activate");
    }
    default:
      throw new Missing(`${act.act} answers no question`);
  }
}

/** What does the step `then` where `world` stands, read from what it tells and not from its `input`. */
function inputFor(world: World, then: Witness): Input {
  const { act, edits = [], input } = then;
  const { key } = input;
  if (act === undefined) throw new Missing("the step does not tell what was done");
  const ui = formIn(world);
  wanted(edits.length === 0 || ui !== null, "no form is open");
  const updates = edits.map((edit) => updateFor(ui!, edit));
  if (ui !== null) holdForm(world, updates, then);
  const asks = world.stop.kind === "ask" || world.stop.kind === "pause";
  const before = updates.length === 0 ? {} : { before: updates };
  if (act.act !== "again") wanted(asks, "play asks nothing here");
  switch (act.act) {
    case "again":
      wanted(act.leaves === asks, `the session ${asks ? "goes on" : "has ended"} here`);
      return {
        do: "again",
        key,
        when: "afterMs" in act ? { afterMs: act.afterMs - 60_000 } : { atMs: act.atMs - 60_000 },
      };
    case "submit":
      wanted(ui?.submit.text === act.button, "another button sends it");
      return { do: "form", key, edits: updates };
    case "wait":
      return { do: "wait", key, ...before };
    case "think":
      return { do: "think", key, ms: act.ms, ...before };
    case "press":
      if (act.on !== "permanent") break;
      wanted(!world.buttons[indexIn(world.buttons, act.button)]!.busy, "the button is busy");
      return { do: "press", key, text: act.button.text, nth: act.button.nth, ...before };
    default:
  }
  const payload = input.do === "answer" ? input.payload : { kind: "none" };
  const typed = act.act === "password" && act.text !== null ? { typed: act.text } : {};
  return { do: "answer", key, payload: payloadFor(world, act, payload), ...typed, ...before };
}

const ORDINALS = ["1st", "2nd", "3rd"];
const quoted = ({ text, nth, of }: Chosen): string =>
  `${JSON.stringify(text)}${of === 1 ? "" : ` (the ${ORDINALS[nth - 1] ?? `${nth}th`} of ${of})`}`;

/** Exactly how a reader is told of `act`, after what was filled in; "" for a form that is sent. */
function phraseOf(act: Act): string {
  switch (act.act) {
    case "choose":
      return `choose ${quoted(act.option)}`;
    case "type":
    case "import":
      return `${act.act} ${JSON.stringify(act.text)}`;
    case "password":
      return `type the password ${JSON.stringify(act.text)}`;
    case "press": {
      const how = {
        button: "press",
        popup: "close the popup with",
        permanent: "press the permanent button",
      };
      return `${how[act.on]} ${quoted(act.button)}`;
    }
    case "think":
      return `think for ${timeOf(act.ms)}`;
    case "again": {
      const when =
        "atMs" in act ? `at ${new Date(act.atMs).toISOString()}` : `${timeOf(act.afterMs)} later`;
      return `${act.leaves ? "leave, and " : ""}play again ${when}`;
    }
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
    case "wait":
      return "let time pass";
    default:
      return "";
  }
}

/** What a reader must be told of `edits`, field by field in the order in which they were first touched. */
function filledIn(edits: readonly Edit[]): string[] {
  const touched = edits.filter(({ edit }) => edit !== "open");
  return [...new Set(touched.map(({ field }) => field.at))].map((at) => {
    const own = touched.filter(({ field }) => field.at === at);
    const last = own.at(-1)!;
    const name = quoted(last.field);
    if (last.edit === "select") {
      const { option } = last;
      const isPlain =
        last.field.kind === "boolean" && option.of === 1 && /^o(?:n|ff)$/u.test(option.text);
      return `${name}: ${isPlain ? option.text : quoted(option)}`;
    }
    const typed = own.findLast((each) => each.edit === "draft");
    if (typed === undefined) return `${name}: entered as it was`;
    return `${name}: ${JSON.stringify(typed.text)}${last.edit === "commit" ? "" : ", not entered"}`;
  });
}

/** What is wrong with how `words` tell of `step`, or `null`. */
function wrongWords({ act, edits = [] }: Witness, words = ""): string | null {
  if (act === undefined) return "what was done";
  const all = filledIn(edits).join(", ");
  let wanted = all === "" ? phraseOf(act) : `fill in ${all}, and ${phraseOf(act)}`;
  if (act.act === "submit") wanted = `fill the form (${all === "" ? "as it is" : all})`;
  return words === wanted ? null : wanted;
}

/** All that a reader must find of `ms`, as "1 hour 21 seconds". */
function timeOf(ms: number): string {
  const counts = [
    [Math.floor(ms / 86_400_000), "day"],
    [Math.floor(ms / 3_600_000) % 24, "hour"],
    [Math.floor(ms / 60_000) % 60, "minute"],
    [(ms % 60_000) / 1000, "second"],
  ] as const;
  const some = counts.filter(([count]) => count > 0);
  return some.map(([count, unit]) => `${count} ${unit}${count === 1 ? "" : "s"}`).join(" ");
}

/** The outcome that gives `draw` what `told` says; throws where it cannot. */
function outcomeFor(
  each: Drawn,
  isOwn: boolean,
  { kind: call, support, natural }: RandomDrawView,
): RandomOutcome | null {
  wanted(each.draw === support.kind && each.call === call, `it is a draw of ${call}`);
  wanted((each.kind === "failure") === (natural.kind === "failure"), "it can be made, or not");
  if (each.kind === "failure") return null;
  const items =
    "items" in support ? support.items : "candidates" in support ? support.candidates : [];
  const cards = items.map((item) => ({ text: told(item) }));
  const at = (each.got ?? []).map((card) => indexIn(cards, card));
  let outcome: RandomOutcome;
  if (each.kind === "index") outcome = { kind: "index", index: at[0]! };
  else if (each.kind === "order") outcome = { kind: "order", order: at };
  else if (each.kind === "number") outcome = { kind: "number", value: each.value };
  else outcome = { kind: "boolean", value: each.value };
  // In its own script it lies where the report says.
  const places = each.kind === "index" ? [each.index] : each.kind === "order" ? each.order : at;
  wanted(!isOwn || String(places) === String(at), "it is at another place");
  const checked = checkedOutcome(support, outcome);
  if (typeof checked === "string") throw new Missing(checked);
  return checked;
}

/** The calls that led to where `world` stands, since the last block began if one runs: one line can call twice. */
function callsIn({ script, session }: World): {
  readonly lines: readonly { readonly site: Site; readonly isFile: boolean }[];
  readonly inBlock: boolean;
} {
  const stack = session.callStack();
  const block = stack.findLastIndex(({ interruption }) => interruption !== null);
  const lines = stack.slice(block + 1).map(({ functionId, returnInstruction }) => {
    const isFile = functionId === null;
    const at = script.plan.instructions.findIndex(
      (each) => each.kind === "callFunction" && each.returnInstruction === returnInstruction,
    );
    const site = script.wording.site(placeIn(script, isFile ? returnInstruction - 1 : at));
    return { site, isFile };
  });
  return { lines, inBlock: block >= 0 };
}

const placeOf = ({ line, column, twin }: Site): string => JSON.stringify([line, column, twin]);
/** The calls told of a draw, which only the world can tell: while code runs, a session does not say what called it. */
const callsOf = (drawn: Drawn | null): string =>
  JSON.stringify([drawn?.by?.map(placeOf) ?? drawn?.by]);

/** Holds that the calls that led to where `world` stands are those that `by` tells; `isOwn`: of the same script. */
function holdCalls(world: World, by: Witness["by"], isOwn: boolean): void {
  // The calls that led to the start of a block come before those that it made.
  const { lines, inBlock } = callsIn(world);
  const isInFile = lines.some(({ isFile }) => isFile);
  if (by === null) {
    const isOpen = isInFile || world.script.calledFiles.size > 0 || lines.length > 12;
    wanted(isOwn && isOpen, "it does not say which calls led there");
    return;
  }
  const calls = (by ?? []).map(placeOf);
  const since = inBlock ? calls.slice(calls.length - lines.length) : calls;
  const own = lines.map(({ site }) => placeOf(site));
  wanted(since.join("\n") === own.join("\n"), "other calls led there");
}

/** Whether `found` tells the fault that `world` stands at to the letter: its place in its line and what it said. */
function isToTheLetter({ place, script, stop }: World, found: Found): boolean {
  if (typeof found.line !== "string" || found.kind === "save") return true;
  const at = stop.kind === "frozen" ? stop.instruction : Math.floor(Math.max(0, place) / 2);
  const { line, column, twin } = script.wording.site(placeIn(script, at));
  if (found.line !== line || found.column !== column || found.twin !== twin) return false;
  // A session of days can end in a crash, which is a find of its own.
  if (!isFailure(found.kind) || stop.kind !== "failed") return true;
  const { message, span } = stop.failure;
  const within = span.start.offset - script.plan.instructions[at]!.span.so;
  return found.message === message && found.within === within;
}

/** Whether `world` stands at what `found` tells, at a line that `isThere` knows by its place. */
function shows(world: World, found: Found, isThere: (at: string | null) => boolean): boolean {
  const { script, stop } = world;
  const { kind, code, part, caller } = found;
  switch (kind) {
    case "save":
      return world.faults.some(
        ({ what, instruction }) =>
          what === part && isThere(instruction === null ? null : lineOf(script, instruction)),
      );
    case "long":
      return world.leastScriptMs > LONG_MS;
    case "slow":
    case "frozen":
      return stop.kind === "frozen" && isThere(lineOf(script, stop.instruction));
    case "broken":
      return stop.kind === "broken";
    case "stuck":
      return stop.kind === "stuck" && isThere(placeText(script, world.place));
    default: {
      if (!isFailure(kind) || stop.kind !== "failed" || stop.failure.code !== code) return false;
      const { path, span } = stop.failure;
      const failed = script.wording.part(path, span.start.offset, span.end.offset);
      const isCalledBy =
        caller == null ||
        callsIn(world).lines.some(({ site }) => placeOf(site) === placeOf(caller));
      return isThere(placeText(script, world.place)) && failed.slice(0, 80) === part && isCalledBy;
    }
  }
}

/** What stood in the way of a play; `isKnown` where its question or draw is the way's and is another one now. */
interface Problem {
  readonly text: string;
  readonly isKnown: boolean;
}

const wrong = (text: string, isKnown = false): Problem => ({ text, isKnown });

/** The luck that a way tells, handed out draw by draw, with the first thing that is wrong about it. */
class Luck {
  problem: Problem | null = null;
  /** What was told of each draw that the step made. */
  given: readonly (Drawn | null)[] = [];
  #left: readonly (Drawn | null)[] = [];
  readonly #script: Script;
  /** Whether the way is of this script, not of an earlier version of it. */
  readonly #isOwn: boolean;
  /** Whether nothing of the way comes after the step that is played: a draw beyond it can come after the find's place. */
  isLast = false;

  constructor(script: Script, isOwn: boolean) {
    this.#script = script;
    this.#isOwn = isOwn;
  }

  /** What the script no longer has cannot be drawn. */
  of(steps: readonly Witness[]): void {
    const { wording } = this.#script;
    this.given = [];
    this.#left = steps
      .flatMap(({ draws }) => draws)
      .filter((drawn) => this.#isOwn || drawn === null || wording.has(drawn.line ?? ""));
  }

  /** Gives each draw what is told of it while `run` plays, and with `isTrial` keeps all of it for the next play. */
  during<T>(run: () => T, isTrial = false): T {
    const { decide } = chance;
    const before = this.#left;
    chance.decide = (draw) => this.#give(draw);
    try {
      return run();
    } finally {
      chance.decide = decide;
      if (isTrial) [this.#left, this.given] = [before, []];
    }
  }

  #give(draw: RandomDrawView): RandomOutcome | null {
    const { line, column, twin } = this.#script.wording.site(draw.site);
    const [each = null, ...others] = this.#left;
    this.#left = others;
    this.given = [...this.given, each];
    if (each === null)
      this.problem ??= wrong(`a draw at ${line} that the way does not tell`, !this.isLast);
    else if (each.line !== line || each.twin !== twin || each.column !== column)
      this.problem ??= wrong(`a draw at ${line} that the way tells of ${each.line}`, true);
    else
      try {
        return outcomeFor(each, this.#isOwn, draw);
      } catch (error) {
        if (!(error instanceof Missing)) throw error;
        this.problem ??= wrong(`the draw at ${line}: ${error.message}`, true);
      }
    return null;
  }

  /** The draws that play did not make. */
  owed(at: string): Problem | null {
    const { length } = this.#left;
    return length === 0 ? null : wrong(`${length} draws that the play does not make, ${at}`, true);
  }
}

/** What only the world can tell of an act: what came due while the player waited, and what made a button. */
const besideOf = (act: Act | undefined): string =>
  act === undefined
    ? ""
    : JSON.stringify("due" in act ? [act.ms, act.due] : "by" in act ? act.by : null);

/** Does `each`, told as `step`, in `world`; with `isOwn` it must do what its `input` says. Gives what is wrong. */
function doStep(
  world: World,
  each: Witness,
  step: string,
  luck: Luck,
  isOwn: boolean,
): Problem | null {
  const { script } = world;
  const site = script.wording.site(placeIn(script, Math.floor(Math.max(0, world.place) / 2)));
  // Where a session ended says nothing of the return after it.
  const isPlaced = each.act?.act !== "again" || each.act.leaves;
  if (
    isPlaced &&
    (each.line !== site.line || each.twin !== site.twin || each.column !== site.column)
  )
    return wrong(`${step}, is told of ${each.line}, and play stands at ${site.line}`, true);
  let input: Input;
  try {
    if (isPlaced) holdCalls(world, each.by, isOwn);
    input = inputFor(world, each);
  } catch (error) {
    if (!(error instanceof Missing)) throw error;
    return wrong(`${step}, is not there at ${site.line}: ${error.message}`, true);
  }
  const from = world.nowMs;
  const own = isOwn ? luck.during(() => doneBy(world, each.input), true) : null;
  if (!luck.during(() => world.do(input)))
    return wrong(`${step}, is refused at ${site.line}`, true);
  if (own !== null && own !== stand(world))
    return wrong(`${step}, tells something else than its input does`);
  const { act } = each;
  if (act?.act === "again" && world.startedAt !== ("atMs" in act ? act.atMs : from + act.afterMs))
    return wrong(`${step}, is not when play came back`, true);
  if (besideOf(world.way.act) !== besideOf(act))
    return wrong(`${step}, waits for something else, or presses another button`, true);
  return luck.problem ?? (isOwn && !isTold(world, each) ? wrong(`${step}, was not so`) : null);
}

/** Whether `each` tells of the last step of `world` just what the world writes down of it, apart from its input. */
function isTold(world: World, each: Witness): boolean {
  const bare = (step: Witness): string => JSON.stringify({ ...step, input: null });
  return bare(toldStep(world.script, world.way)) === bare(each);
}

/**
 * Plays `steps`; `see` gets the world at the start and after each step, and ends the play where it gives `true`. Without
 * `isOwn` the steps are of an earlier version of the script, and what that no longer asks is left out.
 */
function walk(
  script: Script,
  steps: readonly Witness[],
  watch: SaveWatch | null,
  see: (world: World) => boolean,
  isOwn: boolean,
): Problem | null {
  const luck = new Luck(script, isOwn);
  const isLeftOut = ({ input, line }: Witness): boolean =>
    !isOwn && (input.do === "answer" || input.do === "form") && !script.wording.has(line ?? "");
  /** The steps that are done, each with those left out behind it, whose draws come in it now. */
  const done: Witness[][] = [[]];
  for (const each of steps)
    if (isLeftOut(each) || each.input.do === "start") done.at(-1)!.push(each);
    else done.push([each]);
  const { save } = watching;
  watching.save = watch;
  try {
    let world: World | null = null;
    for (const [at, some] of done.entries()) {
      const step = `step ${at}, "${some[0]?.act?.act}"`;
      const problem = world === null ? null : luck.owed(`before ${step}`);
      if (problem !== null) return problem;
      luck.of(some);
      luck.isLast = at === done.length - 1;
      if (world === null) {
        world = luck.during(() => new World(script));
        const [start] = some;
        if (isOwn && start !== undefined && luck.problem === null && !isTold(world, start))
          return wrong("its start was not so");
      } else {
        const stopped = doStep(world, some[0]!, step, luck, isOwn);
        // The find can show where the play goes on otherwise.
        if (stopped !== null) return see(world) ? null : stopped;
      }
      const made = toldStep(script, world.way).draws.map((drawn) => callsOf(drawn));
      if (made.join("\n") !== luck.given.map((drawn) => callsOf(drawn)).join("\n"))
        luck.problem ??= wrong(`other calls led to a draw of ${step}`, true);
      if (see(world) || luck.problem !== null) return luck.problem;
    }
    const { kind } = world!.stop;
    if (!isOwn && watch === null && !/^(?:ask|pause|ended)$/u.test(kind))
      return wrong(`it now ends in ${kind}`, true);
    return luck.owed("at its end");
  } finally {
    watching.save = save;
  }
}

/** All that goes on in `world` where it stands, or how it ended where its session threw. */
const stand = ({ place, session, startedAt, stop }: World): string =>
  stop.kind === "broken" || stop.kind === "frozen"
    ? JSON.stringify([startedAt, stop.kind, place])
    : JSON.stringify([place, startedAt, session.exportSave()]);

/** Where a copy of `world` stands after `input`. */
function doneBy(world: World, input: Input): string {
  const { save } = watching;
  watching.save = null;
  try {
    const copy = world.fork();
    copy.do(input);
    return stand(copy);
  } finally {
    watching.save = save;
  }
}

const watchFor = ({ kind }: Found): SaveWatch | null =>
  kind === "save" ? new SaveWatch(true) : null;

/** What is wrong with the way of `found`, of a play of `script`, or `null`. */
function wrongIn(found: Found, script: Script): string | null {
  if (!found.replayed) return null;
  let last = false;
  const see = (world: World): boolean => {
    last = shows(world, found, (at) => at === found.at) && isToTheLetter(world, found);
    return false;
  };
  const problem = walk(script, found.steps, watchFor(found), see, true);
  const about = `${found.kind} at ${found.at}`;
  if (problem !== null || !last)
    return `${about}: ${problem?.text ?? "its way does not end there"}`;
  const steps = found.steps.filter(({ input }) => input.do !== "start");
  const unsaid = steps.flatMap((step, at) => wrongWords(step, found.way[at]) ?? []);
  return unsaid.length > 0 || steps.length !== found.way.length
    ? `${about}: its way does not say what its steps do: ${unsaid.join(", ")}`
    : null;
}

/** Why `past` cannot be called gone, or `null`. */
function wrongGone(past: Past, script: Script): string | null {
  if (past.state !== "gone") return null;
  // The lines may have moved since that way led to it. A save that loses the same thing at another one is the same find.
  const isThere = (at: string | null): boolean =>
    past.kind === "save" || (at !== null && script.wording.at(at) === past.line);
  let met = false;
  // Of a session of days, all the time that passed counts here: how much of it the player paused is not known.
  const see = (world: World): boolean =>
    (met ||= past.kind === "long" ? world.sceneMs > LONG_MS : shows(world, past, isThere));
  const watch = watchFor(past);
  const problem = walk(script, past.steps, watch, see, false);
  const about = `${past.kind} at ${past.at}: called gone`;
  if (!past.replayed) return `${about}, by a way that did not lead to it`;
  if (met) return `${about}, and it shows on its way`;
  if (past.steps.some(({ draws }) => draws.some((drawn) => drawn?.by === null)))
    return `${about}, though it does not say which calls led to a draw`;
  const { look } = past;
  if (
    watch !== null &&
    (look === undefined || look.by === null || !watch.looked.has(lookPrint(look)))
  )
    return `${about}, and the watch did not look there`;
  if (problem?.isKnown === true) return `${about}, though ${problem.text}`;
  return null;
}

/**
 * What is wrong with `report`, of a play of `script`: each way that a player cannot play as it is told, or that does not
 * end at its find, and each earlier find that is called gone though it shows on its own way, that way was not played to
 * it, or a question or a draw of that way is another one now. Whether play is past a find where a way ends at a question or
 * a draw, this does not know: tests of `verdict` hold that.
 */
export function wrongWays({ findings, earlier }: Report, script: Script): string[] {
  const wrongs = [
    ...findings.map((found) => wrongIn(found, script)),
    ...earlier.map((past) => wrongGone(past, script)),
  ];
  return wrongs.filter((each) => each !== null);
}
