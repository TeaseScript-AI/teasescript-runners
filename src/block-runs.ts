import type { FlowEdge, PlanControlFlow } from "./plan/control-flow.js";
import { solveForward } from "./plan/dataflow.js";
import { callsFunction } from "./plan/instruction-roles.js";
import type { ExpressionPlan } from "./plan/model.js";
import { positiveConstantDuration, type PlanWaits } from "./plan/waits.js";

/*
 * Where the timer, media, and button blocks of a project may run, for the checks of `reachability.ts`: `walk` follows
 * the plan's ways from one place where the session may stand to the next. Where there are too many, `estimate` looks at
 * each piece of code once and finds more that may happen, never less. A block may come due wherever the code waits.
 */

/** The ways of a plan as the checks follow them. */
export interface BlockWays {
  readonly flow: PlanControlFlow;
  readonly waits: PlanWaits;
  /** The ways on from an instruction that can run, `node: null` for one that leaves the plan's code. */
  readonly ways: (
    index: number,
  ) => readonly { readonly node: number | null; readonly edge: FlowEdge["kind"] }[];
  /** The files, by index, that the `goto` or `call` of a file at `index` may start; none for another instruction. */
  readonly files: (index: number) => readonly number[];
}

export interface BlockRuns {
  /**
   * The `end`s that may run with no call to return to because of a block, each with what led there: the instruction that
   * creates the block, or a computed `goto` after it.
   */
  readonly uncalled: ReadonlyMap<number, number>;
  /** Whether a block that starts where the code is at `index` may leave that code, by a transfer or a failure. */
  mayLeave(index: number): boolean;
  /** The same where no call waits below that code. At a file call: while the called file runs. */
  mayLeaveUncalled(index: number): boolean;
}

/** For a project without blocks. */
const NOWHERE: BlockRuns = {
  uncalled: new Map(),
  mayLeave: () => false,
  mayLeaveUncalled: () => false,
};

export function blockRuns(graph: BlockWays): BlockRuns {
  const handlers = graph.flow.plan.functions.filter(({ handler }) => handler !== null);
  if (handlers.length === 0) return NOWHERE;
  const blocks = new Blocks(graph);
  const leaving = handlers.some(({ id }) => blocks.doing(id).acts);
  const estimated = estimate(graph, blocks);
  let walked: Walked | null | undefined;
  const walkOnce = (): Walked | null =>
    walked === undefined ? (walked = walk(graph, blocks)) : walked;
  const leaves = (index: number, uncalled: boolean): boolean => {
    if (!leaving) return false;
    const found = walkOnce();
    // Code that the walk did not come to, as in a file that nothing starts, has the estimate's answer.
    return found === null || found.visited[index] === 0
      ? blocks.letsIn(index) || blocks.callsFile(index)
      : (found.left[index]! & (uncalled ? LEFT_UNCALLED : LEFT)) !== 0;
  };
  return {
    uncalled: estimated.size === 0 ? estimated : (walkOnce()?.uncalled ?? estimated),
    mayLeave: (index) => leaves(index, false),
    mayLeaveUncalled: (index) => leaves(index, true),
  };
}

/** What the code of a block may do, with the functions it calls. */
interface Doing {
  /** Whether it may do more than wait and return: leave the code it interrupts, start a file, or create a block. */
  readonly acts: boolean;
  /** Whether another block may come due while it runs. */
  readonly letsIn: boolean;
}

/**
 * Blocks that come due together: one that a timer or button has, or those of one point of a media. An instruction makes
 * one, and for a media one for each point.
 */
interface Created {
  readonly creator: number;
  /** Where their code starts, in the order in which they run: instructions, or `WAITING`. */
  readonly starts: readonly number[];
  /** The next point of the media, which cannot come before this one; else none. */
  next: Created | null;
  /** Points after this one that may come without it, which then never comes. */
  instead: readonly Created[];
  /** Points of the same media that may come at the same moment, behind this one. */
  beside: readonly Created[];
  /** Whether they may come due again and again. */
  readonly again: boolean;
  /** Whether they stay once the file entry that created them is left (V30 §27, §28). */
  readonly outlive: boolean;
  /** A button takes no click while its block waits to run or runs. */
  readonly button: boolean;
  /** Whether a line may make them due without a wait: through a timer's handle, or for a media. */
  readonly byLine: boolean;
}

/** What of a block says when it may come due. */
type DueFacts = Pick<Created, "again" | "outlive" | "button" | "byLine">;

/** The start of a block that only waits and returns, which then stands for all of them. */
const WAITING = -1;

/** The blocks of a plan, by the instructions that create them. */
class Blocks {
  readonly #doing = new Map<number, Doing>();
  readonly #created = new Map<number, readonly Created[]>();
  readonly #waiting = new Map<string, Created>();

  public constructor(private readonly graph: BlockWays) {}

  /** Whether a block may come due while the code is at the instruction. */
  public letsIn(index: number): boolean {
    const { waits } = this.graph;
    return waits.waitsAt(index) || waits.mayStartBlockWithoutWaitingAt(index);
  }

  public callsFile(index: number): boolean {
    const instruction = this.graph.flow.plan.instructions[index]!;
    return "destination" in instruction && instruction.mode === "call";
  }

  /** Whether what the instruction creates stays once the file entry that runs it is left. */
  public outlive(index: number): boolean {
    const instruction = this.graph.flow.plan.instructions[index]!;
    return !("persist" in instruction) || instruction.persist;
  }

  public doing(block: number): Doing {
    const known = this.#doing.get(block);
    if (known !== undefined) return known;
    const { flow, ways } = this.graph;
    let acts = false;
    let letsIn = false;
    const work: number[] = [];
    const seen = new Set<number>();
    const reach = (node: number | null | undefined): void => {
      if (node === null || node === undefined || seen.has(node)) return;
      seen.add(node);
      work.push(node);
    };
    reach(flow.functionById(block)?.entryInstruction);
    for (let index = work.pop(); index !== undefined; index = work.pop()) {
      letsIn ||= this.letsIn(index) || this.callsFile(index);
      acts ||= flow.handlersOf(index).length > 0;
      for (const { node, edge } of ways(index))
        if (LEAVING_EDGES.has(edge)) acts = true;
        else reach(node);
    }
    const doing = { acts, letsIn };
    this.#doing.set(block, doing);
    return doing;
  }

  /** What the instruction creates, without the blocks that run and return at once, which change nothing here. */
  public created(index: number): readonly Created[] {
    let created = this.#created.get(index);
    if (created === undefined) this.#created.set(index, (created = this.#createdAt(index)));
    return created;
  }

  #createdAt(index: number): readonly Created[] {
    const { flow } = this.graph;
    const instruction = flow.plan.instructions[index]!;
    if (!("captures" in instruction)) return [];
    const startsOf = (blocks: readonly number[]): number[] =>
      blocks.flatMap((block) => {
        const { acts, letsIn } = this.doing(block);
        const entry = flow.functionById(block)?.entryInstruction;
        return acts && entry !== undefined ? [entry] : letsIn ? [WAITING] : [];
      });
    const make = (blocks: readonly number[], facts: DueFacts): Created[] => {
      const starts = startsOf(blocks);
      if (starts.length === 0) return [];
      if (starts.every((start) => start === WAITING)) return [this.#waitingFor(facts)];
      return [{ creator: index, starts, next: null, instead: [], beside: [], ...facts }];
    };
    if (instruction.kind === "startTimer")
      return make(flow.handlersOf(index), {
        again: instruction.repeat,
        outlive: instruction.persist,
        button: false,
        byLine: instruction.destinationTemporary !== null,
      });
    if (instruction.kind === "showPermanentButton")
      return make(flow.handlersOf(index), {
        again: false,
        outlive: instruction.persist,
        button: true,
        byLine: false,
      });
    // A media: its cues by point, then its finish block. A script that keeps its handle may seek it back.
    const again = instruction.repeat.kind !== "once" || instruction.destinationTemporary !== null;
    const facts = { again, outlive: true, button: false, byLine: true };
    const points = new Map<string, { readonly offset: number | null; readonly blocks: number[] }>();
    instruction.cues.forEach(({ kind, offset, functionId }, cue) => {
      const length = offset.kind === "duration" ? offset.milliseconds : null;
      const key = length === null ? `cue ${cue}` : `${kind} ${length}`;
      const point = points.get(key);
      if (point === undefined)
        points.set(key, { offset: kind === "at" ? length : null, blocks: [functionId] });
      else point.blocks.push(functionId);
    });
    const { finishFunctionId } = instruction;
    const last = finishFunctionId === null ? [] : make([finishFunctionId], facts);
    const known = [...points.values()];
    const inOrder = !again && (known.length === 1 || known.every(({ offset }) => offset !== null));
    if (inOrder) {
      known.sort((left, right) => (left.offset ?? 0) - (right.offset ?? 0));
      const chain = known.flatMap(({ blocks }) => make(blocks, facts)).concat(last);
      // One that stands for all blocks that only wait stays, and comes due whenever it may.
      const [waiting, acting] = [chain.filter(isWaiting), chain.filter((each) => !isWaiting(each))];
      const finish = last.filter((each) => !isWaiting(each));
      // A cue outside the range that plays never comes, so with a `startAt` the first ones may not, and the finish may
      // come after any of them, also at its moment (V30 §22).
      acting.forEach((each, at) => {
        each.next = acting[at + 1] ?? null;
        if (each === finish[0]) return;
        each.beside = finish;
        each.instead = instruction.startAt === null ? finish : acting.slice(at + 1);
      });
      return [...new Set(waiting), ...acting.slice(0, 1)];
    }
    // The order is not known, nor which of them come at one moment.
    const all = [...new Set(known.flatMap(({ blocks }) => make(blocks, facts)).concat(last))];
    for (const each of all)
      if (!isWaiting(each))
        each.beside = all.filter((other) => other !== each && !isWaiting(other));
    return all;
  }

  /** The one that stands for all blocks that only wait and return, by when they come due and how long they stay. */
  #waitingFor(facts: DueFacts): Created {
    const key = [facts.again, facts.outlive, facts.button, facts.byLine].map(Number).join("");
    let waiting = this.#waiting.get(key);
    if (waiting === undefined) {
      waiting = { creator: -1, starts: [WAITING], next: null, instead: [], beside: [], ...facts };
      this.#waiting.set(key, waiting);
    }
    return waiting;
  }
}

const isWaiting = ({ creator }: Created): boolean => creator < 0;

/** The edges by which code leaves its file, or goes on in another. */
const LEAVING_EDGES: ReadonlySet<string> = new Set<FlowEdge["kind"]>([
  "goto",
  "transfer",
  "computed",
  "end",
  "exit",
]);

/** No instruction: what no block led to. */
const NO_BLOCK = -1;

/** What `estimate` knows of a file, function, or block: `null` until some way leads to it. */
interface Region {
  /** Whether it may run for a file entry that no call waits below. */
  readonly root: boolean;
  /** Whether that entry may have been left. */
  readonly left: boolean;
  /** What led to it without a call (see `BlockRuns.uncalled`). */
  readonly by: number;
}

/**
 * The answer that looks at each piece of code once. An `end` may run with no call waiting in the code of a file, or in a
 * function, that may run at the bottom: `main.tease`, what a `goto` there leads to, and what a block of such an entry, or
 * one that stays after its entry, goes on in. And in such a block, if it can start while the file at the bottom runs: at
 * a wait there, or behind another block.
 */
function estimate({ flow, ways, files }: BlockWays, blocks: Blocks): ReadonlyMap<number, number> {
  const { plan } = flow;
  // The files, then the functions and blocks.
  const regionOf = new Map(plan.functions.map(({ id }, at) => [id, plan.files.length + at]));
  const region = (index: number): number => {
    const definition = flow.functionOf(index);
    return definition === null ? flow.fileOf(index) : regionOf.get(definition.id)!;
  };
  const links = new Map<number, Link[]>();
  const reached = new Uint8Array(plan.instructions.length);
  const work: number[] = [];
  const reach = (node: number): void => {
    if (reached[node] === 1) return;
    reached[node] = 1;
    work.push(node);
  };
  // Whether a block may start behind another one, and the code that lets a block in.
  let queues = false;
  const lets: number[] = [];
  const ends: number[] = [];
  reach(plan.files[0]!.startInstruction);
  for (let index = work.pop(); index !== undefined; index = work.pop()) {
    const from = region(index);
    const link = (node: number, edge: Link["edge"], by = NO_BLOCK): void => {
      const list = links.get(from);
      if (list === undefined) links.set(from, [{ node, edge, by }]);
      else list.push({ node, edge, by });
    };
    if (blocks.letsIn(index)) lets.push(from);
    const handlers = flow.handlersOf(index);
    queues ||= handlers.length > 1;
    for (const handler of handlers) {
      const entry = flow.functionById(handler)?.entryInstruction;
      if (entry === undefined) continue;
      queues ||= blocks.doing(handler).letsIn;
      link(regionOf.get(handler)!, "creates", index);
      reach(entry);
    }
    const calls = blocks.callsFile(index);
    const out = ways(index);
    const computed = out.some(({ edge }) => edge === "computed");
    for (const file of files(index)) {
      reach(plan.files[file]!.entryInstruction);
      link(file, calls ? "calls" : "goes", computed ? index : NO_BLOCK);
    }
    for (const { node, edge } of out) {
      if (edge === "end") ends.push(index);
      else if (node !== null && edge !== "transfer") {
        reach(node);
        if (edge === "goto") link(flow.fileOf(node), "goes");
        else if (edge === "call") link(region(node), "runs");
      }
    }
  }
  const regions = solveForward<Region, Link>(
    {
      nodeCount: plan.files.length + plan.functions.length,
      successors: (node) =>
        (links.get(node) ?? []).map((link) => ({ node: link.node, edge: link })),
      join: (one, other) => ({
        root: one.root || other.root,
        left: one.left || other.left,
        by: one.root && one.by !== NO_BLOCK ? one.by : other.root ? other.by : one.by,
      }),
      equals: (one, other) =>
        one.root === other.root && one.left === other.left && one.by === other.by,
      transfer: (_, { edge, by }, state) => {
        switch (edge) {
          case "runs":
            return state;
          case "creates": {
            const left = state.left || blocks.outlive(by);
            return { root: state.root || left, left, by };
          }
          case "calls":
            return CALLED;
          case "goes":
            return state.root
              ? {
                  root: true,
                  left: false,
                  by: state.by === NO_BLOCK || by === NO_BLOCK ? state.by : by,
                }
              : CALLED;
        }
      },
    },
    [[0, { root: true, left: false, by: NO_BLOCK }]],
  );
  const isBlock = (node: number): boolean =>
    node >= plan.files.length && plan.functions[node - plan.files.length]!.handler !== null;
  const starts = queues || lets.some((node) => regions[node]?.root === true && !isBlock(node));
  const uncalled = new Map<number, number>();
  for (const index of ends) {
    const node = region(index);
    const state = regions[node];
    if (state?.root === true && state.by !== NO_BLOCK && (starts || !isBlock(node)))
      uncalled.set(index, state.by);
  }
  return uncalled;
}

/** A way between the regions of `estimate`: a function that runs, a block that `by` creates, a file called, or gone on in. */
interface Link {
  readonly node: number;
  readonly edge: "runs" | "creates" | "calls" | "goes";
  readonly by: number;
}

const CALLED: Region = { root: false, left: false, by: NO_BLOCK };

/** A block that waits to run, and what a block that runs was: its start, and the file entry that it belongs to. */
interface Due {
  readonly of: Created;
  readonly start: number;
  readonly owner: number;
  /** Whether others like it wait behind it. */
  readonly more: boolean;
}

/** Blocks that stay, not due yet. */
interface Staying {
  readonly of: Created;
  readonly owner: number;
  /** Whether there may be more than one like it. */
  readonly more: boolean;
}

/**
 * Code that runs or waits: a file entry, or on top of the one it interrupts, a block, and on top of those the files they
 * call. `at` is where: `STEPS` times the instruction, plus nothing where it arrives or waits, or one of the steps below.
 */
interface Running {
  readonly file: number;
  readonly entry: number;
  readonly at: number;
  /** Where the functions that run return to. */
  readonly resumes: readonly number[];
  readonly block: Due | null;
  /** What put this code here, where a block did (see `BlockRuns.uncalled`), else `NO_BLOCK`. */
  readonly by: number;
}

/** The instruction has done its work, and goes on where it leads. */
const GOES_ON = 1;
/** The file that it calls has come back. */
const CALLED_BACK = 2;
/** A block sent the session here, and another that was due runs first: the instruction has not begun. */
const NOT_BEGUN = 3;
const STEPS = 4;

/** One place where the session may stand. */
interface Place {
  readonly running: readonly Running[];
  readonly staying: readonly Staying[];
  readonly due: readonly Due[];
}

/** The file entry of what stays after its entry was left, where nothing else here belongs to that entry. */
const LEFT_ENTRY = -1;

const LEFT = 1;
const LEFT_UNCALLED = 2;

interface Walked {
  readonly uncalled: ReadonlyMap<number, number>;
  /** By instruction, whether a block may leave the code that is there, and the same with no call below it. */
  readonly left: Uint8Array;
  readonly visited: Uint8Array;
}

/**
 * long-comment -- invariant: which rules the walk follows
 * Follows the session from one place where it may stand to the next, over the ways of the plan (V30 §27 to §30, ADR 0016
 * "Where other code runs"). A block comes due where the code waits, or where a line makes it due; it starts there when no
 * other runs, and else once that one has returned or left, before any other code goes on. A `goto` or `end` in a block
 * leaves the file that runs, a `goto` to a label the entry that the block belongs to and what that one called, or, when
 * the session had left that entry, the file that runs. What belongs to an entry that is left goes with it, but for what
 * outlives it. A call of the running file fails, so nothing follows it. Blocks alike are one with `more`, so that a loop
 * comes back to a place that is known. `null` where the places cost more than `BUDGET`.
 */
function walk({ flow, waits, ways, files }: BlockWays, blocks: Blocks): Walked | null {
  const { plan } = flow;
  const count = plan.instructions.length;
  const uncalled = new Map<number, number>();
  const left = new Uint8Array(count);
  const visited = new Uint8Array(count);
  const seen = new Set<string>();
  const work: Place[] = [];
  let budget = BUDGET + BUDGET_PER_INSTRUCTION * count;
  let fresh = 1;

  const record = (place: Place): void => {
    const next = settled(place);
    budget -= 1 + next.running.length + next.staying.length + next.due.length;
    const key = keyOf(next);
    if (seen.has(key)) return;
    seen.add(key);
    work.push(next);
  };
  /** Goes on at `place`: where no block runs, the first that is due does. */
  const goOn = (place: Place): void => {
    const [first, ...rest] = place.due;
    if (first === undefined || place.running.some(({ block }) => block !== null))
      return record(place);
    const { file, entry } = place.running.at(-1)!;
    const block = { ...first, owner: first.owner === LEFT_ENTRY ? fresh++ : first.owner };
    const running = [
      ...place.running,
      { file, entry, at: first.start * STEPS, resumes: [], block, by: first.of.creator },
    ];
    record({ ...place, running, due: rest });
    // One like it may stand at each place behind it.
    if (first.more)
      for (let at = 0; at <= rest.length && budget > 0; at += 1)
        record({ ...place, running, due: [...rest.slice(0, at), first, ...rest.slice(at)] });
  };
  /** The blocks of `staying[at]` come due. */
  const comeDue = (place: Place, at: number): void => {
    if (budget <= 0) return;
    const one = place.staying[at]!;
    const { of, owner, more } = one;
    const due = [...place.due];
    for (const start of of.starts) {
      const same = due.findIndex((each) => alike(each, one) && each.start === start);
      if (same < 0) due.push({ of, start, owner, more: false });
      else due[same] = { ...due[same]!, more: true };
    }
    const others = place.staying.filter((_, index) => index !== at);
    const rests = of.again ? [place.staying] : more ? [others, place.staying] : [others];
    for (const rest of rests) {
      const staying = of.next === null ? rest : withStaying(rest, of.next, owner);
      const next = { ...place, staying, due };
      goOn(next);
      for (const beside of of.beside) {
        const other = staying.findIndex(
          (each) =>
            each.owner === owner && (each.of === beside || each.of.instead.includes(beside)),
        );
        if (other >= 0 && !(beside.again && due.some((each) => each.of === beside)))
          comeDue({ ...next, staying: withOne(staying, other, { of: beside }) }, other);
      }
    }
  };
  /** A block that `starts` allows comes due at `place`. */
  const letIn = (place: Place, starts: (staying: Staying) => boolean): void => {
    place.staying.forEach((each, at) => {
      if (!starts(each)) return;
      comeDue(place, at);
      for (const of of each.of.instead)
        comeDue({ ...place, staying: withOne(place.staying, at, { of }) }, at);
    });
  };
  /** The block that runs leaves the code of `running` that it interrupted. */
  const leavesCode = (running: readonly Running[], from: number): void => {
    for (let at = from; at < running.length; at += 1) {
      const { at: where, block } = running[at]!;
      if (block === null && where % STEPS !== NOT_BEGUN)
        left[Math.floor(where / STEPS)]! |= LEFT | (at === 0 ? LEFT_UNCALLED : 0);
    }
  };
  /** The session ends or fails: the code below what a block runs, or has put there, never goes on. */
  const stops = (running: readonly Running[]): void => {
    const from = running.findLastIndex(({ by }) => by !== NO_BLOCK);
    if (from > 0) leavesCode(running.slice(0, from), 0);
  };
  /** The place without the block that runs, which finished. */
  const withoutBlock = (place: Place): Place => {
    const { of, owner } = place.running.at(-1)!.block!;
    const running = place.running.slice(0, -1);
    return {
      ...place,
      running,
      staying: of.button ? withStaying(place.staying, of, owner) : place.staying,
    };
  };
  const moved = (place: Place, change: Partial<Running>): Place => ({
    ...place,
    running: [...place.running.slice(0, -1), { ...place.running.at(-1)!, ...change }],
  });

  /** Into the files that the `goto` or `call` at `index` may start. */
  const enter = (place: Place, index: number, computed: boolean): void => {
    const top = place.running.at(-1)!;
    const inBlock = top.block !== null;
    const calls = blocks.callsFile(index);
    for (const file of files(index)) {
      const start = plan.files[file]!.entryInstruction * STEPS;
      const entry = fresh++;
      if (calls) {
        // The running file is running already.
        if (file === top.file) stops(place.running);
        else {
          const { running } = moved(place, { at: index * STEPS + CALLED_BACK });
          const called = { file, entry, at: start, resumes: [], block: null, by: NO_BLOCK };
          goOn({ ...place, running: [...running, called] });
        }
        continue;
      }
      const { running, staying, due } = inBlock ? withoutBlock(place) : place;
      if (inBlock) leavesCode(running, running.length - 1);
      const by = computed && top.by !== NO_BLOCK ? index : top.by;
      const rest = without({ running: running.slice(0, -1), staying, due }, [
        running.at(-1)!.entry,
      ]);
      const at = rest.due.length > 0 ? start + NOT_BEGUN : start;
      const goes = { file, entry, at, resumes: [], block: null, by };
      goOn({ ...rest, running: [...rest.running, goes] });
    }
  };

  const follow = (place: Place, index: number, back: boolean): void => {
    const top = place.running.at(-1)!;
    const inBlock = top.block !== null;
    let entered = back;
    for (const { node, edge } of ways(index)) {
      switch (edge) {
        case "exit":
          stops(place.running);
          break;
        case "end": {
          const { running, staying, due } = inBlock ? withoutBlock(place) : place;
          if (inBlock) leavesCode(running, running.length - 1);
          const rest = running.slice(0, -1);
          if (rest.length > 0)
            goOn(without({ running: rest, staying, due }, [running.at(-1)!.entry]));
          else if (!uncalled.has(index) && top.by !== NO_BLOCK) uncalled.set(index, top.by);
          break;
        }
        case "return":
          if (top.resumes.length > 0)
            goOn(
              moved(place, { at: top.resumes.at(-1)! * STEPS, resumes: top.resumes.slice(0, -1) }),
            );
          else if (inBlock) goOn(withoutBlock(place));
          break;
        case "goto": {
          const entry = top.block?.owner ?? top.entry;
          const { running, staying, due } = inBlock ? withoutBlock(place) : place;
          const own = running.findIndex((each) => each.block === null && each.entry === entry);
          const from = own < 0 ? running.length - 1 : own;
          if (inBlock) leavesCode(running, from);
          const gone = [entry, ...running.slice(from).map((each) => each.entry)];
          const kept = without({ running: running.slice(0, from), staying, due }, gone);
          const goes = {
            file: flow.fileOf(node!),
            entry,
            at: node! * STEPS + (kept.due.length > 0 ? NOT_BEGUN : 0),
            resumes: [],
            block: null,
            by: top.by,
          };
          goOn({ ...kept, running: [...kept.running, goes] });
          break;
        }
        case "transfer":
        case "computed":
          if (!entered) enter(place, index, edge === "computed");
          entered = true;
          break;
        case "call": {
          const instruction = plan.instructions[index];
          if (callsFunction(instruction) && node !== null)
            goOn(
              moved(place, {
                at: node * STEPS,
                resumes: [...top.resumes, instruction.returnInstruction],
              }),
            );
          break;
        }
        case "resume":
          if (back) goOn(moved(place, { at: node! * STEPS }));
          break;
        default:
          if (node !== null) goOn(moved(place, { at: node * STEPS }));
      }
    }
  };

  const advance = (place: Place): void => {
    const { at, block } = place.running.at(-1)!;
    if (at < 0) {
      letIn(place, () => true);
      return goOn(withoutBlock(place));
    }
    const index = onward(Math.floor(at / STEPS));
    const step = at % STEPS === NOT_BEGUN ? 0 : at % STEPS;
    visited[index] = 1;
    if (step === CALLED_BACK) return follow(place, index, true);
    const here = moved(place, { at: index * STEPS + step });
    const instruction = plan.instructions[index]!;
    const owner = block?.owner ?? here.running.at(-1)!.entry;
    const plays = instruction.kind === "playMedia";
    if (step === GOES_ON) {
      // A play waits for its load, before its own blocks can come due, and without `async` for its end.
      if (plays) {
        const created = blocks.created(index);
        const own = ({ of, owner: entry }: Staying): boolean =>
          isWaiting(of)
            ? !of.again && created.includes(of)
            : of.creator === index && entry === owner;
        letIn(here, (each) => !instruction.async || each.more || !own(each));
      }
      return follow(here, index, false);
    }
    if (waits.waitsAt(index) && !plays) letIn(here, () => true);
    const created = blocks.created(index);
    const staying = created.reduce((list, each) => withStaying(list, each, owner), here.staying);
    const after = { ...moved(here, { at: index * STEPS + GOES_ON }), staying };
    if (plays) return record(after);
    if (instruction.kind === "startTimer") {
      const own = positiveConstantDuration(instruction.duration, instruction.unit) ? [] : created;
      letIn(after, (each) => own.includes(each.of) && (isWaiting(each.of) || each.owner === owner));
      if (own.length > 0 && isZero(instruction)) return;
    }
    if (instruction.kind !== "startTimer" && waits.mayStartBlockWithoutWaitingAt(index))
      letIn(after, (each) => each.of.byLine);
    follow(after, index, false);
  };

  /** The first instruction from `index` on that does more than go on at one other. */
  const known = new Int32Array(count).fill(-1);
  const onward = (from: number): number => {
    let index = from;
    for (let steps = 0; steps <= count; steps += 1) {
      const found = known[index]!;
      if (found >= 0) index = found;
      const out = found >= 0 ? [] : ways(index);
      const only = out.length === 1 ? out[0]! : null;
      if (
        only === null ||
        only.node === null ||
        !PLAIN_EDGES.has(only.edge) ||
        blocks.letsIn(index) ||
        flow.handlersOf(index).length > 0
      )
        break;
      index = only.node;
    }
    known[from] = index;
    return index;
  };

  record({
    running: [
      {
        file: 0,
        entry: 0,
        at: plan.files[0]!.startInstruction * STEPS,
        resumes: [],
        block: null,
        by: NO_BLOCK,
      },
    ],
    staying: [],
    due: [],
  });
  for (let next = 0; next < work.length; next += 1) {
    if (budget <= 0) return null;
    advance(work[next]!);
  }
  return budget <= 0 ? null : { uncalled, left, visited };
}

/** What the places of one walk may cost, by what each holds: enough for a session of some tens of blocks and files. */
const BUDGET = 20_000;
const BUDGET_PER_INSTRUCTION = 12;

/** The edges of an instruction that only goes on. */
const PLAIN_EDGES: ReadonlySet<string> = new Set<FlowEdge["kind"]>([
  "next",
  "jump",
  "break",
  "continue",
]);

const alike = (
  one: { readonly of: Created; readonly owner: number },
  other: { readonly of: Created; readonly owner: number },
): boolean => one.of === other.of && one.owner === other.owner;

const isZero = ({ duration }: { readonly duration: ExpressionPlan }): boolean =>
  (duration.kind === "duration" && duration.milliseconds === 0) ||
  (duration.kind === "literal" && duration.value === 0);

function withStaying(staying: readonly Staying[], of: Created, owner: number): readonly Staying[] {
  // One that stands for all blocks that only wait needs no entry where it outlives that.
  const added = { of, owner: isWaiting(of) && of.outlive ? LEFT_ENTRY : owner, more: false };
  const same = staying.findIndex((each) => alike(each, added));
  if (same < 0) return [...staying, added];
  if (staying[same]!.more || of.again) return staying;
  return withOne(staying, same, { more: true });
}

const withOne = (staying: readonly Staying[], at: number, change: Partial<Staying>): Staying[] =>
  staying.map((each, index) => (index === at ? { ...each, ...change } : each));

/** The place without what goes when the file entries `left` are left. */
function without(place: Place, left: readonly number[]): Place {
  const stays = ({ of, owner }: { readonly of: Created; readonly owner: number }): boolean =>
    of.outlive || !left.includes(owner);
  return { ...place, staying: place.staying.filter(stays), due: place.due.filter(stays) };
}

/** The place with what stays alone of an entry that was left as one with the others like it, whatever entry that was. */
function settled(place: Place): Place {
  const { running, staying, due } = place;
  if (!staying.some(({ of }) => of.outlive) && !due.some(({ of }) => of.outlive)) return place;
  const known = new Map<number, number>();
  for (const { owner } of [...staying, ...due]) known.set(owner, (known.get(owner) ?? 0) + 1);
  for (const { entry, block } of running) known.set(block?.owner ?? entry, 2);
  const alone = (owner: number): boolean => owner !== LEFT_ENTRY && known.get(owner) === 1;
  if (![...staying, ...due].some(({ owner }) => alone(owner))) return place;
  const merged: Staying[] = [];
  for (const each of staying) {
    const one = alone(each.owner) ? { ...each, owner: LEFT_ENTRY } : each;
    const same = merged.findIndex((other) => alike(other, one));
    if (same < 0) merged.push(one);
    else merged[same] = { ...one, more: true };
  }
  const queue: Due[] = [];
  for (const each of due) {
    const one = alone(each.owner) ? { ...each, owner: LEFT_ENTRY } : each;
    const same = queue.findIndex((other) => alike(other, one) && other.start === one.start);
    if (same < 0) queue.push(one);
    else queue[same] = { ...queue[same]!, more: true };
  }
  return { running, staying: merged, due: queue };
}

/** The place as text, with its file entries numbered in the order in which they stand there. */
function keyOf({ running, staying, due }: Place): string {
  const names = new Map<number, number>([[LEFT_ENTRY, LEFT_ENTRY]]);
  const name = (entry: number): number => {
    let known = names.get(entry);
    if (known === undefined) names.set(entry, (known = names.size));
    return known;
  };
  const of = ({ creator, starts, again, outlive, button, byLine }: Created): string =>
    creator < 0
      ? `w${[again, outlive, button, byLine].map(Number).join("")}`
      : `${creator}.${starts[0]!}`;
  const parts = running.map(
    ({ entry, at, resumes, block, by }) =>
      `${block === null ? name(entry) : `${of(block.of)}@${name(block.owner)}`}${by === NO_BLOCK ? "" : "b"},${at},${resumes.join(".")}`,
  );
  const waiting = due.map(
    (each) => `${of(each.of)}.${each.start}@${name(each.owner)}${each.more ? "+" : ""}`,
  );
  const stay = [...staying]
    .sort((one, other) => (names.get(one.owner) ?? 1e9) - (names.get(other.owner) ?? 1e9))
    .map((each) => `${of(each.of)}@${name(each.owner)}${each.more ? "+" : ""}`)
    .sort();
  return `${parts.join(";")}|${waiting.join(";")}|${stay.join(";")}`;
}
