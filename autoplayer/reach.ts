// Whether play can still come to an earlier find: where that can stand in the script as it is now, and from where the plan
// leads there. The plan's own control flow says what leads where, and the session says where it stands.
import { instructionOfPlace } from "../src/plan/instruction-places.js";
import type { PlanMissing } from "../src/plan/model.js";
import { missingScene } from "../src/runtime/operations/transfers.js";
import { runsNothing } from "../src/runtime/scopes/activation-validation.js";
import { type Earlier, NOT_THERE, sceneOf } from "./earlier.js";
import { lineOf, type Script } from "./engine.js";
import type { Fell, World } from "./world.js";

export class Reach {
  readonly #script: Script;
  /** The instructions where the find can stand, and those from which a run can come there, itself included. */
  readonly #targets: ReadonlySet<number>;
  readonly #leads: Uint8Array;
  /** Whether no block of the script leads there, and no call or file goes on to there. */
  readonly #isClearInBlocks: boolean;
  readonly #isClearAfterCalls: boolean;

  constructor(script: Script, found: Earlier) {
    const { flow, plan } = script;
    this.#script = script;
    this.#targets = targetsOf(script, found);
    this.#leads = this.#before();
    this.#isClearInBlocks = plan.instructions.every((_, id) => this.#isClearOf(id));
    this.#isClearAfterCalls = plan.instructions.every((_, id) =>
      flow
        .successors(id)
        .every(({ edge, target }) => edge.kind !== "resume" || this.#leads[target ?? -1] !== 1),
    );
  }

  /** Whether the find's line is gone and no new line can be it. */
  get isNowhere(): boolean {
    return this.#targets.size === 0;
  }

  /** Each instruction that a run can come from to a target: a loop, a call and a block that starts later lead on too. */
  #before(): Uint8Array {
    const { flow, plan } = this.#script;
    const into = plan.instructions.map((): number[] => []);
    const waiting = [...this.#targets];
    for (let id = 0; id < into.length; id += 1) {
      for (const block of flow.handlersOf(id))
        into[flow.functionById(block)!.entryInstruction]!.push(id);
      for (const { edge, target } of flow.successors(id)) {
        // A computed place can be any.
        if (edge.kind === "computed") waiting.push(id);
        if (target !== null) into[target]!.push(id);
      }
    }
    const leads = new Uint8Array(into.length);
    for (let id = waiting.pop(); id !== undefined; id = waiting.pop()) {
      if (leads[id] === 1) continue;
      leads[id] = 1;
      waiting.push(...into[id]!);
    }
    return leads;
  }

  /** Whether what `owner` starts, if anything, can neither fail there itself later nor run a block that leads there. */
  #isClearOf(owner: number): boolean {
    const { flow, plan } = this.#script;
    const { kind } = plan.instructions[owner]!;
    if (kind !== "startTimer" && kind !== "playMedia" && kind !== "showPermanentButton")
      return true;
    const entries = flow.handlersOf(owner).map((id) => flow.functionById(id)!.entryInstruction);
    return !this.#targets.has(owner) && entries.every((entry) => this.#leads[entry] !== 1);
  }

  /**
   * Whether nothing that `world` still holds where it waits can come there: the code that waits, all that called it or that
   * it interrupted, which the session tells as one stack, and what runs beside it, whatever the player does next.
   */
  isPast(world: World): boolean {
    if (this.isNowhere) return true;
    const { session, view } = world;
    // A block that waits its turn is told by its number alone.
    if (view.place === null || view.queuedBlocks !== 0) return false;
    const next = session.callStack().map(({ returnInstruction }) => returnInstruction);
    return (
      [instructionOfPlace(view.place), ...next].every((id) => this.#leads[id] === 0) &&
      view.backgroundActions.every(
        (action) => "owningInstruction" in action && this.#isClearOf(action.owningInstruction),
      )
    );
  }

  /**
   * Whether nothing after the draw `fell` can come there. While code runs, the session does not say what called it or what
   * runs beside it, so no block and no call of the whole script may lead there.
   */
  isPastDraw({ at, call, site }: Fell): boolean {
    if (this.isNowhere) return true;
    const { calledFiles, flow, plan } = this.#script;
    // The next round of a timer is drawn while no code runs.
    if (call === "timerRepeat" || !holds(plan.instructions[at]!.span, site)) return false;
    const isCalled = flow.functionOf(at) !== null;
    const hasBlocks = plan.functions.some(({ handler }) => handler !== null);
    return (
      this.#leads[at] === 0 &&
      this.#isClearInBlocks &&
      !(isCalled && hasBlocks) &&
      (this.#isClearAfterCalls || (!isCalled && calledFiles.size === 0))
    );
  }
}

/**
 * The instructions of each line that reads as the find's did and, where one of those is gone, of each new line that a value
 * can break in the same way; of any new line where nothing says what broke.
 */
function targetsOf(script: Script, found: Earlier): ReadonlySet<number> {
  if (found.code === NOT_THERE) return leadingTo(script, found.message);
  const { line, twin, does, added } = found;
  const { flow, plan, risks, wording } = script;
  const isLost = wording.linesOf(line ?? "").length < Number(twin?.split(" of ")[1] ?? 1);
  const isNew = (id: number): boolean => {
    const { sl, el } = plan.instructions[id]!.span;
    const { path } = plan.files[flow.fileOf(id)]!;
    for (let at = sl; at <= el; at += 1)
      if (added.has(wording.at(`${path}:${at + 1}`))) return true;
    return false;
  };
  const isIt = (id: number): boolean =>
    wording.at(lineOf(script, id)) === line ||
    (isLost && isNew(id) && (typeof does !== "string" || risks.canBe(id, does)));
  return new Set(plan.instructions.keys().filter(isIt));
}

/** The transfers that can still stop at the scene that `message` names, for whatever reason it is not there now. */
function leadingTo({ plan }: Script, message: string): ReadonlySet<number> {
  const scene = sceneOf(message);
  const isIt = (id: number): boolean => {
    const instruction = plan.instructions[id]!;
    if (instruction.kind !== "transfer") return false;
    const { destination, mode, span } = instruction;
    const isOf = (missing: PlanMissing): boolean =>
      sceneOf(missingScene(missing, span).message) === scene;
    if ("missing" in destination) return isOf(destination.missing);
    if (!("value" in destination)) return false;
    // A computed one can lead to any file that is not there, and a `goto` to one that has nothing to play.
    const file = plan.files.findIndex(({ path }) => isOf({ what: "file", name: path }));
    return file < 0 || (mode === "goto" && runsNothing(plan, file));
  };
  return new Set(plan.instructions.keys().filter(isIt));
}

/** Whether `span` holds the place `site`, `path:line:column`. */
function holds(
  { sl, sc, el, ec }: Script["plan"]["instructions"][number]["span"],
  site: string,
): boolean {
  const [, first, second] = /:(\d+):(\d+)$/u.exec(site)!;
  const [line, column] = [Number(first) - 1, Number(second) - 1];
  return (
    (line > sl || (line === sl && column >= sc)) && (line < el || (line === el && column <= ec))
  );
}
