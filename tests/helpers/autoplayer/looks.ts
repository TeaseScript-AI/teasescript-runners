// What the watch on saves should have found, worked out beside it: the calls from what the program itself asks its library
// to do, the place of each from the source, and what a save loses from two sessions of its own. Of `autoplayer/` it takes
// how a world is played, and nothing that says which look it was, whether it was right or what that proves.
import { createHash } from "node:crypto";
import type { Site } from "../../../autoplayer/acts.js";
import { type Found, type Look, said } from "../../../autoplayer/earlier.js";
import { lineOf, type Script } from "../../../autoplayer/engine.js";
import { told } from "../../../autoplayer/ways.js";
import { type Lost, SaveWatch } from "../../../autoplayer/save-watch.js";
import type { ChainFrame } from "../../../src/runtime/chain/chain.js";
import {
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";

/** The instructions that called, outermost first; `null` where nobody knows. */
type Calls = readonly number[] | null;

/** One save that was looked at. */
export interface Seen {
  /** The line, as `path:line`. */
  readonly at: string;
  readonly site: string;
  readonly by: readonly string[] | null;
  readonly step: number;
  readonly nth: number;
  readonly lost: readonly string[];
}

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
  /** The files that a call can have led to: which line that was, no session says. */
  readonly #called: ReadonlySet<number>;
  readonly #times = new Map<string, number>();

  constructor(script: Script) {
    super(new Set());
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
    const { files, instructions } = this.script.plan;
    const calls = this.#calls;
    if (calls === null || calls.length > 12) return null;
    const [outermost] = calls;
    const from =
      outermost === undefined
        ? files.findIndex((file) => file.path === path)
        : this.#fileOf(outermost);
    if (this.#called.has(from)) return null;
    return calls.map((at) => {
      const { so, eo } = instructions[at]!.span;
      return textOf(this.#siteOf(at), print(this.#sourceOf(at).slice(so, eo)));
    });
  }

  /** Has `play` run on a copy of the session, which says nothing of what led to the session itself. */
  apart<T>(play: () => T): T {
    const calls = this.#calls;
    try {
      return play();
    } finally {
      this.#calls = calls;
    }
  }

  override look(
    build: Script["build"],
    session: GeneratedRuntimeSession,
    _at: Omit<Look, "nth">,
  ): readonly Lost[] {
    const { files, instructions } = this.script.plan;
    const place = Math.floor(Math.max(0, session.view().place ?? 0) / 2);
    this.#holdStack(session);
    const { path } = files[this.#fileOf(place)]!;
    const at = `${path}:${instructions[place]!.span.sl + 1}`;
    const nth = (this.#times.get(at) ?? 0) + 1;
    this.#times.set(at, nth);
    const site = textOf(this.#siteOf(place));
    const lost = lostIn(build, session);
    this.seen.push({ at, site, by: this.by(path), step: this.step, nth, lost });
    return [];
  }

  /** The session's own stack goes back to the last block, and must say the same. */
  #holdStack(session: GeneratedRuntimeSession): void {
    const stack = session.callStack();
    const since = stack.slice(stack.findLastIndex(({ interruption }) => interruption !== null) + 1);
    const functions = since.filter(({ functionId }) => functionId !== null);
    if (this.#calls === null || functions.length < since.length) return;
    const { instructions } = this.script.plan;
    const own = this.#calls.slice(this.#calls.length - functions.length).map((at) => {
      const call = instructions[at]!;
      return call.kind === "callFunction" ? call.returnInstruction : -1;
    });
    const theirs = functions.map(({ returnInstruction }) => returnInstruction);
    if (own.join() !== theirs.join())
      throw new Error(`The checker lost its calls: ${own.join()} ${theirs.join()}`);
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

  /** Where an instruction begins: its line by what that says, the place in it, and which of the lines that say the same. */
  #siteOf(instruction: number): Site {
    const { path } = this.script.plan.files[this.#fileOf(instruction)]!;
    const { sl, sc } = this.script.plan.instructions[instruction]!.span;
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

/** A loss that a watch of production's own told of while it played, and the way up to there, to the letter. */
export interface Play {
  readonly part: string;
  /** The line, as `path:line`, and in it the wait that was looked at. */
  readonly at: string | null;
  readonly site: string;
  readonly look: string;
  /** As a report tells it, the start with its draws; empty where no step told of the loss. */
  readonly way: string;
}

/** Has `run` play `script`, and gives what the watches told of meanwhile, as it came out of them. */
export function playsOf<Result>(
  script: Script,
  run: () => Result,
): { readonly result: Result; readonly plays: readonly Play[] } {
  const { look } = SaveWatch.prototype;
  const { kinds } = script;
  const plays: Play[] = [];
  let step: Lost[] = [];
  const tell = (way: string): void => {
    plays.push(...step.map((each) => playOf(script, each, way)));
    step = [];
  };
  SaveWatch.prototype.look = function (this: SaveWatch, ...given) {
    const lost = look.apply(this, given);
    step.push(...lost);
    return lost;
  };
  // Each world tells this watch of each step it did, the start too, once it is written down.
  const { came } = kinds;
  kinds.came = (way) => {
    came.call(kinds, way);
    if (step.length > 0) tell(JSON.stringify(told(script, way, true)));
  };
  try {
    const result = run();
    // What no step told of has no way that a report could give.
    tell("");
    return { result, plays };
  } finally {
    SaveWatch.prototype.look = look;
    kinds.came = came;
  }
}
const playOf = (script: Script, { what, look, instruction }: Lost, way: string): Play => ({
  part: what,
  at: instruction === null ? null : lineOf(script, instruction),
  site: textOf(look),
  look: JSON.stringify(look),
  way,
});
/** Whether `play` is the one that `found` tells of. */
export const isPlayOf = (
  { at, line, column, twin, look, part, steps }: Found,
  play: Play,
): boolean =>
  play.part === part &&
  play.at === at &&
  play.site === JSON.stringify([line, column, twin ?? null, ""]) &&
  play.look === JSON.stringify(look) &&
  play.way === JSON.stringify(steps);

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
  return textOf(look) === seen.site && JSON.stringify(by) === JSON.stringify(seen.by);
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
