// What a watch should have found, worked out beside it: the calls from what the program itself asks its library to do, the
// place of each from the source, what a save loses from two sessions of its own, and what is wrong with a value from what
// the compiler concluded. Of `autoplayer/` it takes how a world is played, and nothing that says which look it was,
// whether it was right or what that proves.
import { createHash } from "node:crypto";
import type { Site } from "../../../autoplayer/acts.js";
import { type Changed, type Found, type Look, said } from "../../../autoplayer/earlier.js";
import { lineOf, type Script } from "../../../autoplayer/engine.js";
import { told } from "../../../autoplayer/ways.js";
import { type Lost, SaveWatch } from "../../../autoplayer/save-watch.js";
import { ValueWatch } from "../../../autoplayer/value-watch.js";
import { type Played, UNWATCHED, watching } from "../../../autoplayer/world.js";
import type { ChainFrame } from "../../../src/runtime/chain/chain.js";
import {
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import { toCanonical } from "../../../src/runtime/native/values/codec.js";
import type { NativeValue } from "../../../src/runtime/native/values/native-value.js";
import { EVERY, FRACTION, kindBits } from "../../../src/type-inference/core/narrowing/kind-bits.js";
import { propertyStep } from "../../../src/type-inference/core/projection-steps.js";
import { valueKindOf } from "../../../src/values/value-kinds.js";
import type { SerializableRuntimeValue as Value } from "../../../src/values/value-shapes.js";

/** The instructions that called, outermost first; `null` where nobody knows. */
type Calls = readonly number[] | null;

/** One save or value that was looked at. */
export interface Seen {
  /** The line, as `path:line`. */
  readonly at: string;
  readonly site: string;
  /** Of a value: a print of its expression. */
  readonly of?: string;
  readonly by: readonly string[] | null;
  readonly step: number;
  readonly nth: number;
  /** What was wrong, as `Lost.what` says it, and whether the rest was right. */
  readonly wrong: readonly string[];
  readonly isWhole: boolean;
  /** What is wrong with a value past the parts that GOD looks at, which it need not see. */
  readonly past?: readonly string[];
}

/** Which fault it is that a look found `part` wrong: of a save the same wherever it shows, of a value its expression's. */
export const nameOf = ({ site, of }: Pick<Seen, "site" | "of">, part: string): string =>
  of === undefined ? part : `${part} of ${site} ${of}`;
/** The same of what a report tells. */
export const nameTold = ({ look, part = "" }: Found): string =>
  look === undefined ? part : nameAt(look, part);
const nameAt = (look: Look, part: string): string =>
  nameOf({ site: textOf(look), ...(look.of !== undefined && { of: look.of }) }, part);

const print = (text: string): string =>
  createHash("sha256").update(text).digest("hex").slice(0, 12);
const textOf = ({ line, column, twin }: Site, all = ""): string =>
  JSON.stringify([line, column, twin ?? null, all]);
/** The calls that a report tells of, as text; "" for one that does not tell all of it. */
export const callsTold = (by: Site["by"]): readonly string[] | null =>
  by === null ? null : (by ?? []).map((call) => textOf(call, call.print));

export class OwnWatch extends SaveWatch {
  /** The script, as its sessions tell this watch what they call. */
  readonly script: Script;
  readonly seen: Seen[] = [];
  /** Which step of the way is played. */
  step = 0;
  /** The calls that led to the code that ran last. */
  #calls: Calls = [];
  /** The calls that led to what started each block that ran, by the block: the latest one's. */
  #blocks: ReadonlyMap<number, Calls> = new Map();
  /** The files that a call can have led to: which line that was, no session says. */
  readonly #called: ReadonlySet<number>;
  readonly #times = new Map<string, number>();

  /** The same calls told by session, so that each is worked out once. */
  readonly #told = new WeakMap<readonly number[], readonly string[] | null>();
  /** What looks while a world plays: at saves or at values, as the watch that finds what is of `kind`. */
  readonly watches: Readonly<typeof watching>;

  constructor(script: Script, kind: Found["kind"]) {
    super([]);
    this.watches = {
      ...UNWATCHED,
      ...(kind === "save" ? { save: this } : { values: new OwnValues(script, this) }),
    };
    const { build } = script;
    const program: typeof build.program = (library, stops) =>
      build.program(this.#observed(library), stops);
    this.script = { ...script, build: { ...build, program } };
    this.#called = calledFiles(script);
  }

  /** It looks at each wait, whatever the watch of production's does. */
  override due(): boolean {
    return true;
  }

  /** The calls that led to the code that ran last, in the file `path`, as a report tells them. */
  by(path: string): readonly string[] | null {
    const { files } = this.script.plan;
    const calls = this.#calls;
    if (calls === null) return null;
    if (calls.length === 0)
      return this.#called.has(files.findIndex((file) => file.path === path)) ? null : [];
    if (!this.#told.has(calls)) this.#told.set(calls, this.#byOf(calls));
    return this.#told.get(calls)!;
  }

  #byOf(calls: readonly number[]): readonly string[] | null {
    if (calls.length > 12 || this.#called.has(this.#fileOf(calls[0]!))) return null;
    return calls.map((at) => {
      const { so, eo } = this.script.plan.instructions[at]!.span;
      return textOf(this.siteOf(at), print(this.#sourceOf(at).slice(so, eo)));
    });
  }

  /** Has `play` run on a copy of the session, which says nothing of what led to the session itself. */
  apart<T>(play: () => T): T {
    const [calls, blocks] = [this.#calls, this.#blocks];
    try {
      return play();
    } finally {
      this.#calls = calls;
      this.#blocks = blocks;
    }
  }

  override look(
    build: Script["build"],
    session: GeneratedRuntimeSession,
    _at: Omit<Look, "nth">,
  ): readonly Lost[] {
    const { files, instructions } = this.script.plan;
    const place = Math.floor(Math.max(0, session.view().place ?? 0) / 2);
    this.stands(session);
    const { path } = files[this.#fileOf(place)]!;
    const at = `${path}:${instructions[place]!.span.sl + 1}`;
    const site = textOf(this.siteOf(place));
    this.noted(at, { at, site, wrong: lostIn(build, session), isWhole: true }, path);
    return [];
  }

  /** Notes a look at `what`, of which it counts the looks, in the file `path`. */
  noted(what: string, seen: Omit<Seen, "by" | "step" | "nth">, path: string): void {
    const nth = (this.#times.get(what) ?? 0) + 1;
    this.#times.set(what, nth);
    this.seen.push({ ...seen, by: this.by(path), step: this.step, nth });
  }

  /**
   * From here on `by` tells of where `session` stands: a block that ran last can be over. The session's own stack goes
   * back to a block or a file, and what started the block is known here.
   */
  stands(session: GeneratedRuntimeSession): void {
    const stack = session.callStack();
    const from = stack.findLastIndex(
      ({ functionId, interruption }) => functionId === null || interruption !== null,
    );
    const last = stack[from];
    const isBlock = last !== undefined && last.interruption !== null;
    const before = isBlock ? (this.#blocks.get(last.functionId!) ?? null) : [];
    const since = stack.slice(from + 1).map(({ returnInstruction }) => returnInstruction! - 1);
    this.#calls = before === null ? null : [...before, ...since];
  }

  /** `library`, of one session, with the frames that run and what they start told here. */
  #observed(library: GeneratedLibrary): GeneratedLibrary {
    const { call, load, playMedia, save, showPermanentButton, startTimer } = library;
    const frames = new WeakMap<ChainFrame, { readonly calls: Calls }>();
    /** The calls that led to the line that started each timer, button and sound. */
    const starts = new Map<string, Calls>();
    let place = 0;
    let next: Calls = null;
    const runs = (frame: ChainFrame): void => {
      let known = frames.get(frame);
      if (known === undefined) {
        const calls =
          frame.kind === "root"
            ? []
            : frame.kind === "block"
              ? (starts.get(ownerOf(frame.interruption)) ?? null)
              : next;
        next = null;
        known = { calls };
        frames.set(frame, known);
        if (frame.kind === "block")
          this.#blocks = new Map([...this.#blocks, [frame.functionId, calls]]);
      }
      this.#calls = known.calls;
    };
    const started = <Handle>(handle: Handle): Handle => {
      starts.set(ownerOf(handle), this.#calls);
      return handle;
    };
    return Object.assign(library, {
      load: (frame) => {
        runs(frame);
        return load(frame);
      },
      save: (frame, at, values) => {
        runs(frame);
        place = at;
        save(frame, at, values);
      },
      // The frame that calls is saved before its call, at the instruction that calls.
      call: (at, args) => {
        next = this.#calls === null ? null : [...this.#calls, Math.floor(place / 2)];
        return call(at, args);
      },
      startTimer: (...given) => started(startTimer(...given)),
      showPermanentButton: (...given) => started(showPermanentButton(...given)),
      playMedia: (...given) => started(playMedia(...given)),
    } satisfies Partial<GeneratedLibrary>);
  }

  #fileOf(instruction: number): number {
    return this.script.flow.fileOf(instruction);
  }

  #sourceOf(instruction: number): string {
    const { path } = this.script.plan.files[this.#fileOf(instruction)]!;
    return this.script.wording.part(path, 0, Infinity);
  }

  /**
   * Where an instruction begins, or `at` in its file: the line by what that says, the place in it, and which of the lines
   * that say the same.
   */
  siteOf(instruction: number, at = this.script.plan.instructions[instruction]!.span): Site {
    const { path } = this.script.plan.files[this.#fileOf(instruction)]!;
    const { sl, sc } = at;
    const lines = this.#sourceOf(instruction).split("\n");
    const own = lines[sl]!.trim();
    const alike = lines.flatMap((line, at) => (line.trim() === own ? [at] : []));
    const words = own.length <= 160 ? own : `${own.slice(0, 145)}… ${print(own)}`;
    const twin = alike.length < 2 ? {} : { twin: `${alike.indexOf(sl) + 1} of ${alike.length}` };
    return {
      line: `${path}: ${words}`,
      column: sc + 1 - (lines[sl]!.length - lines[sl]!.trimStart().length),
      ...twin,
    };
  }
}

/** In place of the watch on values: tells `own` of each value that an expression leaves. */
class OwnValues extends ValueWatch {
  readonly #script: Script;
  readonly #own: OwnWatch;
  /** Each expression by its number, once it left a value. */
  readonly #known = new Map<number, Pick<Seen, "at" | "site" | "of"> & { readonly path: string }>();

  constructor(script: Script, own: OwnWatch) {
    super(script, []);
    this.#script = script;
    this.#own = own;
  }

  override value(look: number, value: NativeValue): void {
    const { path, ...known } = this.#known.get(look) ?? this.#expression(look);
    const { so, eo } = this.#script.expected.looks[look]!.span;
    const seen = { ...known, ...judged(this.#script, look, value) };
    this.#own.noted(`${path} ${so} ${eo}`, seen, path);
  }

  #expression(look: number): Pick<Seen, "at" | "site" | "of"> & { readonly path: string } {
    const { expected, flow, plan, wording } = this.#script;
    const { instruction, span } = expected.looks[look]!;
    const { path } = plan.files[flow.fileOf(instruction)]!;
    const known = {
      path,
      at: `${path}:${span.sl + 1}`,
      site: textOf(this.#own.siteOf(instruction, span)),
      of: print(wording.part(path, span.so, span.eo)),
    };
    this.#known.set(look, known);
    return known;
  }
}

/** What of `whole`, which the expression of `look` left, may not stand there, of it and the 500 parts nearest to it. */
function judged(
  { expected }: Script,
  look: number,
  whole: NativeValue,
): Pick<Seen, "wrong" | "isWhole" | "past"> {
  const [wrong, past] = [new Set<string>(), new Set<string>()];
  let isWhole = true;
  let row = [{ value: toCanonical(whole), at: expected.node[look]!, path: "" }];
  for (let count = 0; row.length > 0;) {
    const next: typeof row = [];
    for (const { value, at, path } of row) {
      const node = expected.nodes[at];
      // Of one that nobody knows anything of, none of the parts is known either.
      if (node === undefined) {
        isWhole = false;
        continue;
      }
      count += 1;
      if (node.kinds === EVERY || count > 501) isWhole = false;
      const kind = valueKindOf(value);
      // A whole number may stand where a number may; `FRACTION` is one that is not whole.
      const bits =
        kind === "integer" ? kindBits("number") : kind === "number" ? FRACTION : kindBits(kind);
      if ((node.kinds & bits) === 0)
        (count > 501 ? past : wrong).add(path === "" ? kind : `${path}: ${kind}`);
      else if (typeof value !== "object" || value === null) continue;
      else if (value.kind === "object")
        for (const { name, value: part } of value.properties)
          next.push({
            value: part,
            at: node.parts.get(propertyStep(name)) ?? -1,
            path: `${path}.${wordOf(name)}`,
          });
      else if (value.kind === "list" || value.kind === "set")
        for (const part of value.items)
          next.push({ value: part, at: node.element, path: `${path}[]` });
      else if (value.kind === "dict")
        for (const { value: part } of value.entries)
          next.push({ value: part, at: node.element, path: `${path}[]` });
    }
    row = next;
  }
  return { wrong: [...wrong], isWhole, past: [...past] };
}

const wordOf = (name: string): string => (/^\w+$/u.test(name) ? name : JSON.stringify(name));

/** Each part of `now` that is of another kind than in `was`, with what it is: what a value put in from outside changed. */
function puts(was: Value, now: Value, part = ""): (readonly [part: string, now: Value])[] {
  if (typeof now !== "object" || typeof was !== "object" || now === null || was === null)
    return typeof now === typeof was ? [] : [[part, now]];
  if (now.kind === "object" && was.kind === "object")
    return now.properties.flatMap(({ name, value }) => {
      const old = was.properties.find((each) => each.name === name);
      return old === undefined ? [] : puts(old.value, value, `${part}.${wordOf(name)}`);
    });
  const [before, after] = [was, now].map(elementsOf);
  return after!.flatMap((each, at) =>
    at < before!.length ? puts(before![at]!, each, `${part}[]`) : [],
  );
}
const elementsOf = (value: Exclude<Value, string | number | boolean | null>): readonly Value[] =>
  value.kind === "dict"
    ? value.entries.map((each) => each.value)
    : value.kind === "list" || value.kind === "set"
      ? value.items
      : [];

/** The files that a `call` of a file leads to, or a `goto` in one of those, by what the plan says of each transfer. */
function calledFiles({ flow, plan }: Script): ReadonlySet<number> {
  const transfers = plan.instructions.flatMap((each, at) => {
    if (each.kind !== "transfer") return [];
    const to = flow
      .successors(at)
      .flatMap(({ edge, target }) =>
        edge.kind === "computed"
          ? plan.files.map((_, file) => file)
          : edge.kind === "transfer"
            ? [flow.fileOf(target!)]
            : [],
      );
    return [{ from: flow.fileOf(at), isCall: each.mode !== "goto", to }];
  });
  const called = new Set(transfers.flatMap(({ isCall, to }) => (isCall ? to : [])));
  // A set gives what is added while it is read, too.
  for (const file of called)
    for (const { from, to } of transfers)
      if (from === file) for (const each of to) called.add(each);
  return called;
}

/** A fault that a watch of production's own told of while it played, and the way up to there, to the letter. */
export interface Play {
  /** By `nameOf`. */
  readonly name: string;
  /** The line, as `path:line`, and in it the place that was looked at. */
  readonly at: string | null;
  readonly site: string;
  readonly look: string;
  /** Its last step; `null` where no step told of the fault. The steps before it are those of other plays too. */
  readonly way: Played | null;
  readonly script: Script;
  /** Where a value of GOD's own was put in: what the script read then that was of another kind, by `putTold`. */
  readonly put: ReadonlySet<string> | null;
}
const putTold = ({ at, part, kind, value }: Changed): string =>
  JSON.stringify([at, part, kind, value]);

/** Has `run` play `script`, and gives what the watches told of meanwhile, as it came out of them. */
export function playsOf<Result>(
  script: Script,
  run: () => Result,
): { readonly result: Result; readonly plays: readonly Play[] } {
  const { look } = SaveWatch.prototype;
  const { kinds } = script;
  const plays: Play[] = [];
  /** What is lost in the step that is played now. */
  let step: readonly Lost[] = [];
  /** What was put into the values from outside that each play with a change read, by the number of the play. */
  const changed = new Map<number, Set<string>>();
  const putNow = (): Set<string> => {
    if (!changed.has(kinds.play)) changed.set(kinds.play, new Set());
    return changed.get(kinds.play)!;
  };
  const tell = (some: readonly Lost[], way: Played | null): void => {
    const put = kinds.change === null ? null : putNow();
    plays.push(...some.map((each) => playOf(script, each, way, put)));
  };
  SaveWatch.prototype.look = function (this: SaveWatch, ...given) {
    const lost = look.apply(this, given);
    step = [...step, ...lost];
    return lost;
  };
  // Each world tells the watch on kinds of each step it did, the start too, once it is written down. What the watch on
  // values found in it is read here and not where a world asks for it, so that one that does not ask shows.
  const { came, reads } = kinds;
  kinds.came = (played) => {
    came.call(kinds, played);
    tell([...step, ...(watching.values?.found ?? [])], played);
    step = [];
  };
  // A changed save is read as it was stored, and changed JSON is swapped on its way to the program.
  kinds.reads = (source, key, value) => {
    reads.call(kinds, source, key, value);
    if (kinds.change === null) return;
    const [was, now] =
      kinds.swap === null
        ? [kinds.read.get(source)?.value ?? value, value]
        : [value, kinds.swap(source, value)];
    const at = lineOf(script, Number(source.split(" ")[1]));
    for (const [part, put] of puts(toCanonical(was), toCanonical(now)))
      putNow().add(putTold({ at, part, kind: typeof put, value: JSON.stringify(put) }));
  };
  try {
    const result = run();
    // What no step told of has no way that a report could give.
    tell(step, null);
    return { result, plays };
  } finally {
    SaveWatch.prototype.look = look;
    Object.assign(kinds, { came, reads });
  }
}
const playOf = (
  script: Script,
  { what, look, instruction, place }: Lost,
  way: Played | null,
  put: Play["put"],
): Play => ({
  name: nameAt(look, what),
  at: place?.replace(/:\d+$/u, "") ?? (instruction === null ? null : lineOf(script, instruction)),
  site: textOf(look),
  look: JSON.stringify(look),
  way,
  script,
  put,
});
/** Whether `play` is the one that `found` tells of. */
export const isPlayOf = (
  { at, changed, line, column, twin, look, part, steps }: Found,
  play: Play,
): boolean =>
  look !== undefined &&
  play.name === nameAt(look, part!) &&
  play.at === at &&
  play.site === JSON.stringify([line, column, twin ?? null, ""]) &&
  play.look === JSON.stringify(look) &&
  (changed === undefined ? play.put === null : play.put?.has(putTold(changed)) === true) &&
  JSON.stringify(play.way === null ? [] : told(play.script, play.way, true)) ===
    JSON.stringify(steps);

/** Which timer, button or sound it is, of a handle or of what a block belongs to. */
const ownerOf = (of: unknown): string => {
  // EVIDENCE: what the library is given there is a record, or nothing; another field is left out.
  const { timerId, buttonId, mediaId } = (of ?? {}) as Partial<Record<string, string>>;
  return JSON.stringify([timerId, buttonId, mediaId]);
};

/** Whether `seen` is the look that `found` tells of, to the letter. */
export function isLookOf({ look }: Found, seen: Seen): boolean {
  if (look === undefined || look.step !== seen.step || look.nth !== seen.nth) return false;
  const by = callsTold(look.by);
  return (
    textOf(look) === seen.site &&
    look.of === seen.of &&
    JSON.stringify(by) === JSON.stringify(seen.by)
  );
}

/** What a session read back from its save lacks, in the words of a find's `part`. */
function lostIn(build: Script["build"], session: GeneratedRuntimeSession): readonly string[] {
  const words = (error: unknown): string =>
    said(error instanceof Error ? error.message : String(error));
  let save: string;
  try {
    save = session.exportSave();
  } catch (error) {
    return [`The engine writes no save here: ${words(error)}`];
  }
  try {
    const back = restoreGeneratedSession(build, save);
    const lost = new Set<string>();
    differ(session.inspectState(), back.inspectState(), [], lost);
    differ(keptBy(session), keptBy(back), ["kept"], lost);
    if (lost.size > 0) return [...lost].map((path) => `The save loses ${path}`);
    return back.exportSave() === save ? [] : ["A second save differs"];
  } catch (error) {
    return [`The engine refuses the save it wrote: ${words(error)}`];
  }
}

/** What blocks keep; the numbers of the scopes are given anew. */
const keptBy = (session: GeneratedRuntimeSession) =>
  session.variables().variables.retainedScopes.map((scope) => ({ ...scope, id: null }));

function differ(was: unknown, now: unknown, path: readonly string[], lost: Set<string>): void {
  if (was === now) return;
  const isParted =
    typeof was === "object" && typeof now === "object" && was !== null && now !== null;
  const isList = Array.isArray(was);
  if (!isParted || isList !== Array.isArray(now)) {
    lost.add(path.join("").replace(/^\./u, ""));
    return;
  }
  // EVIDENCE: neither is `null`, and both are objects.
  const [before, after] = [was, now] as [Record<string, unknown>, Record<string, unknown>];
  if (isList && before.length !== after.length) {
    lost.add([...path, ".length"].join("").replace(/^\./u, ""));
    return;
  }
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)]))
    differ(before[key], after[key], [...path, isList ? "[]" : `.${key}`], lost);
}
