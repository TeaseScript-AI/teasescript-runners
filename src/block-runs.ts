import type { FlowEdge, PlanControlFlow } from "./plan/control-flow.js";
import { solveBackward, solveForward } from "./plan/dataflow.js";
import { expressionPlanChildren } from "./plan/expression-children.js";
import { instructionExpressions } from "./plan/instruction-expressions.js";
import { callsFunction } from "./plan/instruction-roles.js";
import type { ExpressionPlan, Instruction } from "./plan/model.js";
import { callMayStartBlock, positiveConstantDuration, type PlanWaits } from "./plan/waits.js";

/*
 * Where the timer, media, and button blocks of a project may run, for the checks of `reachability.ts`: `walk` follows
 * the plan's ways from one place where the session may stand to the next. Where that is too much work, or the plan
 * holds a form that `FORMS` does not admit, `estimate` answers, by what each file, function and block may do, and finds
 * more that may happen. A block may come due wherever the code waits.
 */

interface BlockWays {
  readonly flow: PlanControlFlow;
  readonly waits: PlanWaits;
  /** The ways on from an instruction that can run, `node: null` for one that leaves the plan's code. */
  readonly ways: (
    index: number,
  ) => readonly { readonly node: number | null; readonly edge: FlowEdge["kind"] }[];
  /** The files that the `goto` or `call` at `index` may start, else none: one list for the jumps that share it. */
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
    walked === undefined ? (walked = isAdmitted(graph) ? walk(graph, blocks) : null) : walked;
  const leaves = (index: number, uncalled: boolean): boolean => {
    if (!leaving) return false;
    const found = walkOnce();
    // Where the walk did not come, as in a file that nothing starts, each place that lets a block in counts.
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

/**
 * The forms for which `walk` answers. A plan that holds any other gets the estimate, for all its answers (#9471). Each
 * kind of instruction has its row, so that a new one does not compile without: `true` where it is admitted as it
 * stands, `false` where not, and a word where `isAdmitted` looks further. As they stand come the waits that the walk was
 * tested with, and what neither waits nor starts, stops or replaces a timer or media.
 */
const FORMS = {
  declareGlobal: true,
  declareSpeaker: true,
  setDefaultSpeaker: true,
  copyPlayerProfile: true,
  enterScope: true,
  leaveScope: true,
  declareBinding: true,
  prepareReference: true,
  validateAssignmentTarget: true,
  assign: true,
  validateCallReceiver: true,
  evaluate: "control",
  storeTemporary: true,
  jumpIfFalse: true,
  jump: true,
  loopStart: true,
  loopControl: true,
  prepareSaySpeaker: true,
  prepareSayContextualSpeaker: true,
  prepareSayText: true,
  prepareInteractionSpeaker: true,
  clearTemporary: true,
  clearTemporaries: true,
  callFunction: true,
  bindSuppliedParameter: true,
  beginFunctionDefaults: true,
  prepareParameterDefault: true,
  bindDefaultParameter: true,
  enterFunctionBody: true,
  returnValue: true,
  returnVoid: true,
  say: true,
  wait: true,
  interaction: true,
  startTimer: true,
  showPermanentButton: true,
  playMedia: "once",
  showImage: true,
  stopAudio: "alone",
  showCamera: true,
  hideCamera: true,
  storageWrite: false,
  capture: false,
  fileStore: false,
  lock: false,
  goto: true,
  transfer: true,
  end: true,
  exit: true,
} as const satisfies {
  readonly [K in Instruction["kind"]]: boolean | "control" | "once" | "alone";
};

/** The same for what an instruction reads: each kind only gives a value, but for a call that controls a handle. */
const READS = {
  literal: true,
  regex: true,
  duration: true,
  calendarDuration: true,
  identifier: true,
  debugMode: true,
  playerProfileField: true,
  temporary: true,
  preparedReference: true,
  list: true,
  set: true,
  object: true,
  dict: true,
  group: true,
  template: true,
  property: true,
  index: true,
  call: "control",
  unary: true,
  unit: true,
  angleUnit: true,
  typeTest: true,
  binary: true,
  range: true,
  storageLoad: true,
  tagQuery: true,
} as const satisfies { readonly [K in ExpressionPlan["kind"]]: boolean | "control" };

/** Whether the plan holds only forms that `FORMS` and `READS` admit. */
function isAdmitted(graph: BlockWays): boolean {
  const { flow, waits } = graph;
  const { instructions } = flow.plan;
  let once: ((index: number) => boolean) | undefined;
  return instructions.every((instruction, index) => {
    const reads = [...instructionExpressions(instruction)];
    switch (FORMS[instruction.kind]) {
      case true:
        break;
      case false:
        return false;
      case "control":
        // `t.pause()` as a statement of its own: only what it reads in turn is left to look at.
        if (reads.length === 1 && callMayStartBlock(reads[0]!))
          reads.push(...expressionPlanChildren(reads.pop()!));
        break;
      case "once":
        // Two plays of one line may be there at once, and only the new one waits for its load.
        if (flow.handlersOf(index).length > 0 && !(once ??= runsOnce(graph))(index)) return false;
        break;
      case "alone":
        // It may end several media, whose blocks then come due at one line.
        if (waits.mayStartBlockWithoutWaitingAt(index)) return false;
        break;
    }
    for (let read = reads.pop(); read !== undefined; read = reads.pop()) {
      const row = READS[read.kind];
      if (row === "control" ? callMayStartBlock(read) : !row) return false;
      // One at a time: a list may have more elements than a call takes arguments.
      for (const child of expressionPlanChildren(read)) reads.push(child);
    }
    return true;
  });
}

/**
 * Whether an instruction runs at most once for each time its file does: it stands in no function, nor where a loop or a
 * `goto` leads back over it, and only in blocks of which the same holds and that themselves come once.
 */
function runsOnce({ flow, ways }: BlockWays): (index: number) => boolean {
  const { instructions } = flow.plan;
  const makers = new Map<number, number>();
  /** The function or block that an instruction stands in, or else its file, below zero. */
  const regionOf = (index: number): number => flow.functionOf(index)?.id ?? -1 - flow.fileOf(index);
  const firstLabels = new Map<number, number>();
  // How many ways lead back to each instruction, less those that start before it.
  const loops = new Int32Array(instructions.length + 1);
  instructions.forEach((_, index) => {
    for (const handler of flow.handlersOf(index)) makers.set(handler, index);
    for (const { node, edge } of ways(index)) {
      if (node === null) continue;
      const region = regionOf(node);
      if (edge === "goto" && region !== regionOf(index)) {
        // A function or block may go there from any place after it.
        firstLabels.set(region, Math.min(node, firstLabels.get(region) ?? node));
      } else if (
        node <= index &&
        (edge === "goto" || !(edge === "call" || LEAVING_EDGES.has(edge)))
      ) {
        loops[node]! += 1;
        loops[index + 1]! -= 1;
      }
    }
  });
  for (let index = 1; index < loops.length; index += 1) loops[index]! += loops[index - 1]!;
  /** By function or block, whether it is a block that comes once. */
  const known = new Map<number, boolean>();
  return (from) => {
    const passed: number[] = [];
    let answer: boolean | undefined;
    for (let index = from; answer === undefined;) {
      const block = flow.functionOf(index)?.id;
      if (loops[index]! > 0 || index >= (firstLabels.get(regionOf(index)) ?? Infinity))
        answer = false;
      else if (block === undefined) answer = true;
      else if (known.has(block)) answer = known.get(block)!;
      else {
        passed.push(block);
        const maker = makers.get(block);
        const by = maker === undefined ? undefined : instructions[maker]!;
        if (
          (by?.kind === "startTimer" && !by.repeat) ||
          (by?.kind === "playMedia" &&
            by.repeat.kind === "once" &&
            by.destinationTemporary === null)
        )
          index = maker!;
        else answer = false;
      }
    }
    for (const block of passed) known.set(block, answer);
    return answer;
  };
}

/** What the code of a block or function may do, with the functions it calls. */
interface Doing {
  /** Whether it may do more than wait and return: leave the code it interrupts, start a file, or create a block. */
  readonly acts: boolean;
  /** Whether another block may come due while it runs. */
  readonly letsIn: boolean;
}

/** One block of an instruction: what a timer or button has, or a cue or finish block of a media. */
interface Block {
  /** Where its code starts: an instruction, or `WAITING`. */
  readonly start: number;
  /** Where a cue stands, `length` as written out, else `null`; `null` for a timer's and a button's block. */
  readonly point: {
    readonly kind: "at" | "beforeEnd" | "finish";
    readonly length: number | null;
  } | null;
}

/** The blocks that one instruction creates: a media's in source order, the finish last. */
interface Created {
  readonly id: string;
  /** The instruction, or `NO_BLOCK` for the stand-in of those that only wait. */
  readonly creator: number;
  readonly blocks: readonly Block[];
  /** Whether the first cues may lie before the part that plays. */
  readonly startsLate: boolean;
  /** Whether the media may finish in the middle of a pass, as one that repeats for a duration. */
  readonly stopsShort: boolean;
  /** Whether they may come due again and again. */
  readonly again: boolean;
  /** Whether they stay once the file entry that created them is left (V30 §27, §28). */
  readonly outlive: boolean;
  /** A button takes no click while its block waits to run or runs. */
  readonly button: boolean;
  /** Whether a line may make them due without a wait: through a timer's handle, or for a media. */
  readonly byLine: boolean;
}

/** The start of a block that only waits and returns. */
const WAITING = -1;

/** The blocks of a plan, by the instructions that create them. */
class Blocks {
  readonly #doing: ReadonlyMap<number, Doing>;
  readonly #created = new Map<number, Created | null>();
  readonly #waiting = new Map<string, Created>();

  public constructor(private readonly graph: BlockWays) {
    this.#doing = this.#doings();
  }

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

  /** What the block or function does; one that no block runs is not asked for. */
  public doing(id: number): Doing {
    return this.#doing.get(id) ?? NOTHING;
  }

  /** Reads the code that the blocks run once, and then passes on what each function does to those that call it. */
  #doings(): ReadonlyMap<number, Doing> {
    const { flow, ways } = this.graph;
    const { functions } = flow.plan;
    const nodeOf = new Map(functions.map(({ id }, node) => [id, node]));
    const own: Doing[] = functions.map(() => NOTHING);
    const calls: number[][] = functions.map(() => []);
    const seen = new Set<number>();
    const work = functions
      .filter(({ handler }) => handler !== null)
      .map((each) => each.entryInstruction);
    for (let index = work.pop(); index !== undefined; index = work.pop()) {
      if (seen.has(index)) continue;
      seen.add(index);
      const node = nodeOf.get(flow.functionOf(index)!.id)!;
      const out = ways(index);
      own[node] = joinDoings(own[node]!, {
        acts: flow.handlersOf(index).length > 0 || out.some(({ edge }) => LEAVING_EDGES.has(edge)),
        letsIn: this.letsIn(index) || this.callsFile(index),
      });
      for (const { node: next, edge } of out) {
        if (next === null || LEAVING_EDGES.has(edge)) continue;
        if (edge === "call") calls[node]!.push(nodeOf.get(flow.functionOf(next)!.id)!);
        work.push(next);
      }
    }
    const solved = solveBackward<Doing, "calls" | "own">({
      nodeCount: functions.length,
      successors: (node) => [
        { node: null, edge: "own" },
        ...calls[node]!.map((called) => ({ node: called, edge: "calls" as const })),
      ],
      join: joinDoings,
      equals: (one, other) => one.acts === other.acts && one.letsIn === other.letsIn,
      transfer: (node, edge, state) => (edge === "own" ? own[node]! : state),
    });
    return new Map(functions.map(({ id }, node) => [id, solved[node] ?? NOTHING]));
  }

  /** What the instruction creates, without the blocks that run and return at once, which change nothing here. */
  public created(index: number): Created | null {
    let created = this.#created.get(index);
    if (created === undefined) this.#created.set(index, (created = this.#createdAt(index)));
    return created;
  }

  #createdAt(index: number): Created | null {
    const instruction = this.graph.flow.plan.instructions[index]!;
    if (!("captures" in instruction)) return null;
    const media = instruction.kind === "playMedia";
    const blocks = this.graph.flow.handlersOf(index).flatMap((block, at): Block[] => {
      const { acts, letsIn } = this.doing(block);
      const entry = this.graph.flow.functionById(block)?.entryInstruction;
      if (entry === undefined || (!acts && !letsIn)) return [];
      const cue = media ? instruction.cues[at] : undefined;
      const length = cue?.offset.kind === "duration" ? cue.offset.milliseconds : null;
      const point = media ? { kind: cue?.kind ?? ("finish" as const), length } : null;
      return [{ start: acts ? entry : WAITING, point }];
    });
    if (blocks.length === 0) return null;
    const facts = {
      // A script that keeps the handle of a media may seek it back.
      again: media
        ? instruction.repeat.kind !== "once" || instruction.destinationTemporary !== null
        : instruction.kind === "startTimer" && instruction.repeat,
      outlive: this.outlive(index),
      button: instruction.kind === "showPermanentButton",
      byLine:
        media || (instruction.kind === "startTimer" && instruction.destinationTemporary !== null),
    };
    if (blocks.every(({ start }) => start === WAITING))
      return this.#waitingFor({ ...facts, again: facts.again || blocks.length > 1 });
    const startsLate = media && instruction.startAt !== null;
    const stopsShort = media && instruction.repeat.kind === "value";
    return { id: String(index), creator: index, blocks, startsLate, stopsShort, ...facts };
  }

  /** The one that stands for all blocks that only wait and return, by when they come due and how long they stay. */
  #waitingFor(facts: Pick<Created, "again" | "outlive" | "button" | "byLine">): Created {
    const id = `w${[facts.again, facts.outlive, facts.button, facts.byLine].map(Number).join("")}`;
    let waiting = this.#waiting.get(id);
    if (waiting === undefined) {
      const blocks = [{ start: WAITING, point: null }];
      waiting = { id, creator: NO_BLOCK, blocks, startsLate: false, stopsShort: false, ...facts };
      this.#waiting.set(id, waiting);
    }
    return waiting;
  }
}

const NOTHING: Doing = { acts: false, letsIn: false };

const joinDoings = (one: Doing, other: Doing): Doing => ({
  acts: one.acts || other.acts,
  letsIn: one.letsIn || other.letsIn,
});

/** The blocks that may come due together, and those that may still come after them, both by their place in the list. */
interface Point {
  readonly now: readonly number[];
  readonly later: readonly number[];
}

/**
 * Each set of `left` that may come due next, in source order (V30 §22). Cues of one kind with equal written lengths come
 * together, others may. Unless the media plays a part `again`, a shorter `at` or a longer `beforeEnd` comes first or
 * never. The finish comes at the end, or anywhere where the media `stopsShort`. `spend` pays before each set is made.
 */
export function* pointsOf(
  of: Pick<Created, "blocks" | "again" | "startsLate" | "stopsShort">,
  left: readonly number[],
  spend: (cost: number) => void,
): Iterable<Point> {
  spend(left.length);
  const cues = left.map((at) => ({ at, point: of.blocks[at]!.point }));
  if (cues[0]!.point === null) return yield { now: left, later: of.again ? left : [] };
  const lengths = (kind: "at" | "beforeEnd"): number[] => [
    ...new Set(
      cues.flatMap(({ point }) =>
        point!.kind === kind && point!.length !== null ? [point!.length] : [],
      ),
    ),
  ];
  const all = lengths("at");
  const starts =
    of.again || of.startsLate || all.length === 0
      ? all
      : [all.reduce((one, other) => Math.min(one, other))];
  const ends = lengths("beforeEnd");
  const unknown = cues.filter(({ point }) => point!.kind !== "finish" && point!.length === null);
  const finish = cues.find(({ point }) => point!.kind === "finish")?.at;
  for (const start of [null, ...starts])
    for (const end of [null, ...ends]) {
      const taken = new Set<number>();
      // A finish at the end comes with the cues there, and those come without it where another pass follows.
      const finishing =
        finish === undefined || (!of.stopsShort && end !== 0 && ends.includes(0))
          ? [false]
          : end === 0 && !of.again
            ? [true]
            : [false, true];
      // Counts through the subsets of `unknown`, as a binary number does.
      for (let more = true; more;) {
        for (const finishes of finishing) {
          spend(cues.length);
          const comes = ({ at, point }: (typeof cues)[number]): boolean =>
            point!.kind === "finish"
              ? finishes
              : point!.length === null
                ? taken.has(at)
                : point!.length === (point!.kind === "at" ? start : end);
          const stays = ({ at, point }: (typeof cues)[number]): boolean =>
            point!.kind === "finish" ||
            (end !== 0 &&
              (point!.length === null
                ? !taken.has(at)
                : point!.kind === "at"
                  ? start === null || point!.length > start
                  : end === null || point!.length < end));
          const now = cues.filter(comes).map(({ at }) => at);
          if (now.length > 0)
            yield {
              now,
              later: of.again ? left : finishes ? [] : cues.filter(stays).map(({ at }) => at),
            };
        }
        spend(unknown.length);
        const next = unknown.findIndex(({ at }) => !taken.has(at));
        more = next >= 0;
        for (const { at } of unknown.slice(0, Math.max(next, 0))) taken.delete(at);
        if (more) taken.add(unknown[next]!.at);
      }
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
  readonly left: boolean;
  /** What led to it without a call (see `BlockRuns.uncalled`). */
  readonly by: number;
}

/**
 * The `end`s that may fail, by what each file, function and block may do. One may run with no call waiting in the code
 * of a file, or in a function, that may run at the bottom: `main.tease`, what a `goto` there leads to, and what a block
 * of such an entry, or one that stays after its entry, goes on in. And in such a block, if it can start while the file
 * at the bottom runs: at a wait there, or behind another block.
 */
function estimate({ flow, ways, files }: BlockWays, blocks: Blocks): ReadonlyMap<number, number> {
  const { plan } = flow;
  const regionOf = new Map(plan.functions.map(({ id }, at) => [id, plan.files.length + at]));
  // The nodes: the files, then the functions and blocks, then the lists of files that several jumps share.
  const lists = new Map<readonly number[], number>();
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
    const targets = files(index);
    if (targets.length > 0) {
      const known = targets.length === 1 ? targets[0]! : lists.get(targets);
      const node = known ?? plan.files.length + plan.functions.length + lists.size;
      if (known === undefined) {
        lists.set(targets, node);
        links.set(
          node,
          targets.map((file) => ({ node: file, edge: "runs", by: NO_BLOCK })),
        );
      }
      if (known === undefined || targets.length === 1)
        for (const file of targets) reach(plan.files[file]!.entryInstruction);
      link(node, calls ? "calls" : "goes", computed ? index : NO_BLOCK);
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
      nodeCount: plan.files.length + plan.functions.length + lists.size,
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

/** A way between the regions of `estimate`: code that runs for the same entry, a block that `by` creates, or a file. */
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
  /** Which of them, by their place in the list. */
  readonly left: readonly number[];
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
  /** Where the functions that run return to, and last, where a file that it calls does. */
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
 * outlives it. A block that waits behind another may never start, whatever withdraws it: code, a player or the host. A
 * call of the running file fails, so nothing follows it. Blocks alike are one with `more`, so that a loop comes back to
 * a place that is known. `null` where the places cost more than `BUDGET`.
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
  /** Pays for the cells that a step from one place to the next copies or reads. */
  const spend = (cost: number): void => {
    budget -= cost;
    if (budget < 0) throw new CutOff();
  };
  let fresh = 1;

  const record = (place: Place): void => {
    spend(widthOf(place));
    const next = settled(place);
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
      for (let at = 0; at <= rest.length; at += 1) {
        spend(rest.length + 1);
        record({ ...place, running, due: [...rest.slice(0, at), first, ...rest.slice(at)] });
      }
  };
  /**
   * Whether only the end of their file entry or of the session withdraws the blocks of a group that is due: with no
   * handle no code stops a timer, nor media that has ended, which `stopAudio`, new media and a failure leave (V30 §22).
   */
  const isKept = (of: Created, { now }: Point): boolean => {
    const maker = plan.instructions[of.creator];
    if (maker?.kind === "startTimer") return maker.destinationTemporary === null;
    if (maker?.kind !== "playMedia" || maker.destinationTemporary !== null) return false;
    const playsOnce = maker.repeat.kind === "once";
    return now.some((at) => {
      const point = of.blocks[at]!.point!;
      return (
        point.kind === "finish" || (playsOnce && point.kind === "beforeEnd" && point.length === 0)
      );
    });
  };
  /**
   * The group, and each shorter one that may be left of it when its turn comes. What withdraws a block takes all that
   * still wait of its timer, media or button, so those that start are the first ones. Where no block runs, the first
   * starts at once.
   */
  function* leftOf(place: Place, of: Created, group: Point): Iterable<Point> {
    const { now, later } = group;
    spend(place.running.length + now.length);
    yield group;
    const sure = place.running.some(({ block }) => block !== null) ? 0 : 1;
    if (sure === now.length || isKept(of, group)) return;
    for (let length = sure; length < now.length; length += 1) {
      spend(now.length);
      yield { now: now.slice(0, length), later };
    }
  }
  /** Lets in each block that stays and `starts` allows, at every point at which it may come due. */
  const letIn = (place: Place, starts: (staying: Staying) => boolean): void => {
    spend(place.staying.length);
    place.staying.forEach((one, at) => {
      if (!starts(one)) return;
      const { of, owner, left: before, more } = one;
      for (const group of pointsOf(of, before, spend))
        for (const { now, later } of leftOf(place, of, group)) {
          spend(widthOf(place) + now.length * (place.due.length + now.length));
          const due = [...place.due];
          for (const block of now) {
            const { start } = of.blocks[block]!;
            const same = due.findIndex((each) => alike(each, one) && each.start === start);
            if (same < 0) due.push({ of, start, owner, more: false });
            else due[same] = { ...due[same]!, more: true };
          }
          const others = place.staying.filter((_, index) => index !== at);
          const kept =
            later.length === 0 ? others : withStaying(others, { ...one, left: later, more: false });
          goOn({ ...place, staying: of.again ? place.staying : kept, due });
          if (more && !of.again) goOn({ ...place, staying: withStaying(kept, one), due });
        }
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
      staying: of.button ? withStaying(place.staying, stayingOf(of, owner)) : place.staying,
    };
  };
  const moved = (place: Place, change: Partial<Running>): Place => ({
    ...place,
    running: [...place.running.slice(0, -1), { ...place.running.at(-1)!, ...change }],
  });
  /** The code that runs goes on where the function or file that it called last returns to. */
  const returned = (place: Place): Place => {
    const { resumes } = place.running.at(-1)!;
    return moved(place, { at: resumes.at(-1)! * STEPS, resumes: resumes.slice(0, -1) });
  };

  /** Into the files that the instruction may start; a `call` of one goes on at `back`. */
  const enter = (place: Place, index: number, computed: boolean, back: number | null): void => {
    const top = place.running.at(-1)!;
    const inBlock = top.block !== null;
    for (const file of files(index)) {
      spend(widthOf(place));
      const start = plan.files[file]!.entryInstruction * STEPS;
      const entry = fresh++;
      if (back !== null) {
        if (file === top.file) stops(place.running);
        else {
          const { running } = moved(place, {
            at: index * STEPS + CALLED_BACK,
            resumes: [...top.resumes, back],
          });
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

  const follow = (place: Place, index: number): void => {
    const top = place.running.at(-1)!;
    const inBlock = top.block !== null;
    const out = ways(index);
    spend(out.length);
    let entered = false;
    for (const { node, edge } of out) {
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
          if (top.resumes.length > 0) goOn(returned(place));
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
          if (!entered) {
            const back = out.findLast((way) => way.edge === "resume")?.node ?? null;
            enter(place, index, edge === "computed", back);
          }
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
    if (step === CALLED_BACK) return goOn(returned(place));
    const here = moved(place, { at: index * STEPS + step });
    const instruction = plan.instructions[index]!;
    const owner = block?.owner ?? here.running.at(-1)!.entry;
    const plays = instruction.kind === "playMedia";
    const created = blocks.created(index);
    if (step === GOES_ON) {
      // A play waits for its load, before its own blocks can come due, and without `async` for its end.
      if (plays) {
        const own = ({ of, owner: entry }: Staying): boolean =>
          isWaiting(of) ? !of.again && of === created : of.creator === index && entry === owner;
        letIn(here, (each) => !instruction.async || each.more || !own(each));
        // The media that was waited for has ended, so what has not come does not come any more.
        const ended = instruction.async ? [] : here.staying.filter(own);
        if (ended.length === 1 && !ended[0]!.more) {
          const staying = here.staying.filter((each) => each !== ended[0]);
          return follow({ ...here, staying }, index);
        }
      }
      return follow(here, index);
    }
    if (waits.waitsAt(index) && !plays) letIn(here, () => true);
    const staying =
      created === null ? here.staying : withStaying(here.staying, stayingOf(created, owner));
    const after = { ...moved(here, { at: index * STEPS + GOES_ON }), staying };
    if (plays) return record(after);
    if (instruction.kind === "startTimer") {
      const due =
        created !== null && !positiveConstantDuration(instruction.duration, instruction.unit);
      if (due)
        letIn(after, (each) => each.of === created && (isWaiting(created) || each.owner === owner));
      if (due && isZero(instruction)) return;
    }
    if (instruction.kind !== "startTimer" && waits.mayStartBlockWithoutWaitingAt(index))
      letIn(after, (each) => each.of.byLine);
    follow(after, index);
  };

  /** The first instruction from `index` on that does more than go on at one other. */
  const known = new Int32Array(count).fill(-1);
  const onward = (from: number): number => {
    const passed: number[] = [];
    let index = from;
    while (known[index]! < 0) {
      // A loop of such instructions ends where it began.
      known[index] = index;
      passed.push(index);
      const out = ways(index);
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
    const last = known[index]!;
    for (const each of passed) known[each] = last;
    return last;
  };

  try {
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
    for (let next = 0; next < work.length; next += 1) advance(work[next]!);
  } catch (error) {
    if (error instanceof CutOff) return null;
    throw error;
  }
  return { uncalled, left, visited };
}

/** Ends a walk that costs too much, so that the estimate answers. */
class CutOff extends Error {}

/** What a place holds, which each step over it copies or reads. */
const widthOf = ({ running, staying, due }: Place): number =>
  running.reduce((sum, { resumes }) => sum + 1 + resumes.length, 1) +
  staying.reduce((sum, { left }) => sum + 1 + left.length, 0) +
  due.length;

/** What one walk may cost, by the cells it copies and the sets it tries: enough for some tens of blocks and files. */
const BUDGET = 30_000;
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

/** Blocks that the file entry `owner` just created. Those that only wait need no entry where they outlive it. */
const stayingOf = (of: Created, owner: number): Staying => ({
  of,
  owner: isWaiting(of) && of.outlive ? LEFT_ENTRY : owner,
  left: [...of.blocks.keys()],
  more: false,
});

function withStaying(staying: readonly Staying[], added: Staying): readonly Staying[] {
  const left = added.left.join();
  const same = staying.findIndex((each) => alike(each, added) && each.left.join() === left);
  if (same < 0) return [...staying, added];
  if (staying[same]!.more || added.of.again) return staying;
  return staying.map((each, at) => (at === same ? { ...each, more: true } : each));
}

/** The place without what goes when the file entries `left` are left. */
function without(place: Place, left: readonly number[]): Place {
  const gone = new Set(left);
  const stays = ({ of, owner }: { readonly of: Created; readonly owner: number }): boolean =>
    of.outlive || !gone.has(owner);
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
  /** `list` with those that stand alone as one with those before them that `key` calls the same. */
  const merge = <T extends Staying | Due>(list: readonly T[], key: (each: T) => string): T[] => {
    const merged: T[] = [];
    const places = new Map<string, number>();
    for (const each of list) {
      const one = alone(each.owner) ? { ...each, owner: LEFT_ENTRY } : each;
      const name = `${one.of.id}@${one.owner} ${key(one)}`;
      const same = places.get(name);
      if (same === undefined) places.set(name, merged.push(one) - 1);
      else merged[same] = { ...merged[same]!, more: true };
    }
    return merged;
  };
  return {
    running,
    staying: merge(staying, ({ left }) => left.join()),
    due: merge(due, ({ start }) => String(start)),
  };
}

/** The place as text, with its file entries numbered in the order in which they stand there. */
function keyOf({ running, staying, due }: Place): string {
  const names = new Map<number, number>([[LEFT_ENTRY, LEFT_ENTRY]]);
  const name = (entry: number): number => {
    let known = names.get(entry);
    if (known === undefined) names.set(entry, (known = names.size));
    return known;
  };
  const parts = running.map(
    ({ entry, at, resumes, block, by }) =>
      `${block === null ? name(entry) : `${block.of.id}@${name(block.owner)}`}${by === NO_BLOCK ? "" : "b"},${at},${resumes.join(".")}`,
  );
  const waiting = due.map(
    (each) => `${each.of.id}.${each.start}@${name(each.owner)}${each.more ? "+" : ""}`,
  );
  const stay = [...staying]
    .sort((one, other) => (names.get(one.owner) ?? 1e9) - (names.get(other.owner) ?? 1e9))
    .map((each) => `${each.of.id}/${each.left.join()}@${name(each.owner)}${each.more ? "+" : ""}`)
    .sort();
  return `${parts.join(";")}|${waiting.join(";")}|${stay.join(";")}`;
}
