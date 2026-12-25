import type { PlaceId } from "../../graph.js";
import { CapReached, type WorkLedger } from "../budget.js";
import { writtenOf } from "../contract.js";
import type { DefinitionIndex } from "../definitions.js";
import type { Callable, FlowNode, FlowRegion } from "../flow-graph/model.js";
import { kindBits, NULL, WHOLE } from "../narrowing/kind-bits.js";
import type { CoreProgram } from "../program.js";
import { Retained } from "../retained/retained.js";
import { type Evaluation, Expressions, type Here } from "./expressions.js";
import { find, type Tree } from "./maps.js";
import { type Change, type Entering, Script, type Test } from "./script.js";
import { below, changed, chosenBefore, placed } from "./steps.js";
import { typeValue } from "./types.js";
import {
  ASKS,
  COLLECTIONS,
  OBJECT,
  SUMMED,
  UNMET,
  type Value,
  Values,
  namedKinds,
  namedBare,
} from "./values.js";
import { WorkQueue } from "./work-queue.js";

/*
 * One forward walk over the flow graph: what each variable may hold at each node. Ways join, loops and calls repeat until
 * nothing changes, a call takes over what its callee changed, and where the script stops the blocks set by then may have
 * run (V30 §13). The table's README says what the walk answers and where it does not know.
 */

type Variables = Tree<Value> | null;

/** What holds on a way. A variable missing from `variables` is one of which nothing is known at this moment. */
interface State {
  readonly variables: Variables;
  /** The blocks set by then, by their regions. */
  readonly blocks: Variables;
  /**
   * Element tests grouped by variable, then by path within it. A test is unknown after a possible write
   * and missing where some way tested nothing (V30 §13).
   */
  readonly shown: Variables;
}

/** A variable or a part that a path goes through, by the expression that names it so far, with what it held. */
export interface Owner {
  readonly path: PlaceId;
  readonly value: Value;
}

/** A change with its path as the script resolved it. */
interface Resolved extends Change {
  /** It may land where the path led before, and leave the variable as it is. */
  readonly elsewhere?: true;
}

/** What arrives at a node: apart, what holds where the condition that ends before it is true and where it is false. */
interface Ways {
  readonly yes: State | null;
  readonly no: State | null;
}

/**
 * How often a node or the blocks' changes take a changed state, and how often a node is asked again for a value it reads
 * elsewhere, before what still changes counts as not known: a change that comes round once more for each variable or
 * property of a ring ends here.
 */
const PATIENCE = 24;
/** As deep as `#ending` lets every value be, itself the first level (`Values.cut`), however late it comes to its place. */
const KEPT = 5;
/** How often a function may have been entered another way for a call to wait until it is left again (`#enter`). */
const WAITS = 3;
const NOWHERE: State = { variables: null, blocks: null, shown: null };
const PARTS = COLLECTIONS | OBJECT;
/** What an element's owner may be, for a change of the element to be seen as one of the variable. */
const HOLDERS = PARTS | NULL;

/** What the walk found. */
export interface Found {
  /** What each expression gives where it stands, but for those no way leads to. */
  readonly seen: ReadonlyMap<PlaceId, Value>;
  /** What each variable, parameter and result ever took, or its written type. */
  readonly took: ReadonlyMap<PlaceId, Value>;
  /** The number a value's parts have a property's name by. */
  readonly names: ReadonlyMap<string, number>;
  /** What each expression gives, also where no way leads (TRIAL): for a default that every call replaces. */
  readonly stood: ReadonlyMap<PlaceId, Value>;
  /**
   * What each owner on a path held once the path was used, where code ran since it was named (V30 §5): by the path that is
   * read or called on, and by the part that is stored into. A step that was there may be gone then.
   */
  readonly later: ReadonlyMap<PlaceId, readonly Owner[]>;
  /** What was ever stored in each place, also in one with a written type. */
  readonly stored: ReadonlyMap<PlaceId, Value>;
  /** Whether a way leads to a node (TRIAL): none does to what stands behind a call that always ends the script. */
  readonly came: (node: FlowNode) => boolean;
  /** Whether a value passes the tests before a node (TRIAL): code behind `else` has none where the test holds for each. */
  readonly passes: (node: FlowNode) => boolean;
  /** What a variable holds where a node begins (TRIAL); `undefined` where that is not known, or no way leads there. */
  readonly heldAt: (node: FlowNode, place: PlaceId) => Value | undefined;
  /**
   * Whether a test of a variable stands anywhere, or a store into it where no way leads: what it holds where no way leads
   * is then more than is known there (ADR 0021 rule 1.10).
   */
  readonly mayBeLess: (place: PlaceId) => boolean;
  /** The places of the functions that hand a value on as it is, where it stands for such a call (TRIAL): they widen it. */
  readonly relayedBy: (value: PlaceId) => readonly PlaceId[];
  /** What a parameter or a result holds of a value: its written type, with the parts that leaves open (TRIAL). */
  readonly asWritten: (place: PlaceId, value: Value) => Value;
  /** What works values out, for the verdict on one call (TRIAL). */
  readonly values: Values;
  /** What an operation gives of operands that are known better once the walk has ended (TRIAL). */
  readonly again: (value: PlaceId) => Evaluation;
  /** The same walk once more, each value with the stores that brought it (`sources.ts`); `null` past `most` units. */
  readonly named: (naming: Naming, most: number, payer: WorkLedger) => Pick<Found, "seen" | "stored"> | null;
}

/** Names a value by the store that brings it to a place; the walk that every compile makes names none. */
export interface Naming {
  /** Replay the reads that need names, taking other operands from the completed table. */
  readonly replay?: {
    readonly reads: ReadonlySet<PlaceId>;
    readonly places: ReadonlySet<PlaceId>;
    readonly first: Pick<Found, "stood" | "stored">;
  };
  /** `value` as the expression `given` brings it to `place`; `null` for a place that starts without a value. */
  readonly stored: (value: Value, place: PlaceId, given: PlaceId | null) => Value;
}
const NAMELESS: Naming = { stored: (value) => value };

/**
 * Walks a program, once. `charge` counts what is asked of the table later too, for the attempt that asks it: what the walk
 * itself charges goes through `Values.charge`, never to the ledger of the program that it first ran for.
 */
export function walk(
  program: CoreProgram,
  definitions: DefinitionIndex,
  charge = (units = 1): void => program.work.charge("momentSteps", units),
): Found {
  let pays = charge;
  const values = new Values((units) => pays(units));
  const script = new Script(program, definitions, values);
  const walked = new Walk(program, definitions, values, script);
  // (#1072 R26: each captures the walk, which has ended, or its script or values. A question only fills their memos, alike
  // for every attempt. `named` hands `pays` back when it ends.)
  const kept = <T extends (...given: never[]) => unknown>(name: string, fn: T): T =>
    Retained.closure(`moments.found.${name}`, fn);
  return {
    ...walked.found(),
    values,
    again: kept("again", (value) => walked.again(value)),
    came: kept("came", (node) => walked.came(node)),
    passes: kept("passes", (node) => walked.passes(node)),
    heldAt: kept("heldAt", (node, place) => walked.heldAt(node, place)),
    mayBeLess: kept("mayBeLess", (place) => walked.mayBeLess(place)),
    relayedBy: kept("relayedBy", (value) => script.relayedBy(value)),
    asWritten: kept("asWritten", (place, value) => walked.asWritten(place, value)),
    named: kept("named", (naming, most, work) => {
      const end = work.finishing + most;
      pays = (units = 1) => {
        work.charge("momentSteps", units);
        if (work.finishing > end) throw new CapReached();
      };
      try {
        return work.apart(() => new Walk(program, definitions, values, script, naming).named());
      } catch (error) {
        if (error instanceof CapReached) return null;
        throw error;
      } finally {
        pays = charge;
      }
    }),
  };
}

class Walk {
  readonly #expressions: Expressions;
  /** What each expression gave where it stands, over every way there. */
  readonly #seen = Retained.map<PlaceId, Value>("Walk.seen");
  readonly #later = new Map<PlaceId, readonly Owner[]>();
  /** The values that stand at the node being visited and are not read yet in this visit. */
  #unread = new Set<PlaceId>();
  /** What each place ever took. */
  readonly #sums = Retained.map<PlaceId, Value>("Walk.sums");
  /** An empty offer visits its destination without overriding a sum from the first walk. */
  readonly #emptyOffers = Retained.set<PlaceId>("Walk.emptyOffers");
  readonly #written = new Map<PlaceId, Value | null>();
  readonly #in: (Ways | undefined)[] = [];
  readonly #changes: Uint8Array;
  /** What holds where a call or a transfer enters its callees. */
  readonly #before = new Map<FlowNode, State>();
  /** What holds where a function is left, and where a region's code ends the running file (`FlowGraph.endingsOf`). */
  readonly #left = new Map<FlowRegion, State>();
  readonly #ended = new Map<FlowRegion, State>();
  readonly #endsAt = new Map<FlowNode, FlowRegion>();
  /** The nodes from which the script went on in a file. */
  readonly #startedFrom = new Map<FlowRegion, Set<FlowNode>>();
  /** The calls that go on once their callee is left again (`#enter`). */
  readonly #settling = new Set<FlowNode>();
  readonly #results = new Map<FlowRegion, PlaceId>();
  readonly #parameters = new Map<FlowRegion, readonly PlaceId[]>();
  readonly #stops: FlowNode[] = [];
  /** What blocks may have put in the variables they change, and the blocks they set. */
  #late: State = NOWHERE;
  #lateChanges = 0;
  /** What holds where a block may begin. */
  #meanwhile: State | null = null;
  #meanwhileChanges = 0;
  /** What a block of an earlier round, call or entry may still hold in a variable that was made anew since (V30 §14). */
  #earlier: Variables = null;
  /** The blocks that a block's code set and that have not begun yet. */
  readonly #unbegun: number[] = [];
  /** Whether a block, or a file its `goto` goes on in, may end the file that runs when it does. */
  #blocksEnd = false;
  /** The files a block's `goto` may go on in at a label, in place of the running one where they were left (V30 §29). */
  readonly #enteredByBlock = new Set<FlowRegion>();
  #lateChanged = false;
  #meanwhileChanged = false;
  /** Whether the code that may run but no way leads to is read by now, for what its stores give their places. */
  #apart = false;
  /** Whether what no value passes a test to counts for its place by now, and the nodes that stored such a value before. */
  #unmetCounts = false;
  readonly #unmet = new Set<FlowNode>();
  /** The nodes to ask again: when a value they read from another node changes, and when a place's sum does. */
  readonly #readers = new Map<PlaceId, Set<FlowNode>>();
  readonly #askers = new Map<PlaceId, Set<FlowNode>>();
  /** The places that took more since those that ask for their sum were told (`#tellAskers`). */
  readonly #grown = new Set<PlaceId>();
  /** How often a node was asked again because a value it read elsewhere or a place's sum had changed. */
  readonly #asked: Uint8Array;
  readonly #queue: WorkQueue;

  public constructor(
    private readonly program: CoreProgram,
    definitions: DefinitionIndex,
    private readonly values: Values,
    private readonly script: Script,
    private readonly naming: Naming = NAMELESS,
  ) {
    this.#expressions = new Expressions(this.script, definitions, this.values);
    const { flow } = program;
    this.#changes = new Uint8Array(flow.nodes.length);
    this.#asked = new Uint8Array(flow.nodes.length);
    for (const { kind, from, inBlock, into } of flow.entrances)
      if (kind === "label" && (inBlock || (from !== null && flow.blockCalled.has(from))))
        for (const file of into) this.#enteredByBlock.add(file);
    for (const region of flow.regions)
      for (const node of flow.endingsOf(region)) this.#endsAt.set(node, region);
    for (const { id, result, parameters } of program.functions) {
      const region = program.functionRegion(id);
      if (region === undefined) continue;
      this.#results.set(region, result);
      this.#parameters.set(region, parameters);
    }
    this.#queue = new WorkQueue(flow, (node) =>
      script.rankOf(node.region < 0 ? null : flow.callableOf(node.region)),
    );
    for (const node of flow.nodes) if (script.stops(node) !== null) this.#stops.push(node);
    if (naming.replay === undefined) this.#declareRest();
    const { spender } = program.work;
    try {
      this.#run();
    } finally {
      program.work.spender = spender;
    }
  }

  public named(): Pick<Found, "seen" | "stored"> {
    return { seen: this.#seen, stored: this.#sums };
  }

  #tracks(place: PlaceId): boolean {
    return this.naming.replay?.places.has(place) !== false || this.script.namesElement(place);
  }

  /** A variable that nothing in the script gives a value, as a media block's own handle, holds what the graph says. */
  #declareRest(): void {
    const { program } = this;
    const values = this.values;
    values.charge(program.places.length);
    for (const { id, kind } of program.places) {
      if (kind.kind !== "binding" || this.script.defined.has(id) || program.isHost(id)) continue;
      let held = values.none("a sum of no parts");
      for (const { type } of program.hasOf.get(id) ?? [])
        held = values.join(held, typeValue(values, type));
      this.#sums.set(id, held === values.nothing ? values.unknown : values.unchecked(held));
    }
  }

  public came(node: FlowNode): boolean {
    return this.#in[node.id] !== undefined;
  }

  public passes(node: FlowNode): boolean {
    const ways = this.#in[node.id];
    if (ways === undefined) return false;
    return [ways.yes, ways.no].some((state) => {
      const held = [...this.values.trees.entries(state?.variables ?? null)];
      this.values.charge(held.length);
      const none = ([, value]: readonly [number, Value]): boolean =>
        value === this.values.nothing || (value.marks & UNMET) !== 0;
      return state !== null && !held.some(none);
    });
  }

  public heldAt(node: FlowNode, place: PlaceId): Value | undefined {
    const ways = this.#in[node.id];
    if (ways === undefined) return undefined;
    const { undeclared } = this.values;
    const [yes, no] = [ways.yes, ways.no].map((state) =>
      state === null ? this.values.none("no way leads there") : find(state.variables, place),
    );
    const held = yes == null || no == null ? undeclared : this.values.join(yes, no);
    return held === undeclared ? undefined : held;
  }

  #touched: Set<PlaceId> | undefined;

  public mayBeLess(place: PlaceId): boolean {
    if (this.#touched === undefined) {
      const touched = (this.#touched = new Set(this.script.saved.map(({ root }) => root)));
      const { flow, parameterDefaults } = this.program;
      this.values.charge(flow.nodes.length);
      // (a default that every call replaces changes nothing)
      const defaults = new Set([...parameterDefaults.values()].map((value) => this.script.nodeOf(value)));
      for (const node of flow.nodes) {
        const own = this.script.testAt(node);
        if (own !== undefined) touched.add(own.root);
        for (const { root } of this.script.failedAt(node)) touched.add(root);
        if (this.#in[node.id] !== undefined || defaults.has(node)) continue;
        for (const change of this.script.changesAt(node)) if (!this.#keepsKind(change)) touched.add(change.root);
      }
    }
    return this.#touched.has(place);
  }

  /** Whether a store puts one plain value in the place of another of its kind, as `count += 1`. */
  #keepsKind({ does, steps, root, value }: Change): boolean {
    const [held, brought] = [this.#sums.get(root), value === undefined ? undefined : this.#seen.get(value)];
    if (does !== "put" || steps.length > 0 || held === undefined || brought === undefined) return false;
    const isPlain = held.depth === 1 && held.known && brought.known && held.kinds === brought.kinds;
    return isPlain && this.values.closed(held) && this.values.closed(brought);
  }

  public found(): Pick<Found, "seen" | "took" | "names" | "stood" | "stored" | "later"> {
    const seen = Retained.map<PlaceId, Value>("moments.seen");
    for (const [value, given] of this.#seen)
      if (this.#in[this.script.nodeOf(value)!.id] !== undefined) seen.set(value, given);
    this.#noReturn(seen);
    const took = Retained.map<PlaceId, Value>("moments.took");
    for (const { id, kind } of this.program.places)
      if (
        (kind.kind === "binding" || kind.kind === "parameter" || kind.kind === "result") &&
        this.#fills(id)
      )
        took.set(id, this.#readFrom(id, this.#took(id)));
    return {
      seen,
      took,
      names: Retained.map("moments.names", this.values.names),
      stood: this.#seen,
      stored: this.#sums,
      later: Retained.map("moments.later", this.#later),
    };
  }

  /**
   * A call that always ends the session delivers no value. Its continuation still counts (ADR 0021 rule 1.11).
   * There a closed sum can judge a store in the draft, without passing for a value that arrived. An outside
   * or uncertain value still needs its check.
   */
  #noReturn(seen: Map<PlaceId, Value>): void {
    const { flow } = this.program;
    const pending: FlowNode[] = [];
    for (const { callIn, callOut } of flow.sites) {
      if (!callOut.mayRun || !callOut.dead || !flow.isDeadEdge(callIn, callOut)) continue;
      for (const value of this.script.valuesAt(callOut))
        if (this.program.callSites.has(value)) seen.set(value, this.values.none("the walk has not come there yet"));
      pending.push(callOut);
    }
    const done = new Set<FlowNode>();
    while (pending.length > 0) {
      const node = pending.pop()!;
      if (!node.dead || !node.mayRun || done.has(node)) continue;
      done.add(node);
      this.values.charge();
      for (const value of this.script.valuesAt(node)) {
        const draft = this.#seen.get(value);
        if (draft === undefined || (draft.marks & SUMMED) === 0 || seen.has(value)) continue;
        const sum = this.values.with(draft, { marks: draft.marks & ~SUMMED });
        if (sum === this.values.nothing) seen.set(value, sum);
        else if (this.values.closed(sum)) this.#seen.set(value, sum);
      }
      for (const next of flow.successors(node))
        if (next.region === node.region && !flow.isDeadEdge(node, next)) pending.push(next);
    }
  }

  /** What an operation gives of other operands than the walk's: the walk itself takes nothing of it. */
  public again(value: PlaceId): Evaluation {
    return this.#expressions.operation(this.program.opOf.get(value)!);
  }

  /** A host value, a written type or an offer, even one that brings no value. */
  #fills(place: PlaceId): boolean {
    return (
      this.program.isHost(place) ||
      this.#sums.has(place) ||
      this.#emptyOffers.has(place) ||
      this.#writtenValue(place) !== null
    );
  }

  /** What a place may hold at any moment. */
  #took(place: PlaceId): Value {
    if (this.program.isHost(place)) return this.values.fromOutside("the host's");
    const { replay } = this.naming;
    const sum =
      this.#sums.get(place) ??
      (replay !== undefined && (!replay.places.has(place) || !this.script.defined.has(place))
        ? replay.first.stored.get(place)
        : undefined);
    const written = this.#writtenValue(place);
    if (written === null) return sum ?? this.values.none("the walk has not come there yet");
    return sum === undefined ? written : this.values.filled(written, sum);
  }

  #run(): void {
    const { trees, undeclared } = this.values;
    // (what a block reads is undeclared until it is declared, not unknown)
    const read = [...trees.entries(this.script.blockNames)].map(([place]) => place);
    const variables = trees.of(
      read.filter((place) => !this.program.isHost(place)),
      undeclared,
    );
    this.#arrive(this.program.flow.program.entry, both({ ...NOWHERE, variables }));
    for (;;) {
      for (let node = this.#queue.next(); node !== undefined; node = this.#queue.next())
        this.#visit(node);
      if (
        !this.#blocksBegan() &&
        !this.#queue.again() &&
        !this.#settled() &&
        !this.#tellAskers() &&
        !this.#blocksRan() &&
        !this.#readApart() &&
        !this.#countUnmet() &&
        !this.#draftsRan()
      )
        return;
    }
  }

  /** Lets the calls go on whose callee was left as before; whether there were any. */
  #settled(): boolean {
    if (this.#settling.size === 0) return false;
    for (const callIn of this.#settling) this.#return(callIn, this.#entered.get(callIn)!);
    return true;
  }

  /** The variables a check stood of wherever a block was set, by its region. */
  readonly #checkedAt = new Map<number, Variables>();

  /** What a block begins with, whichever stop it begins at. */
  #begun(region: number): Variables {
    const values = this.values;
    const { trees } = values;
    const all = this.#ofNoCall(trees.merge(this.#meanwhile!.variables, this.#earlier, values.laid));
    const checked = this.#checkedAt.get(region) ?? null;
    const around = values.begunChecked(trees.merge(all, checked, trees.within));
    return trees.merge(values.begun(all), around, trees.over);
  }

  /**
   * Lets the blocks begin that a block's code set, before the nodes that wait for `again`: a chain of them, each set by the
   * one before it, is found link by link and what it changed is handed on once. Whether there was one.
   */
  #blocksBegan(): boolean {
    if (this.#meanwhile === null || this.#unbegun.length === 0) return false;
    const { trees, sum } = this.values;
    const blocks = trees.merge(this.#meanwhile.blocks, this.#late.blocks, sum);
    for (const region of this.#unbegun.splice(0))
      this.#arrive(
        this.program.flow.regions[region]!.entry,
        both({ variables: this.#begun(region), blocks, shown: null }),
      );
    return true;
  }

  /** Hands on, once per sweep, what the blocks changed and what they may begin with; whether it asked a node again. */
  #blocksRan(): boolean {
    const { flow } = this.program;
    if (this.#lateChanged) {
      this.#lateChanged = false;
      for (const node of this.#stops) if (this.#in[node.id] !== undefined) this.#queue.add(node);
      for (const [callIn, entering] of this.#entered) this.#return(callIn, entering);
    }
    if (this.#meanwhileChanged) {
      this.#meanwhileChanged = false;
      const { blocks } = this.#meanwhile!;
      for (const [region] of this.values.trees.entries(blocks))
        this.#arrive(
          flow.regions[region]!.entry,
          both({ variables: this.#begun(region), blocks, shown: null }),
        );
    }
    return this.#queue.waiting;
  }

  /** The calls entered so far, by their nodes. */
  readonly #entered = new Map<FlowNode, Entering>();

  #readApart(): boolean {
    if (this.#apart) return false;
    this.#apart = true;
    for (const node of this.program.flow.nodes)
      if (
        node.mayRun &&
        this.#in[node.id] === undefined &&
        (this.script.valuesAt(node).length > 0 ||
          this.script.changesAt(node).length > 0 ||
          this.script.enteringAt(node) !== undefined)
      )
        this.#queue.add(node);
    return this.#queue.waiting;
  }

  /**
   * Asks the nodes again that store what no value passes a test to: nothing changes any more, so no call brings one that
   * does, and a store no value reaches is a store all the same (V30 §12).
   */
  #countUnmet(): boolean {
    if (this.#unmetCounts) return false;
    this.#unmetCounts = true;
    for (const node of this.#unmet) this.#queue.add(node);
    return this.#queue.waiting;
  }

  /** Whether what is walked now is code that nothing runs: it gives nothing to the code that runs (TRIAL). */
  #draft = false;

  /**
   * Walks each function that nothing calls by itself, once all that runs is settled: a parameter with a written type holds
   * that, any other is not known, and a variable from outside holds what it ever takes, with no check around the body.
   */
  #draftsRan(): boolean {
    if (this.#draft) return false;
    this.#draft = true;
    const values = this.values;
    for (const callable of this.program.flow.callables) {
      if (callable.kind !== "function" || callable.entry.mayRun) continue;
      let variables: Variables = null;
      for (const [place] of values.trees.entries(this.script.reachOf(callable).names))
        if (!this.program.isHost(place))
          variables = values.trees.set(variables, place, values.doubted(this.#took(place)));
      variables = values.begun(variables);
      for (const parameter of this.#parameters.get(callable) ?? [])
        variables = values.trees.set(
          variables,
          parameter,
          this.#writtenValue(parameter) ?? values.unknown,
        );
      this.#arrive(callable.entry, both({ variables, blocks: null, shown: null }));
    }
    return this.#queue.waiting;
  }

  // Ways

  #joined(a: State | null, b: State | null): State | null {
    if (a === null || b === null || a === b) return a ?? b;
    const { trees, met, sum } = this.values;
    const variables = trees.merge(a.variables, b.variables, met);
    const blocks = trees.merge(a.blocks, b.blocks, sum);
    const shown = trees.merge(a.shown, b.shown, this.values.commonTests);
    return variables === a.variables && blocks === a.blocks && shown === a.shown
      ? a
      : { variables, blocks, shown };
  }

  #arrive(node: FlowNode, ways: Ways): void {
    // (code that cannot run changes nothing in the code that runs, ADR 0021 rule 1.11)
    if (node.mayRun === this.#draft) return;
    const known = this.#in[node.id];
    if (known === undefined) this.#in[node.id] = ways;
    else {
      let yes = this.#joined(known.yes, ways.yes);
      let no =
        known.yes === known.no && ways.yes === ways.no ? yes : this.#joined(known.no, ways.no);
      if (yes === known.yes && no === known.no) return;
      // (what arrives before it is visited again counts as one change, as a function's many calls do)
      if (!this.#queue.has(node)) this.#changes[node.id]! += this.#changes[node.id]! < 255 ? 1 : 0;
      const changes = this.#changes[node.id]!;
      if (changes > PATIENCE) {
        const same = yes === no;
        yes = this.#calmed(known.yes, yes, changes);
        no = same ? yes : this.#calmed(known.no, no, changes);
      }
      this.#in[node.id] = { yes, no };
    }
    this.#queue.add(node);
  }

  /** A state without the variables that still change; past twice the patience, without any. */
  #calmed(known: State | null, next: State | null, changes: number): State | null {
    if (known === null || next === null) return next;
    const { trees } = this.values;
    const shown = trees.merge(known.shown, next.shown, this.values.steadyTests);
    if (known.variables === next.variables) return shown === next.shown ? next : { ...next, shown };
    const variables =
      changes > 2 * PATIENCE ? null : trees.merge(known.variables, next.variables, trees.agreed);
    return { ...next, variables, shown };
  }

  #visit(node: FlowNode): void {
    // (#2801: the message on a script that costs too much names the function whose nodes cost the most)
    this.program.work.spender = this.program.spenderOf(node);
    this.values.charge();
    const { flow } = this.program;
    const script = this.script;
    const ways = this.#in[node.id];
    let state = ways === undefined ? NOWHERE : this.#joined(ways.yes, ways.no)!;
    const test = script.testAt(node);
    state = this.#doubtful(state, script.roundWrites.get(node) ?? null);
    for (const failed of script.failedAt(node)) state = this.#shown(state, failed, true);
    if (test !== undefined && flow.testAt(node) === null) state = this.#shown(state, test, true);
    const { replay } = this.naming;
    this.#unread = new Set(
      script
        .valuesAt(node)
        .filter((value) => replay === undefined || replay.reads.has(value) || script.relayedBy(value).length > 0),
    );
    for (const value of this.#unread) this.#read(value, state, node);
    for (const change of script.changesAt(node))
      if (this.#tracks(change.root))
        state = this.#change(state, this.#resolved(change, node), node);
    const entering = script.enteringAt(node);
    if (ways === undefined) {
      // (rule 1.11 counts the call before it as one that comes back, so what this one passes counts)
      if (entering !== undefined) this.#accepted(entering, node);
      return;
    }
    state = this.#blocksSet(state, node);
    if (script.stops(node) !== null) state = this.#stopped(state, node);
    if (this.#endsAt.has(node)) this.#end(node, state);
    const left = node.kind === "function-exit" ? flow.callableOf(node.region) : null;
    if (left !== null) this.#leave(left, state, node);
    if (entering !== undefined && this.#draft) {
      // (what it calls is judged where it stands, not by a call that nothing makes)
      this.#before.set(node, state);
      this.#return(node, entering);
      if (entering.site.callees.every((each) => !this.#left.has(each)))
        this.#arrive(
          entering.site.callOut,
          both({ ...state, variables: this.#without(state, entering), shown: null }),
        );
    } else if (entering !== undefined) this.#enter(node, entering, state);
    const jump = script.jumpAt(node);
    if (jump?.kind === "file" && !this.#draft) this.#start(node, jump.files, state);
    this.#goOn(node, this.#outcomes(node, ways, state, test));
  }

  /** What holds after a node where its value is true, and where it is false. */
  #outcomes(node: FlowNode, ways: Ways, state: State, test: Test | undefined): Ways {
    const { expression } = node;
    if (test !== undefined && this.program.flow.testAt(node) !== null)
      return { yes: this.#shown(state, test, true), no: this.#shown(state, test, false) };
    if (node.kind !== "expression" || expression === undefined) return both(state);
    // (the last node of a parameter's default also gives the parameter its value, and nothing branches on it)
    if (this.script.changesAt(node).length > 0) return both(state);
    let answers = this.#answersAt(node);
    if (answers !== null) {
      // Each left operand has already decided its own edge. Only the last operand can still be a
      // saved flag. Keep the whole summary on the value for a later read of the stored result.
      const { flow } = this.program;
      let last = node;
      while (
        passes(last) ||
        (last.expression?.kind === "unaryExpression" && last.expression.operator === "not")
      ) {
        const from = flow.predecessors(last).find((prev) => flow.outcomeOf(prev, last) === null);
        if (from === undefined) {
          answers = null;
          break;
        }
        last = from;
      }
      if (last !== node && answers !== null) {
        const value = this.script.valuesAt(last).at(-1);
        const held =
          value === undefined
            ? undefined
            : (this.#seen.get(value) ?? this.naming.replay?.first.stood.get(value));
        answers = this.script.testAt(last) === undefined ? (held?.answers ?? null) : null;
      }
    }
    for (const [number] of this.values.trees.entries(answers)) {
      const asked = (way: State | null): State | null =>
        way === null ? null : this.#answered(way, this.script.saved[number]!);
      ways = { yes: asked(ways.yes), no: asked(ways.no) };
      state = asked(state)!;
    }
    if (expression.kind === "unaryExpression" && expression.operator === "not")
      return { yes: ways.no, no: ways.yes };
    return passes(node) ? ways : both(state);
  }

  /** The saved tests whose answer the condition at a node is, where something branches on it. */
  #answersAt(node: FlowNode): Variables {
    if (this.script.saved.length === 0) return null;
    const { flow } = this.program;
    if (!flow.successors(node).some((next) => flow.outcomeOf(node, next) !== null)) return null;
    const value = this.script.valuesAt(node).at(-1);
    if (value === undefined) return null;
    // The named replay skips reads that need no source, including conditions on saved tests.
    const seen = this.#seen.get(value) ?? this.naming.replay?.first.stood.get(value);
    return seen?.answers ?? null;
  }

  /**
   * `state` where the answer of a saved test was asked: what that test was of is not certain, whatever it was, as the
   * answer may have shown it.
   */
  #answered(state: State, { root, steps, type }: Test): State {
    const { values } = this;
    const held = this.#held(root, state);
    if (held === null || !steps.every(({ op }) => op === "property"))
      return this.#doubtful(state, values.trees.of([root], values.none("only the key counts")));
    const made = changed(values, held, steps, (at) => values.unsure(at, type), true);
    return made === held
      ? state
      : { ...state, variables: values.trees.set(state.variables, root, made) };
  }

  #goOn(node: FlowNode, ways: Ways): void {
    const { flow } = this.program;
    const entering = this.script.enteringAt(node);
    const enters = entering !== undefined || this.script.jumpAt(node)?.kind === "file";
    if (node.statement?.kind === "gotoStatement" && ways.yes !== null) {
      // (the file's own code goes on, with the tests it made before the body it leaves was run)
      const variables = this.values.asked(ways.yes.variables);
      ways = both({ ...ways.yes, variables, shown: null });
    }
    for (const next of flow.successors(node)) {
      if (flow.isDeadEdge(node, next) || next.kind === "handler-entry") continue;
      if (enters && (next.kind === "function-entry" || next.kind === "file-entry")) continue;
      if (next === entering?.site.callOut) continue;
      const outcome = flow.outcomeOf(node, next);
      if (outcome === null) this.#arrive(next, ways);
      else {
        const state = outcome ? ways.yes : ways.no;
        if (state === null) continue;
        // (the left operand decides an `and` or an `or` it skips the right one of)
        const decides = passes(next);
        this.#arrive(next, {
          yes: decides && !outcome ? null : state,
          no: decides && outcome ? null : state,
        });
      }
    }
  }

  /** What a caller still knows after callees of which nothing is known. */
  #without({ variables }: State, { site }: Entering): Variables {
    const { trees } = this.values;
    return site.callees.reduce(
      (left, callee) => trees.merge(left, this.script.reachOf(callee).writes, trees.less),
      variables,
    );
  }

  // Calls

  /** `state` where no kind of the variables `names` is certain. */
  #doubtful(state: State, names: Variables): State {
    if (names === null) return state;
    const { trees } = this.values;
    const own = this.values.doubtedAll(trees.merge(state.variables, names, trees.within));
    const variables = trees.merge(state.variables, own, trees.over);
    const elements = this.values.doubtedAll(
      trees.merge(state.shown, this.script.elementsOf(names), trees.within),
    );
    const shown = trees.merge(state.shown, elements, trees.over);
    return variables === state.variables && shown === state.shown
      ? state
      : { ...state, variables, shown };
  }

  /** A change may replace the owner, or change which element an index denotes in any copy. */
  #undone({ shown }: State, names: Variables): Variables {
    if (shown === null || names === null) return shown;
    const { values } = this;
    return this.#changedKeys(values.trees.merge(shown, names, values.lostTests), names);
  }

  readonly #changed = new Map<number, Map<number, Variables>>();

  #changedKeys(shown: Variables, names: Variables): Variables {
    const keys = this.script.keyedBy(names);
    if (keys === null || shown === null) return shown;
    let known = this.#changed.get(keys.id);
    if (known === undefined) this.#changed.set(keys.id, (known = new Map()));
    const { values } = this;
    return values.trees.each(
      shown,
      (group) =>
        values.with(group, { parts: values.trees.merge(group.parts, keys, values.undone) }),
      known,
    );
  }

  #within(state: State, names: Variables): State {
    const { trees } = this.values;
    return {
      variables: trees.merge(state.variables, names, trees.within),
      blocks: state.blocks,
      shown:
        state.shown === null
          ? null
          : trees.merge(state.shown, this.script.elementsOf(names), trees.within),
    };
  }

  /** Enters a call's callees with what their code names, a function's body with none of the tests around the call (V30 §13). */
  #enter(node: FlowNode, entering: Entering, state: State): void {
    this.#before.set(node, state);
    this.#entered.set(node, entering);
    const values = this.values;
    const given = this.#accepted(entering, node);
    let settles = false;
    for (const callee of entering.site.callees) {
      const { names, stops } = this.script.reachOf(callee);
      let { variables, shown } = this.#within(state, names);
      if (callee.kind === "function") {
        variables = values.entered(variables);
        shown = null;
        const parameters = this.#parameters.get(callee) ?? [];
        this.values.charge(parameters.length);
        for (const parameter of parameters) {
          if (!this.#tracks(parameter)) continue;
          // (one left out has its default, which its own node gives)
          let brought = given.get(parameter) ?? values.undeclared;
          // (the calls that are read as their argument never enter the body: what they give may be there at any call)
          if (this.script.relaying.has(parameter))
            brought = this.#sum(parameter, node) ?? values.unknown;
          const value =
            brought === values.nothing || brought === values.undeclared ? brought : this.#ownOf(parameter, brought);
          this.#madeAnew(parameter, state, node);
          variables = values.trees.set(variables, parameter, value);
          if (given.has(parameter)) this.#blockGave(parameter, value, node);
        }
      }
      // (a callee that never stops runs no block, so what is set by now says nothing to it)
      this.#arrive(callee.entry, both({ variables, blocks: stops ? state.blocks : null, shown }));
      settles ||= this.#queue.has(callee.entry) && this.#changes[callee.entry.id]! <= WAITS;
      // (a file that ended goes back below, with the others the call may start)
      if (callee.kind === "function" && this.#ended.has(callee))
        this.#endCaller(callee, node, entering);
    }
    // (what the callee left an earlier call would take back what was set since, and the calls after this one would hand
    // that on, one a round; not for long, since of a helper that is called everywhere each call would then be a round)
    if (settles) this.#settling.add(node);
    else this.#return(node, entering);
  }

  /** What each parameter takes of a call's arguments. */
  #accepted({ call }: Entering, node: FlowNode): ReadonlyMap<PlaceId, Value> {
    const given = new Map<PlaceId, Value>();
    call?.eachArgument((_, parameter, value) => {
      if (parameter === undefined) return;
      if (!this.#tracks(parameter)) return;
      const copy = this.naming.stored(this.values.copied(this.#given(value, node)), parameter, value);
      given.set(parameter, this.#accept(parameter, copy, node));
    });
    return given;
  }

  /** Continues in other files, which end for the caller of this one. */
  #start(node: FlowNode, files: readonly Callable[], state: State): void {
    this.#before.set(node, state);
    for (const file of files) {
      ask(this.#startedFrom, file, node);
      this.#arrive(file.entry, both(this.#within(state, this.script.reachOf(file).names)));
      const ended = this.#ended.get(file);
      if (ended !== undefined) this.#endAfter(node, ended, file);
    }
  }

  /** The caller goes on with what its callees left, or those of them that left it another way than before. */
  #return(callIn: FlowNode, { site }: Entering, left = site.callees): void {
    const changed = this.#settling.delete(callIn) ? site.callees : left;
    const before = this.#before.get(callIn)!;
    if (this.program.flow.isDeadEdge(site.callIn, site.callOut)) return;
    this.values.charge(changed.length);
    let joined: State | null = site.callees.length === 0 ? before : null;
    for (const callee of changed) {
      const end = (callee.kind === "file" ? this.#ended : this.#left).get(callee);
      if (end !== undefined)
        joined = this.#joined(joined, this.#after(before, end, callee, site.caller));
    }
    if (joined !== null) this.#arrive(site.callOut, both(joined));
  }

  /**
   * Variables as code that another call may have run before finds them: only those that each call has of its own are still
   * copies of its parameters (V30 §14).
   */
  #ofNoCall(variables: Variables): Variables {
    const { trees } = this.values;
    const shared = trees.merge(variables, this.script.ofCalls, trees.less);
    return trees.merge(variables, this.values.leftAll(shared), trees.over);
  }

  /** The caller's state after a callee: what the callee may have changed is as the callee left it. */
  #after(before: State, end: State, callee: Callable, caller: number): State {
    const values = this.values;
    const { trees } = values;
    const { flow } = this.program;
    const reach = this.script.reachOf(callee);
    // (a check in a called file counts, V30 §13)
    if (callee.kind === "file") before = this.#doubtful(before, reach.names);
    const result = this.#results.get(callee);
    // (each entry into a file has its own variables, and what it called had theirs: V30 §29)
    const isFile = callee.kind === "file";
    const writes = isFile
      ? trees.merge(reach.writes, this.script.own, trees.less)
      : reach.writes;
    const names = result === undefined ? writes : trees.set(writes, result, values.none("only the key counts"));
    let taken = trees.merge(
      result === undefined ? null : trees.merge(end.variables, trees.of([result], values.none("only the key counts")), trees.within),
      values.doubtedAll(trees.merge(end.variables, writes, trees.within)),
      trees.over,
    );
    // (what a function did not test itself says nothing against what a file's own code tested before the call)
    if (flow.regions[caller]?.kind === "file") taken = values.asked(taken);
    // (what the call left is no copy of a parameter of the caller's own call)
    if (!isFile) taken = values.leftAll(taken);
    const kept = trees.merge(before.variables, names, trees.less);
    const variables = trees.merge(kept, taken, trees.over);
    const left = this.#undone(before, writes);
    // (a check in a called file counts after it, V30 §13, but for one of a variable that entry had for its own)
    const seen = isFile
      ? this.#changedKeys(trees.merge(end.shown, this.script.own, trees.less), this.script.own)
      : null;
    const shown = trees.merge(left, seen, trees.over);
    const after = { variables, blocks: trees.merge(before.blocks, end.blocks, values.sum), shown };
    return reach.stops ? this.#ran(after) : after;
  }

  /** A function's body is left: each caller goes on from there. */
  #leave(callee: Callable, state: State, node: FlowNode): void {
    this.#left.set(callee, state);
    this.#keep(callee, state, node);
    for (const site of this.program.flow.sitesOf(callee)) {
      const entering = this.#entered.get(site.callIn);
      if (entering !== undefined) this.#return(site.callIn, entering, [callee]);
    }
  }

  /** A call or an entry is left: a block it set keeps its variables as they are then, whatever another call does (V30 §14). */
  #keep(callee: Callable, state: State, node: FlowNode): void {
    if (this.#draft) return;
    const { trees } = this.values;
    const { keeps } = this.script.reachOf(callee);
    this.#holds(trees.merge(state.variables, keeps, trees.within));
    for (const [place] of trees.entries(trees.merge(keeps, state.variables, trees.less)))
      this.#madeAnew(place, state, node);
  }

  /** The code of a node's region ends the running file there: the file's caller goes on, whatever called the region. */
  #end(node: FlowNode, state: State): void {
    if (this.#draft) return;
    const pending: (readonly [FlowNode, State])[] = [[node, state]];
    const { flow } = this.program;
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      const [at, given] = next;
      const ends = flow.regions[at.region]!;
      if (ends.kind === "function" || ends.kind === "file") this.#keep(ends, given, at);
      const known = this.#ended.get(ends) ?? null;
      const joined = this.#joined(known, given)!;
      if (joined === known) continue;
      this.#ended.set(ends, joined);
      if (!this.#blocksEnd && (ends.kind === "handler" || this.#enteredByBlock.has(ends))) {
        this.#blocksEnd = true;
        for (const stop of this.#stops) if (this.#in[stop.id] !== undefined) this.#queue.add(stop);
      }
      for (const site of flow.sitesOf(ends)) {
        const entering = this.#entered.get(site.callIn);
        if (entering !== undefined) this.#endCaller(ends, site.callIn, entering, pending);
      }
      if (ends.kind !== "file") continue;
      for (const from of this.#startedFrom.get(ends) ?? [])
        pending.push([from, this.#endOf(from, joined, ends)]);
    }
  }

  /** The caller of a region that ended the running file: a file's goes on, a function's file has ended with it. */
  #endCaller(
    ends: FlowRegion,
    callIn: FlowNode,
    entering: Entering,
    pending?: (readonly [FlowNode, State])[],
  ): void {
    if (ends.kind === "file") this.#return(callIn, entering, [ends]);
    else if (ends.kind === "function") {
      const state = this.#endOf(callIn, this.#ended.get(ends)!, ends);
      if (pending === undefined) this.#end(callIn, state);
      else pending.push([callIn, state]);
    }
  }

  #endAfter(node: FlowNode, ended: State, callee: Callable): void {
    this.#end(node, this.#endOf(node, ended, callee));
  }

  #endOf(node: FlowNode, ended: State, callee: Callable): State {
    return this.#after(this.#before.get(node)!, ended, callee, node.region);
  }

  // Blocks

  #blocksSet(state: State, node: FlowNode): State {
    const { flow } = this.program;
    const { trees } = this.values;
    const set = flow
      .successors(node)
      .filter((next) => next.kind === "handler-entry" && !flow.isDeadEdge(node, next));
    if (set.length === 0) return state;
    if (this.#draft) {
      const { variables } = state;
      const around = this.values.begunChecked(
        trees.merge(variables, this.values.checked(variables), trees.within),
      );
      const begun = trees.merge(this.values.begun(variables), around, trees.over);
      for (const next of set)
        this.#arrive(next, both({ variables: begun, blocks: null, shown: null }));
      return state;
    }
    const checked = this.values.checked(state.variables);
    for (const { region } of set)
      this.#checkedAt.set(
        region,
        this.#checkedAt.has(region)
          ? trees.merge(this.#checkedAt.get(region)!, checked, trees.within)
          : checked,
      );
    const blocks = set.reduce((sum, { region }) => trees.set(sum, region, this.values.none("only the key counts")), state.blocks);
    if (this.script.blockReaches(node)) {
      for (const { id, region } of set) if (this.#in[id] === undefined) this.#unbegun.push(region);
      this.#blocksDid({ ...NOWHERE, blocks });
    }
    return blocks === state.blocks ? state : { ...state, blocks };
  }

  /** What holds after the script stopped: what the blocks may change is as it was or as they left it. */
  #ran(state: State): State {
    const { trees, laid, sum } = this.values;
    if (state.blocks === null) return state;
    const after = this.#doubtful(state, this.script.blockWrites);
    const blocks = trees.merge(after.blocks, this.#late.blocks, sum);
    const variables =
      this.#lateChanges > PATIENCE
        ? trees.merge(after.variables, this.#late.variables, trees.less)
        : trees.merge(after.variables, this.#late.variables, laid);
    const shown = this.#undone(after, this.#late.variables);
    return variables === after.variables && blocks === after.blocks && shown === after.shown
      ? after
      : { variables, blocks, shown };
  }

  #stopped(state: State, node: FlowNode): State {
    const after = this.#ran(state);
    if (after.blocks === null || this.#draft) return after;
    // (a block begins without the tests around it, V30 §13)
    const seen = { ...this.#within(after, this.script.blockNames), shown: null };
    const meanwhile = this.#joined(this.#meanwhile, seen)!;
    if (meanwhile !== this.#meanwhile) {
      this.#meanwhileChanges += this.#meanwhileChanged ? 0 : 1;
      this.#meanwhileChanged = true;
      this.#meanwhile =
        this.#meanwhileChanges > PATIENCE * 2 ? { ...meanwhile, variables: null } : meanwhile;
    }
    const region = node.region < 0 ? undefined : this.program.flow.regions[node.region];
    if (this.#blocksEnd && region !== undefined && region.kind !== "handler")
      this.#end(node, after);
    return after;
  }

  // Values

  /** Reads a value where it stands, once a visit, and first those of the same node that it is made of. */
  #read(value: PlaceId, state: State, node: FlowNode): void {
    const values = this.values;
    this.#unread.delete(value);
    let given = this.#expressions.valueOf(value, this.#here(state, node));
    // (a call of an identity function is read as its argument: the function's places take it all the same, V30 §11)
    for (const place of this.script.relayedBy(value)) {
      this.#add(place, this.naming.stored(values.stored(given), place, value));
      given = this.#typed(place, given, node);
    }
    given = this.#tested(value, given, state, node);
    given = values.answering(given, this.script.answersOf.get(value) ?? null);
    if (this.#seen.get(value) === given) return;
    this.#seen.set(value, given);
    const runs = this.#in[node.id] !== undefined;
    for (const reader of this.#readers.get(value) ?? [])
      if (reader !== node && (runs || this.#in[reader.id] === undefined || this.#typesGet(node, reader)))
        this.#askAgain(reader);
  }

  /** A literal index can skip evaluating a default that still types the result of `get` (V30 §16). */
  #typesGet(from: FlowNode, to: FlowNode): boolean {
    return to.kind === "default-accepted" && this.program.flow.skippedInto.get(from) === to;
  }

  /** Asks a node again, but for one that was asked too often: what it reads elsewhere is not known by now. */
  #askAgain(node: FlowNode): void {
    if (this.#queue.has(node) || this.#tired(node)) return;
    this.#asked[node.id]! += 1;
    this.#queue.add(node);
  }

  #tired(node: FlowNode): boolean {
    return this.#asked[node.id]! > PATIENCE;
  }

  #here(state: State, node: FlowNode): Here {
    const script = this.script;
    const operand = (value: PlaceId): Value => {
      // (no change wakes the node a value stands at, so what stands there too is read first: the text in the literal that
      // `bubble` before a message is written as)
      if (this.#unread.has(value)) this.#read(value, state, node);
      return this.#operand(value, node);
    };
    return {
      draft: this.#draft,
      variable: (place) => this.#variable(place, state, node),
      operand,
      // (what stood before code that ran since is a copy, or a place that is read again where its variable stands, V30 §5:
      // which of the two is not asked, so it may be either)
      receiver: (value) => {
        const from = script.nodeOf(value);
        if (from === undefined || !script.changedBetween(from, node)) return operand(value);
        const owners = this.#along(value, state, node, chosenBefore);
        this.#usedLater(value, owners);
        return this.values.join(operand(value), owners.at(-1)!.value);
      },
      returned: (result) => this.values.loose(this.#variable(result, state, node)),
    };
  }

  /** What a variable or a part of one gives where it is read again. */
  #path(value: PlaceId, state: State, node: FlowNode): Value {
    return this.#along(value, state, node).at(-1)!.value;
  }

  /** The variable that a path starts at and each part on it, where it is read again, as a test before it showed them. */
  #along(
    value: PlaceId,
    state: State,
    node: FlowNode,
    chosen?: typeof chosenBefore,
  ): readonly Owner[] {
    const { program } = this;
    const parts: PlaceId[] = [];
    let at = value;
    for (let step = program.projOf.get(at); step !== undefined; step = program.projOf.get(at)) {
      parts.push(at);
      at = step.owner;
    }
    parts.reverse();
    const steps = parts.map((part) =>
      this.script.stepOf(part, (index) => this.#operand(index, node)),
    );
    const taken = chosen === undefined ? steps : chosen(steps);
    let given = this.#variable(program.occurrenceOf.get(at) ?? at, state, node);
    const along = [{ path: at, value: given }];
    for (const [level, part] of parts.entries()) {
      this.values.charge();
      given = this.#tested(part, below(this.values, given, taken[level]!), state, node);
      along.push({ path: part, value: given });
    }
    return along;
  }

  /** Keeps what a path's owners held where it was used; a receiver that is worked out is no path, and is read once (V30 §5). */
  #usedLater(path: PlaceId, owners: readonly Owner[]): void {
    if (this.program.occurrenceOf.has(owners[0]!.path)) this.#later.set(path, owners);
  }

  /**
   * `given`, the value of the expression `value`, as a test of the same path before it showed it. Where something since
   * may have undone that, which element is meant is not followed, but for one whose position the list itself knows.
   */
  #tested(value: PlaceId, given: Value, state: State, node: FlowNode): Value {
    const { values } = this;
    const shown = this.script.shownAt(value, state.shown, state.variables);
    if (shown !== null && !shown.unknown) return shown;
    if (shown === null) return this.#isTestedOtherwise(value, given, state) ? values.doubted(given) : given;
    const { root, steps } = this.script.pathOf(value);
    return placed(values, this.#variable(root, state, node), steps)
      ? given
      : values.with(given, { marks: given.marks | SUMMED });
  }

  /**
   * Whether a test here showed an element of the collection that gives this one, read in another way: `xs[0]`, and then
   * `xs.first` or `xs.get(0, …)`. The compiler does not follow which one it is, so what it says is not proved wrong (ADR
   * 0021 rule 1.10).
   */
  // NOT KNOWN (given): only makes a certain misfit doubtful
  #isTestedOtherwise(value: PlaceId, given: Value, { shown }: State): boolean {
    if (given.unknown || (namedBare(given) & NULL) === 0 || shown === null) return false;
    const { opOf } = this.program;
    const c = opOf.get(value);
    const receiver = c?.kind === "get" || c?.kind === "operation" ? c.receiver : value;
    const { root } = this.script.pathOf(receiver ?? value);
    return (find(shown, root)?.parts ?? null) !== null;
  }

  /** What an operand gave at its own node; where that is another, this one is asked again when it changes. */
  #operand(value: PlaceId, node: FlowNode): Value {
    const at = this.script.nodeOf(value);
    // (a compound target without a separate node is read with the store)
    if (at === undefined)
      return this.program.speakerPlaces.has(value)
        ? this.values.fromOutside("of a speaker's field that holds no speaker")
        : this.values.unknown;
    const { replay } = this.naming;
    if (replay !== undefined && !replay.reads.has(value) && this.script.relayedBy(value).length === 0)
      return this.#in[at.id] !== undefined || this.#in[node.id] === undefined
        ? (replay.first.stood.get(value) ?? this.values.none("the walk has not come there yet"))
        : this.values.none("the walk has not come there yet");
    if (at !== node) {
      if (this.#tired(node)) return this.values.unknown;
      ask(this.#readers, value, node);
    }
    // (code no way leads to gives code that runs nothing)
    const arrives = this.#in[at.id] !== undefined || this.#in[node.id] === undefined || this.#typesGet(at, node);
    return (arrives ? this.#seen.get(value) : undefined) ?? this.values.none("the walk has not come there yet");
  }

  /** What a variable gives a read: in a body, not what only a test around it says (V30 §13). */
  #variable(place: PlaceId, state: State, node: FlowNode): Value {
    // (of a result what is written is the contract, whatever the body gives today, and whether it returned yet)
    if (this.program.place(place).kind.kind === "result") {
      const written = this.#writtenValue(place);
      const given = this.#held(place, state);
      if (written !== null) return given === null ? written : this.values.filled(written, given);
      return this.#typed(place, this.#now(place, state, node), node);
    }
    let given = this.#typed(place, this.#now(place, state, node), node);
    if ((given.has & ASKS) !== 0)
      given = this.values.uninherited(given, this.#sum(place, node) ?? this.values.unknown);
    return this.#readFrom(place, given);
  }

  /** What a variable holds as a read of it gives it: what it checked says so by its name (`Values.checkedHere`). */
  #readFrom(place: PlaceId, value: Value): Value {
    return this.#checks(place) ? this.values.readFrom(value, place) : value;
  }

  /** Whether a place is a variable without a written type, which checks what comes from outside. */
  #checks(place: PlaceId): boolean {
    return (
      this.program.place(place).kind.kind === "binding" &&
      this.#writtenValue(place) === null &&
      !this.program.isHost(place)
    );
  }

  /** What a variable holds on a way; `null` where that is not known, or where it is not there yet. */
  #held(place: PlaceId, { variables }: State): Value | null {
    const held = find(variables, place);
    return held === this.values.undeclared ? null : held;
  }

  /** What a variable holds; what it ever took where this moment is not known. */
  #now(place: PlaceId, state: State, node: FlowNode): Value {
    const values = this.values;
    const known = this.#held(place, state);
    if (known !== null) return known;
    if (this.program.isHost(place)) return values.fromOutside("the host's");
    const took = this.#sum(place, node);
    if (took === null) return values.unknown;
    // Even in an unused default a written contract holds at every read (V30 §11).
    if (this.#in[node.id] === undefined && this.#writtenValue(place) === took) return took;
    // (not carried, so read as it ever was: what the graph alone gives, as a media block's handle, and a parameter whose
    // calls never come back)
    if (!this.script.defined.has(place)) return took;
    // (the run stops at a read of one that is not there yet, which has its variable's type all the same: V30 §12)
    if (find(state.variables, place) !== null) return took;
    return values.with(took, { marks: took.marks | SUMMED });
  }

  /** What a place ever took, for a node that is asked again when it takes more; `null` where that came too often. */
  #sum(place: PlaceId, node: FlowNode): Value | null {
    if (this.#tired(node)) return this.#writtenValue(place);
    ask(this.#askers, place, node);
    return this.#took(place);
  }

  /** A value as its place's type gives it: a written place's store has done that. */
  // NOT KNOWN (value): only a number is widened; the marks stay
  #typed(place: PlaceId, value: Value, node: FlowNode): Value {
    if (this.program.isHost(place) || this.#writtenValue(place) !== null) return value;
    if (value.unknown || (namedKinds(value) & (PARTS | WHOLE)) === 0) return value;
    const sum = this.#sum(place, node);
    return sum === null ? this.values.unknown : this.values.widened(value, sum);
  }

  #writtenValue(place: PlaceId): Value | null {
    let known = this.#written.get(place);
    if (known === undefined) {
      const term = writtenOf(this.program.place(place).kind);
      this.#written.set(place, (known = term === null ? null : typeValue(this.values, term)));
    }
    return known;
  }

  // Stores

  /** What a store or a call hands on of an operand: a copy. */
  #given(value: PlaceId, node: FlowNode): Value {
    return this.values.stored(this.#operand(value, node));
  }

  /** What a place holds once it has taken `value`. */
  #take(place: PlaceId, value: Value, node: FlowNode): Value {
    const values = this.values;
    const written = this.#writtenValue(place);
    const taken = this.#ending(written === null ? value : values.fitted(value, written), place, node);
    this.#add(place, taken);
    return taken;
  }

  /**
   * `value`, but once `node` was asked again a third of the times it may be no deeper than `KEPT` or than what `place` took
   * before: what a helper puts of its own result in a list is a level deeper on each round, and must end before the walk
   * gives up on it. It cannot tell such a level from one that the script writes out and that comes this late (#8833).
   */
  #ending(value: Value, place: PlaceId, node: FlowNode): Value {
    const known = this.#sums.get(place);
    if (known === undefined || this.#asked[node.id]! <= PATIENCE / 3) return value;
    return this.values.cut(value, Math.max(known.depth, KEPT));
  }

  /**
   * What a parameter holds of what its call gives, or a result of what is returned: what is written is the contract, and
   * the parts it leaves open hold what is given there.
   */
  #accept(place: PlaceId, given: Value, node: FlowNode): Value {
    const { values } = this;
    let value = values.unanswered(given);
    // (what it copies in the function that calls says nothing in this one: `#ownOf` names its own parameter)
    if (this.program.place(place).kind.kind === "parameter")
      value = this.#writtenValue(place) === null ? values.passed(values.left(value)) : values.handedOver(value);
    const taken = this.#ending(this.asWritten(place, value), place, node);
    this.#add(place, taken);
    return taken;
  }

  /** `value` as the written type of its place has it; where none is written, itself. */
  public asWritten(place: PlaceId, value: Value): Value {
    const written = this.#writtenValue(place);
    return written === null || value === this.values.nothing
      ? value
      : this.values.filled(written, value);
  }

  /** A parameter in its own function, as a copy of what its call brings: but for one whose written type says all. */
  #ownOf(place: PlaceId, value: Value): Value {
    const { values } = this;
    const written = this.#writtenValue(place);
    if (written !== null && !values.leavesOpen(written)) return value;
    return values.with(written === null ? values.doubted(value) : value, { from: place });
  }

  /** The places that only code that nothing runs gives a value. */
  readonly #drafted = new Set<PlaceId>();

  /** Adds a value to what its place ever took. */
  #add(place: PlaceId, value: Value): void {
    if (this.#draft && this.#sums.has(place) && !this.#drafted.has(place)) return;
    if (this.#draft) this.#drafted.add(place);
    if (this.values.counted(value) !== value && this.#waits()) return;
    const known = this.#sums.get(place) ?? this.values.none("a sum of no parts");
    // (what every call puts in one place is a copy of no call's parameter)
    const own = this.script.isOfCall(place) ? value : this.values.left(value);
    const sum = this.values.join(known, this.values.timeless(own));
    if (sum === this.values.nothing) this.#emptyOffers.add(place);
    if (sum === known) return;
    this.#sums.set(place, sum);
    if (this.#askers.has(place)) this.#grown.add(place);
  }

  /** Asks the nodes again that read what a place ever takes, once for all that it took meanwhile; whether there were any. */
  #tellAskers(): boolean {
    for (const place of this.#grown) {
      const askers = this.#askers.get(place)!;
      // (each asks again where it reads the place again)
      this.#askers.delete(place);
      this.values.charge(askers.size);
      for (const node of askers) this.#askAgain(node);
    }
    this.#grown.clear();
    return this.#queue.waiting;
  }

  /**
   * A change of a part as its path was resolved (V30 §5). Where code ran since its variable was named, the path may lead
   * through a speaker that no longer stands there, so the change may leave the variable as it is.
   */
  #resolved(change: Change, node: FlowNode): Resolved {
    const { start, steps } = change;
    if (steps.length === 0 || !this.script.changedBetween(start, node)) return change;
    return { ...change, steps: chosenBefore(steps), elsewhere: true };
  }

  /** Whether a value that passes may still come to the node being visited, which is then asked again (`#countUnmet`). */
  #waits(): boolean {
    if (!this.#unmetCounts) this.#unmet.add(this.#queue.at!);
    return !this.#unmetCounts;
  }

  #change(state: State, change: Resolved, node: FlowNode): State {
    const values = this.values;
    const { trees } = values;
    const { root, steps, does, into, start } = change;
    const owner = into === undefined ? undefined : this.program.projOf.get(into)?.owner;
    if (owner !== undefined && this.script.changedBetween(start, node))
      this.#usedLater(into!, this.#along(owner, state, node, chosenBefore));
    const whole = steps.length === 0 && WHOLE_CHANGES.has(does);
    if (whole && this.script.makes(node, root)) this.#madeAnew(root, state, node);
    const type = this.#writtenValue(root);
    const written = type !== null;
    const given =
      change.value === undefined
        ? values.none("the store only takes away")
        : this.naming.stored(this.#given(change.value, node), root, change.value);
    const known = whole || find(state.variables, root) !== null;
    const before = whole ? values.none("a sum of no parts") : this.#now(root, state, node);
    const made = this.#made(change, before, this.#checked(change, given, written), written);
    // (what no value passes a test to is lost where it joins the others, but counts for the place)
    const counted = values.counted(given);
    if (counted !== given && (!written || values.leavesOpen(type)) && !this.#waits())
      this.#take(root, this.#made(change, before, counted, written), node);
    // A function that ends without a return gives null (V30 §17).
    const taken =
      does === "give" || this.program.place(root).kind.kind === "result"
        ? this.#ownDefault(root, this.#accept(root, made, node))
        : this.#take(root, made, node);
    this.#blockGave(root, taken, node, steps);
    const changed = state.shown === null ? null : trees.of([root], values.none("only the key counts"));
    let shown = this.#undone(state, changed);
    if (state.shown !== null && whole && does === "put" && change.value !== undefined) {
      const parts = this.script.copied(change.value, state.shown, node);
      const copied = trees.each(
        parts,
        (own) => (own.unknown ? null : values.copied(values.stored(own))),
        this.#copied,
      );
      if (copied !== null) {
        const kept = trees.merge(copied, this.script.keyedBy(changed), trees.less);
        if (kept !== null) shown = trees.set(shown, root, values.of(OBJECT, { parts: kept }));
      }
    }
    if (!known) return shown === state.shown ? state : { ...state, shown };
    const position = change.position ?? -1;
    const held = position === taken.position ? taken : values.with(taken, { position });
    return { ...state, variables: trees.set(state.variables, root, held), shown };
  }

  readonly #copied = new Map<number, Variables>();

  /** What a store brings a variable without a written type, which checks what comes from outside. */
  #checked({ root, steps, does }: Resolved, given: Value, written: boolean): Value {
    if (written || !this.#checks(root)) return given;
    const { values } = this;
    const path = steps.map((step) => (step.op === "property" ? step.name : "element"));
    if (does === "add") path.push("element");
    return does === "put" || does === "add" || does === "addAll"
      ? values.checkedHere(given, path)
      : given;
  }

  /** A parameter's default is what its call brings it, as an argument is. */
  #ownDefault(place: PlaceId, value: Value): Value {
    return this.program.place(place).kind.kind === "parameter" ? this.#ownOf(place, value) : value;
  }

  /** What a variable holds after a change of it or of a part. */
  #made(change: Resolved, before: Value, given: Value, written: boolean): Value {
    const values = this.values;
    const { steps, does, elsewhere } = change;
    values.charge(steps.length);
    const made = changed(values, before, steps, (at) => {
      switch (does) {
        case "put":
        case "give":
          return written ? given : values.copied(given);
        case "add":
          return values.added(at, written ? given : values.copied(given), true);
        case "addAll": {
          const element = values.element(given);
          return values.unplaced(
            values.added(at, written ? element : values.copied(element), false),
          );
        }
        case "clear":
          return values.emptied(at);
        case "unplace":
          return values.unplaced(at);
        case "null":
          return this.naming.stored(values.of(NULL), change.root, null);
        case "text":
          return values.of(kindBits("string"));
      }
    });
    return elsewhere === true ? values.join(before, made) : made;
  }

  /** A variable is made anew: a block set before keeps the one it shares, with what it ever took where the walk gave up on it. */
  #madeAnew(place: PlaceId, state: State, node: FlowNode): void {
    if (find(this.script.kept, place) === null) return;
    if (find(state.variables, place) === this.values.undeclared) return;
    this.#holds(this.values.trees.set(null, place, this.#now(place, state, node)));
  }

  /** Adds what blocks set before may still hold. */
  #holds(variables: Variables): void {
    const { trees, sum } = this.values;
    const earlier = trees.merge(this.#earlier, variables, sum);
    if (earlier === this.#earlier) return;
    this.#earlier = earlier;
    this.#meanwhileChanged = this.#meanwhile !== null;
  }

  /** What a block's code gives a variable may be there at every later stop, also in a block that this code sets. */
  #blockGave(place: PlaceId, value: Value, node: FlowNode, steps: Change["steps"] = []): void {
    if (this.#draft || this.#in[node.id] === undefined || !this.script.blockReaches(node)) return;
    const given = this.#partAlone(value, steps);
    this.#blocksDid({ ...NOWHERE, variables: this.values.trees.set(null, place, given) });
  }

  /**
   * Of a changed value only the property the change leads to, or the collection on the way there: joined with what the
   * script holds, it leaves the other properties as they are.
   */
  // NOT KNOWN (at): `below` joins data from outside
  #partAlone(value: Value, steps: Change["steps"]): Value {
    const values = this.values;
    const names: string[] = [];
    let at = value;
    for (const step of steps) {
      const isObject = !at.unknown && (namedKinds(at) & ~NULL) === OBJECT && (at.marks & UNMET) === 0;
      if (!isObject || (step.op !== "property" && step.op !== "selection")) break;
      at = below(values, at, step);
      names.push(step.name);
    }
    return names.reduceRight(
      (part, name) => values.property(values.of(0), values.name(name), part),
      at,
    );
  }

  /**
   * Adds what a block's code stored or set to what may have happened wherever the script stopped. What the block did not
   * test itself says nothing against the tests there.
   */
  #blocksDid({ variables, blocks }: State): void {
    const { trees, sum } = this.values;
    const late = {
      variables: trees.merge(
        this.#late.variables,
        this.#ofNoCall(this.values.asked(this.values.doubtedAll(variables))),
        sum,
      ),
      blocks: trees.merge(this.#late.blocks, blocks, sum),
      shown: null,
    };
    if (late.variables === this.#late.variables && late.blocks === this.#late.blocks) return;
    this.#late = late;
    this.#lateChanges += this.#lateChanged ? 0 : 1;
    this.#lateChanged = true;
  }

  /** What a test shows of the path it names; of an element it is kept apart too, for a key may say which it was. */
  #shown(state: State, test: Test, truth: boolean): State {
    const values = this.values;
    const { root, steps, type, negated, keyed, element } = test;
    if (type.unknown || (keyed && element === undefined))
      return this.#doubtful(state, values.trees.of([root], values.none("only the key counts")));
    if (find(state.variables, root) === null && !this.program.isHost(root)) return state;
    const holds = truth !== negated;
    const node = this.#queue.at!;
    const before = this.#variable(root, state, node);
    const passed = (at: Value): Value =>
      holds ? values.passing(at, type) : values.failing(at, type);
    const shown = changed(
      values,
      before,
      steps,
      passed,
      true,
    );
    const left =
      shown === before
        ? state
        : {
            ...state,
            variables: values.trees.set(
              state.variables,
              root,
              this.#checks(root) ? values.heldBy(shown, root) : shown,
            ),
          };
    if (element === undefined) return left;
    const own = this.#follows(test, state, node)
      ? passed(this.#path(test.tested!, state, node))
      : values.unknown;
    const parts = values.trees.set(find(state.shown, root)?.parts ?? null, element.id, own);
    return { ...left, shown: values.trees.set(state.shown, root, values.of(OBJECT, { parts })) };
  }

  /**
   * Whether what a test shows of an element can be followed: its keys are plain, and what holds it is a list, a dict or an
   * object, which nothing else names. A part of a speaker or of a value the walk does not know may change by another name.
   */
  // NOT KNOWN (owner): a copy of data from outside has no other name (V30 §12)
  #follows({ element, tested }: Test, state: State, node: FlowNode): boolean {
    if (!element!.stable || tested === undefined) return false;
    const { projOf } = this.program;
    for (let step = projOf.get(tested); step !== undefined; step = projOf.get(step.owner)) {
      const owner = this.#path(step.owner, state, node);
      if (owner.unknown || (namedKinds(owner) & ~HOLDERS) !== 0) return false;
    }
    return true;
  }
}

const WHOLE_CHANGES: ReadonlySet<Change["does"]> = new Set(["put", "give", "null", "text"]);

const both = (state: State): Ways => ({ yes: state, no: state });

/** Whether a node's value is that of the condition before it, so that what each outcome shows passes through. */
function passes({ kind, expression }: FlowNode): boolean {
  return (
    kind === "expression" &&
    (expression?.kind === "parenthesizedExpression" ||
      (expression?.kind === "binaryExpression" &&
        (expression.operator === "and" || expression.operator === "or")))
  );
}

function ask<K>(asked: Map<K, Set<FlowNode>>, key: K, node: FlowNode): void {
  const nodes = asked.get(key);
  if (nodes === undefined) asked.set(key, new Set([node]));
  else nodes.add(node);
}
