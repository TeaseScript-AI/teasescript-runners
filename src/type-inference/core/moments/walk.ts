import type { TypeAnnotation } from "../../../ast.js";
import type { PlaceId } from "../../graph.js";
import { writtenOf } from "../contract.js";
import type { DefinitionIndex } from "../definitions.js";
import type { Callable, FlowNode, FlowRegion } from "../flow-graph/model.js";
import { type Allowed, kindBits, NULL, WHOLE } from "../narrowing/kind-bits.js";
import type { CoreProgram } from "../program.js";
import { Retained } from "../retained/retained.js";
import { Expressions, type Here } from "./expressions.js";
import { find, type Tree } from "./maps.js";
import { type Change, type Entering, Script, type Test } from "./script.js";
import { below, changed, chosenBefore, read } from "./steps.js";
import { typeValue } from "./types.js";
import { COLLECTIONS, OBJECT, SUMMED, UNKNOWN, UNMET, type Value, Values } from "./values.js";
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

/** A live edge from a node. */
interface Onward {
  readonly to: FlowNode;
  /** `FlowGraph.outcomeOf`. */
  readonly outcome: boolean | null;
  /** Whether it leads to an `and` or an `or` past its right operand, so that the left one decides it. */
  readonly decides: boolean;
}

interface Leads {
  readonly blocks: readonly FlowNode[];
  /** Where the script goes on, but for the callees and files it enters and the way back from them. */
  readonly on: readonly Onward[];
}

/**
 * How often a node or the blocks' changes take a changed state, and how often a node is asked again for a value it reads
 * elsewhere, before what still changes counts as not known: a change that comes round once more for each variable or
 * property of a ring ends here.
 */
const PATIENCE = 24;
/** How often a function may have been entered another way for a call to wait until it is left again (`#enter`). */
const WAITS = 3;
const NOWHERE: State = { variables: null, blocks: null };
const PARTS = COLLECTIONS | OBJECT;

/** What the walk found. */
export interface Found {
  /** What each expression gives where it stands, but for those no way leads to. */
  readonly seen: ReadonlyMap<PlaceId, Value>;
  /** What each variable, parameter and result ever took, or its written type. */
  readonly took: ReadonlyMap<PlaceId, Value>;
  /** The number a value's parts have a property's name by. */
  readonly names: ReadonlyMap<string, number>;
}

/** Walks a program, once. */
export function walk(program: CoreProgram, definitions: DefinitionIndex): Walked {
  return new Walk(program, definitions);
}

/** A finished walk. */
export interface Walked {
  found(): Found;
  /** The same walk once more, with each function entered as any call that may come may enter it (README, "Any call"). */
  ofAnyCall(): Walked;
  /** `Values.kindsFor` of a type as the source writes it. */
  kindsFor(value: Value, tested: TypeAnnotation): Allowed;
}

class Walk {
  readonly #values: Values;
  readonly #script: Script;
  readonly #expressions: Expressions;
  /** What each expression gave where it stands, over every way there. */
  readonly #seen = new Map<PlaceId, Value>();
  /** What each place ever took. */
  readonly #sums = new Map<PlaceId, Value>();
  /** The sums of the variables that a function reads though they are not its own, and whether one took more since. */
  #ever: Variables = null;
  #everGrew = false;
  #everChanges = 0;
  /** The calls that do what they do not do today (`#asToday`): a value that came once does not go again. */
  readonly #anew = new Set<FlowNode>();
  /** Whether what the other calls give and store is left to the table of today's calls by now (`#leaveToday`). */
  #leftToday = false;
  readonly #notKnown = new Map<number, Variables>();
  readonly #written = new Map<PlaceId, Value | null>();
  readonly #in: (Ways | undefined)[] = [];
  readonly #changes: Uint8Array;
  /** What holds where a call or a transfer enters its callees. */
  readonly #before = new Map<FlowNode, State>();
  /** What holds where a function is left, and where a region's code ends the running file (`FlowGraph.endingsOf`). */
  readonly #left = new Map<FlowRegion, State>();
  readonly #ended = new Map<FlowRegion, State>();
  readonly #endings = new Set<FlowNode>();
  /** Where each node leads, by its number, once it was asked (`#leadsFrom`). */
  readonly #leads: (Leads | undefined)[];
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
    private readonly definitions: DefinitionIndex,
    /** The walk of the calls there are, where this is the one of any call. */
    private readonly today: Walk | null = null,
  ) {
    this.#values =
      today === null ? new Values(() => program.work.charge("momentSteps")) : today.#values;
    this.#script = today === null ? new Script(program, definitions, this.#values) : today.#script;
    this.#expressions = new Expressions(this.#script, definitions, this.#values);
    const { flow } = program;
    this.#changes = new Uint8Array(flow.nodes.length);
    this.#asked = new Uint8Array(flow.nodes.length);
    this.#leads = new Array<Leads | undefined>(flow.nodes.length);
    for (const { kind, from, inBlock, into } of flow.entrances)
      if (kind === "label" && (inBlock || (from !== null && flow.blockCalled.has(from))))
        for (const file of into) this.#enteredByBlock.add(file);
    for (const region of flow.regions)
      for (const node of flow.endingsOf(region)) this.#endings.add(node);
    for (const { id, result, parameters } of program.functions) {
      const region = program.functionRegion(id);
      if (region === undefined) continue;
      this.#results.set(region, result);
      this.#parameters.set(region, parameters);
    }
    const script = this.#script;
    this.#queue = new WorkQueue(flow, (node) =>
      script.rankOf(node.region < 0 ? null : flow.callableOf(node.region)),
    );
    for (const node of flow.nodes) if (script.stops(node) !== null) this.#stops.push(node);
    this.#declareRest();
    this.#run();
  }

  /** A variable that nothing in the script gives a value, as a media block's own handle, holds what the graph says. */
  #declareRest(): void {
    const { program } = this;
    const values = this.#values;
    program.work.charge("momentSteps", program.places.length);
    for (const { id, kind } of program.places) {
      if (kind.kind !== "binding" || this.#script.defined.has(id) || program.isHost(id)) continue;
      let held = values.nothing;
      for (const { type } of program.hasOf.get(id) ?? [])
        held = values.join(held, typeValue(values, type));
      this.#sums.set(id, held === values.nothing ? values.unknown : held);
    }
  }

  public found(): Found {
    const seen = Retained.map<PlaceId, Value>("moments.seen");
    for (const [value, given] of this.#seen)
      if (this.#in[this.#script.nodeOf(value)!.id] !== undefined) seen.set(value, given);
    const took = Retained.map<PlaceId, Value>("moments.took");
    for (const { id, kind } of this.program.places)
      if (
        (kind.kind === "binding" || kind.kind === "parameter" || kind.kind === "result") &&
        this.#fills(id)
      )
        took.set(id, this.#took(id));
    return { seen, took, names: Retained.map("moments.names", this.#values.names) };
  }

  public ofAnyCall(): Walked {
    // (without a function there is no call)
    return this.#results.size === 0 ? this : new Walk(this.program, this.definitions, this);
  }

  public kindsFor(value: Value, tested: TypeAnnotation): Allowed {
    return this.#values.kindsFor(value, this.#script.asked(tested));
  }

  /** Whether anything that may run gives a place a value. */
  #fills(place: PlaceId): boolean {
    return (
      this.program.isHost(place) || this.#sums.has(place) || this.#writtenValue(place) !== null
    );
  }

  /** What a place may hold at any moment. */
  #took(place: PlaceId): Value {
    if (this.program.isHost(place)) return this.#values.outside;
    return this.#writtenValue(place) ?? this.#sums.get(place) ?? this.#values.nothing;
  }

  #run(): void {
    const { trees, nothing } = this.#values;
    // (what a block reads is undeclared until it is declared, not unknown)
    const read = [...trees.entries(this.#script.blockNames)].map(([place]) => place);
    const variables = trees.of(
      read.filter((place) => !this.program.isHost(place)),
      nothing,
    );
    this.#arrive(this.program.flow.program.entry, both({ variables, blocks: null }));
    for (;;) {
      for (let node = this.#queue.next(); node !== undefined; node = this.#queue.next())
        this.#visit(node);
      if (
        !this.#blocksBegan() &&
        !this.#queue.again() &&
        !this.#settled() &&
        !this.#tellAskers() &&
        !this.#enterAgain() &&
        !this.#blocksRan() &&
        !this.#leaveToday() &&
        !this.#readApart() &&
        !this.#countUnmet()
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

  /** What every block begins with, whichever stop it begins at. */
  #begun(): Variables {
    const values = this.#values;
    return values.begun(values.trees.merge(this.#meanwhile!.variables, this.#earlier, values.laid));
  }

  /**
   * Lets the blocks begin that a block's code set, before the nodes that wait for `again`: a chain of them, each set by the
   * one before it, is found link by link and what it changed is handed on once. Whether there was one.
   */
  #blocksBegan(): boolean {
    if (this.#meanwhile === null || this.#unbegun.length === 0) return false;
    const { trees, sum } = this.#values;
    const blocks = trees.merge(this.#meanwhile.blocks, this.#late.blocks, sum);
    const state = { variables: this.#begun(), blocks };
    for (const region of this.#unbegun.splice(0))
      this.#arrive(this.program.flow.regions[region]!.entry, both(state));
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
      const state = { variables: this.#begun(), blocks };
      for (const [region] of this.#values.trees.entries(blocks))
        this.#arrive(flow.regions[region]!.entry, both(state));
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
        (this.#script.valuesAt(node).length > 0 ||
          this.#script.changesAt(node).length > 0 ||
          this.#script.enteringAt(node) !== undefined)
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

  // Ways

  #joined(a: State | null, b: State | null): State | null {
    if (a === null || b === null || a === b) return a ?? b;
    const { trees, met, sum } = this.#values;
    const variables = trees.merge(a.variables, b.variables, met);
    const blocks = trees.merge(a.blocks, b.blocks, sum);
    return variables === a.variables && blocks === a.blocks ? a : { variables, blocks };
  }

  #arrive(node: FlowNode, ways: Ways): void {
    // (code that cannot run changes nothing in the code that runs, ADR 0021 rule 1.11)
    if (!node.mayRun) return;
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
    if (known === null || next === null || known.variables === next.variables) return next;
    const { trees } = this.#values;
    const variables =
      changes > 2 * PATIENCE ? null : trees.merge(known.variables, next.variables, trees.agreed);
    return { ...next, variables };
  }

  #visit(node: FlowNode): void {
    this.program.work.charge("momentSteps");
    const { flow } = this.program;
    const script = this.#script;
    const ways = this.#in[node.id];
    let state = ways === undefined ? NOWHERE : this.#joined(ways.yes, ways.no)!;
    if (ways !== undefined && node.kind === "function-entry") state = this.#atAnyMoment(state);
    const test = script.testAt(node);
    if (test !== undefined && flow.testAt(node) === null) state = this.#tested(state, test, true);
    for (const value of script.valuesAt(node)) this.#read(value, state, node);
    for (const change of script.changesAt(node))
      state = this.#change(state, this.#resolved(change, node), node);
    const entering = script.enteringAt(node);
    if (ways === undefined) {
      // (rule 1.11 counts the call before it as one that comes back, so what this one passes counts)
      if (entering !== undefined) this.#accepted(entering, node);
      return;
    }
    const { expression } = node;
    // (a function of the host's own may change what is the host's)
    if (expression?.kind === "callExpression" && expression.callee.kind === "identifier")
      state = this.#hostRan(state);
    state = this.#blocksSet(state, node);
    if (script.stops(node) !== null) state = this.#stopped(state, node);
    if (this.#endings.has(node)) this.#end(node, state);
    const left = node.kind === "function-exit" ? flow.callableOf(node.region) : null;
    if (left !== null) this.#leave(left, state, node);
    if (entering !== undefined) this.#enter(node, entering, state);
    const jump = script.jumpAt(node);
    if (jump?.kind === "file") this.#start(node, jump.files, state);
    this.#goOn(node, this.#outcomes(node, ways, state, test));
  }

  /** What holds after a node where its value is true, and where it is false. */
  #outcomes(node: FlowNode, ways: Ways, state: State, test: Test | undefined): Ways {
    const { expression } = node;
    if (test !== undefined && this.program.flow.testAt(node) !== null)
      return { yes: this.#tested(state, test, true), no: this.#tested(state, test, false) };
    if (node.kind !== "expression" || expression === undefined) return both(state);
    // (the last node of a parameter's default also gives the parameter its value, and nothing branches on it)
    if (this.#script.changesAt(node).length > 0) return both(state);
    if (expression.kind === "unaryExpression" && expression.operator === "not")
      return { yes: ways.no, no: ways.yes };
    return passes(node) ? ways : both(state);
  }

  #leadsFrom(node: FlowNode): Leads {
    return (this.#leads[node.id] ??= this.#leadsOf(node));
  }

  #leadsOf(node: FlowNode): Leads {
    const { flow } = this.program;
    const entering = this.#script.enteringAt(node);
    const enters = entering !== undefined || this.#script.jumpAt(node)?.kind === "file";
    const blocks: FlowNode[] = [];
    const on: Onward[] = [];
    for (const to of flow.successors(node)) {
      if (flow.isDeadEdge(node, to)) continue;
      if (to.kind === "handler-entry") blocks.push(to);
      else if (
        to !== entering?.site.callOut &&
        !(enters && (to.kind === "function-entry" || to.kind === "file-entry"))
      )
        on.push({ to, outcome: flow.outcomeOf(node, to), decides: passes(to) });
    }
    return { blocks, on };
  }

  #goOn(node: FlowNode, ways: Ways): void {
    if (node.statement?.kind === "gotoStatement" && ways.yes !== null) {
      // (the file's own code goes on, with the tests it made before the body it leaves was run)
      const variables = this.#values.asked(ways.yes.variables);
      ways = both({ ...ways.yes, variables });
    }
    for (const { to, outcome, decides } of this.#leadsFrom(node).on) {
      if (outcome === null) this.#arrive(to, ways);
      else {
        const state = outcome ? ways.yes : ways.no;
        if (state === null) continue;
        this.#arrive(to, {
          yes: decides && !outcome ? null : state,
          no: decides && outcome ? null : state,
        });
      }
    }
  }

  // Calls

  #within(state: State, names: Variables): State {
    const { trees } = this.#values;
    return { variables: trees.merge(state.variables, names, trees.within), blocks: state.blocks };
  }

  /** Enters a call's callees with what their code names, a function's body with none of the tests around the call (V30 §13). */
  #enter(node: FlowNode, entering: Entering, state: State): void {
    this.#before.set(node, state);
    this.#entered.set(node, entering);
    const values = this.#values;
    const given = this.#accepted(entering, node);
    let settles = false;
    for (const callee of entering.site.callees) {
      const { names, stops } = this.#script.reachOf(callee);
      let { variables } = this.#within(state, names);
      if (callee.kind === "function") {
        variables = values.begun(variables);
        const parameters = this.#parameters.get(callee) ?? [];
        this.program.work.charge("momentSteps", parameters.length);
        for (const parameter of parameters) {
          // (one left out has its default, which its own node gives)
          const any = this.#anyPassed(parameter);
          let value = given.get(parameter) ?? any ?? values.nothing;
          // (the calls that are read as their argument never enter the body: what they give may be there at any call)
          if (any === null && this.#script.relaying.has(parameter))
            value = this.#sum(parameter, node) ?? values.unknown;
          this.#madeAnew(parameter, state, node);
          variables = values.trees.set(variables, parameter, value);
          if (given.has(parameter)) this.#blockGave(parameter, value, node);
        }
      }
      // (a callee that never stops runs no block, so what is set by now says nothing to it)
      this.#arrive(callee.entry, both({ variables, blocks: stops ? state.blocks : null }));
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

  // Any call

  /** What any call may pass a parameter: any kind where no type is written, else what the type leaves open. */
  #anyPassed(place: PlaceId): Value | null {
    if (this.today === null || this.program.place(place).kind.kind !== "parameter") return null;
    const written = this.#writtenValue(place);
    return written === null ? this.#values.any : this.#values.opened(written);
  }

  /** What a function's body begins with where a call may come at any moment: a variable that is not its own as it ever is. */
  #atAnyMoment(state: State): State {
    if (this.today === null) return state;
    const { trees } = this.#values;
    const { outer } = this.#script;
    // (one that a ring of functions still changes after so many rounds is not known)
    const ever = this.#everChanges > PATIENCE ? null : this.#ever;
    const variables = trees.merge(
      trees.merge(state.variables, outer, trees.less),
      ever,
      trees.over,
    );
    return { ...state, variables };
  }

  /** Has the functions' bodies begin again once a variable that is not their own took more; whether there were any. */
  #enterAgain(): boolean {
    if (!this.#everGrew || this.#everChanges > PATIENCE) return false;
    this.#everGrew = false;
    this.#everChanges += 1;
    for (const { entry } of this.#results.keys())
      if (this.#in[entry.id] !== undefined) this.#queue.add(entry);
    return this.#queue.waiting;
  }

  /**
   * What holds after a call today, where no other call has a say in that: what it gives and stores follows from what the
   * script passes there (V30 §17). `undefined` where it passes a value that it does not pass today, and in a function
   * where its callee takes nothing, so that what it does hangs on the other variables alone.
   */
  #asToday(callIn: FlowNode, entering: Entering): State | undefined {
    const { today } = this;
    if (today === null || this.#anew.has(callIn)) return undefined;
    if (!this.#leftToday && this.#bringsNew(callIn, entering, today)) {
      this.#anew.add(callIn);
      return undefined;
    }
    const after = today.#in[entering.site.callOut.id];
    return after === undefined ? undefined : this.#joined(after.yes, after.no)!;
  }

  #bringsNew(callIn: FlowNode, { site, call }: Entering, today: Walk): boolean {
    const values = this.#values;
    let brings =
      this.program.flow.regions[site.caller]?.kind === "function" &&
      site.callees.every((callee) => (this.#parameters.get(callee)?.length ?? 0) === 0);
    call?.eachArgument((_, _parameter, value) => {
      const now = today.#seen.get(value) ?? values.nothing;
      const given = this.#operand(value, callIn);
      if (given === now || (given.marks & (UNKNOWN | SUMMED)) !== 0) return;
      brings ||= now === values.unknown || values.join(now, given) !== now;
    });
    return brings;
  }

  /**
   * Has the calls of today give and store what is not known, once no other call comes to pass anything new: the table of
   * today's calls speaks for those. Until then a loop can still bring such a call a new value, which this must not hide.
   */
  #leaveToday(): boolean {
    if (this.today === null || this.#leftToday) return false;
    this.#leftToday = true;
    for (const [callIn, entering] of this.#entered)
      if (!this.#anew.has(callIn)) this.#return(callIn, entering);
    return this.#queue.waiting;
  }

  /** What each parameter takes of a call's arguments. */
  #accepted({ call }: Entering, node: FlowNode): ReadonlyMap<PlaceId, Value> {
    const given = new Map<PlaceId, Value>();
    call?.eachArgument((_, parameter, value) => {
      if (parameter === undefined) return;
      const copy = this.#values.copied(this.#given(value, node));
      given.set(parameter, this.#accept(parameter, copy));
    });
    return given;
  }

  /** Continues in other files, which end for the caller of this one. */
  #start(node: FlowNode, files: readonly Callable[], state: State): void {
    this.#before.set(node, state);
    for (const file of files) {
      ask(this.#startedFrom, file, node);
      this.#arrive(file.entry, both(this.#within(state, this.#script.reachOf(file).names)));
      const ended = this.#ended.get(file);
      if (ended !== undefined) this.#endAfter(node, ended, file);
    }
  }

  /** The caller goes on with what its callees left, or those of them that left it another way than before. */
  #return(callIn: FlowNode, entering: Entering, left = entering.site.callees): void {
    const { site } = entering;
    const changed = this.#settling.delete(callIn) ? site.callees : left;
    const before = this.#before.get(callIn)!;
    if (this.program.flow.isDeadEdge(site.callIn, site.callOut)) return;
    this.program.work.charge("momentSteps", changed.length);
    let joined: State | null = site.callees.length === 0 ? before : null;
    const asToday = this.#asToday(callIn, entering);
    for (const callee of changed) {
      const end = asToday ?? (callee.kind === "file" ? this.#ended : this.#left).get(callee);
      if (end !== undefined)
        joined = this.#joined(
          joined,
          this.#after(before, end, callee, site.caller, this.#leftToday && end === asToday),
        );
    }
    if (joined !== null) this.#arrive(site.callOut, both(joined));
  }

  /** The caller's state after a callee: what the callee may have changed is as the callee left it, or not known. */
  #after(before: State, end: State, callee: Callable, caller: number, notKnown = false): State {
    const values = this.#values;
    const { trees } = values;
    const { flow } = this.program;
    const reach = this.#script.reachOf(callee);
    const result = this.#results.get(callee);
    // (each entry into a file has its own variables, and what it called had theirs: V30 §29)
    const writes =
      callee.kind === "file"
        ? trees.merge(reach.writes, this.#script.own, trees.less)
        : reach.writes;
    const names = result === undefined ? writes : trees.set(writes, result, values.nothing);
    let taken = trees.merge(end.variables, names, trees.within);
    // (what a function did not test itself says nothing against what a file's own code tested before the call)
    if (flow.regions[caller]?.kind === "file") taken = values.asked(taken);
    if (notKnown) taken = trees.each(names, () => values.unknown, this.#notKnown);
    const kept = trees.merge(before.variables, names, trees.less);
    const variables = trees.merge(kept, taken, trees.over);
    const after = { variables, blocks: trees.merge(before.blocks, end.blocks, values.sum) };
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

  /** A call or an entry is left: a block it set keeps its variables as they are then, whatever another one does (V30 §14). */
  #keep(callee: Callable, state: State, node: FlowNode): void {
    const { trees } = this.#values;
    const { keeps } = this.#script.reachOf(callee);
    this.#holds(trees.merge(state.variables, keeps, trees.within));
    for (const [place] of trees.entries(trees.merge(keeps, state.variables, trees.less)))
      this.#madeAnew(place, state, node);
  }

  /** The code of a node's region ends the running file there: the file's caller goes on, whatever called the region. */
  #end(node: FlowNode, state: State): void {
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
    const { trees, nothing } = this.#values;
    const set = this.#leadsFrom(node).blocks;
    if (set.length === 0) return state;
    const blocks = set.reduce((sum, { region }) => trees.set(sum, region, nothing), state.blocks);
    if (this.program.blockReachable(node)) {
      for (const { id, region } of set) if (this.#in[id] === undefined) this.#unbegun.push(region);
      this.#blocksDid({ variables: null, blocks });
    }
    return blocks === state.blocks ? state : { ...state, blocks };
  }

  /** What the host may have changed while it ran is not known any more. */
  #hostRan(state: State): State {
    const { trees } = this.#values;
    const variables = trees.merge(state.variables, this.#script.hosts, trees.less);
    return variables === state.variables ? state : { ...state, variables };
  }

  /** What holds after the script stopped: what the blocks may change is as it was or as they left it. */
  #ran(state: State): State {
    const { trees, laid, sum } = this.#values;
    const after = this.#hostRan(state);
    if (after.blocks === null) return after;
    const blocks = trees.merge(after.blocks, this.#late.blocks, sum);
    const variables =
      this.#lateChanges > PATIENCE
        ? trees.merge(after.variables, this.#late.variables, trees.less)
        : trees.merge(after.variables, this.#late.variables, laid);
    return variables === after.variables && blocks === after.blocks ? after : { variables, blocks };
  }

  #stopped(state: State, node: FlowNode): State {
    const after = this.#ran(state);
    if (after.blocks === null) return after;
    const seen = this.#within(after, this.#script.blockNames);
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

  #read(value: PlaceId, state: State, node: FlowNode): void {
    const values = this.#values;
    let given = this.#expressions.valueOf(value, this.#here(state, node));
    // (a call of an identity function is read as its argument: the function's places take it all the same, V30 §11)
    for (const place of this.#script.relayedBy(value)) {
      this.#add(place, values.stored(given));
      given = this.#typed(place, given, node);
    }
    // (which element a test by a key showed something of is not followed)
    if (this.#script.testedByKey(value))
      given = values.with(given, { marks: given.marks | SUMMED });
    if (this.#seen.get(value) === given) return;
    this.#seen.set(value, given);
    const runs = this.#in[node.id] !== undefined;
    for (const reader of this.#readers.get(value) ?? [])
      if (reader !== node && (runs || this.#in[reader.id] === undefined)) this.#askAgain(reader);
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
    const script = this.#script;
    const operand = (value: PlaceId): Value => this.#operand(value, node);
    return {
      variable: (place) => this.#variable(place, state, node),
      operand,
      // (what stood before code that ran since is a copy, or a place that is read again where its variable stands, V30 §5:
      // which of the two is not asked, so it may be either)
      receiver: (value) => {
        const from = script.nodeOf(value);
        if (from === undefined || !script.changedBetween(from, node)) return operand(value);
        const { root, steps } = script.pathOf(value);
        const again = read(this.#values, this.#variable(root, state, node), chosenBefore(steps));
        return this.#values.join(operand(value), again);
      },
      returned: (result) => this.#variable(result, state, node),
    };
  }

  /** What an operand gave at its own node; where that is another, this one is asked again when it changes. */
  #operand(value: PlaceId, node: FlowNode): Value {
    const at = this.#script.nodeOf(value);
    if (at === undefined) return this.#values.unknown;
    if (at !== node) {
      if (this.#tired(node)) return this.#values.unknown;
      ask(this.#readers, value, node);
    }
    // (code no way leads to gives code that runs nothing)
    const arrives = this.#in[at.id] !== undefined || this.#in[node.id] === undefined;
    return (arrives ? this.#seen.get(value) : undefined) ?? this.#values.nothing;
  }

  /** What a variable gives a read. */
  #variable(place: PlaceId, state: State, node: FlowNode): Value {
    // (of a result what is written is the contract, whatever the body gives today, and whether it returned yet)
    if (this.program.place(place).kind.kind === "result") {
      const written = this.#writtenValue(place);
      if (written !== null) return written;
    }
    return this.#typed(place, this.#now(place, state, node), node);
  }

  /** What a variable holds; what it ever took where this moment is not known. */
  #now(place: PlaceId, state: State, node: FlowNode): Value {
    const values = this.#values;
    const known = find(state.variables, place);
    if (known !== null) return known;
    if (this.program.isHost(place)) return values.outside;
    const took = this.#sum(place, node);
    if (took === null) return values.unknown;
    // (not carried, so read as it ever was: what the graph alone gives, as a media block's handle, and a parameter whose
    // calls never come back)
    if (!this.#script.defined.has(place)) return took;
    return values.with(took, { marks: took.marks | SUMMED });
  }

  /** What a place ever took, for a node that is asked again when it takes more; `null` where that came too often. */
  #sum(place: PlaceId, node: FlowNode): Value | null {
    if (this.#writtenValue(place) === null && this.#tired(node)) return null;
    ask(this.#askers, place, node);
    return this.#took(place);
  }

  /** A value as its place's type gives it: a written place's store has done that. */
  #typed(place: PlaceId, value: Value, node: FlowNode): Value {
    if (this.program.isHost(place) || this.#writtenValue(place) !== null) return value;
    if ((value.kinds & (PARTS | WHOLE)) === 0) return value;
    const sum = this.#sum(place, node);
    if (sum === null) return this.#values.unknown;
    const read = this.#values.widened(value, sum);
    // (what any call may pass says nothing of a number's width: a place is at least as wide as it is today)
    const now = this.today === null ? this.#values.unknown : this.today.#took(place);
    return now === this.#values.unknown ? read : this.#values.widened(read, now);
  }

  #writtenValue(place: PlaceId): Value | null {
    let known = this.#written.get(place);
    if (known === undefined) {
      const term = writtenOf(this.program.place(place).kind);
      this.#written.set(place, (known = term === null ? null : typeValue(this.#values, term)));
    }
    return known;
  }

  // Stores

  /** What a store or a call hands on of an operand: a copy. */
  #given(value: PlaceId, node: FlowNode): Value {
    return this.#values.stored(this.#operand(value, node));
  }

  /** What a place holds once it has taken `value`. */
  #take(place: PlaceId, value: Value): Value {
    const values = this.#values;
    const written = this.#writtenValue(place);
    const taken = written === null ? value : values.fitted(value, written);
    this.#add(place, taken);
    return taken;
  }

  /** What a parameter holds of what its call gives, or a result of what is returned: what is written is the contract. */
  #accept(place: PlaceId, value: Value): Value {
    const any = this.#anyPassed(place);
    if (any !== null) {
      this.#add(place, any);
      return any;
    }
    const written = this.#writtenValue(place);
    return this.#take(place, written === null || value === this.#values.nothing ? value : written);
  }

  /** Adds a value to what its place ever took. */
  #add(place: PlaceId, value: Value): void {
    if (this.#values.counted(value) !== value && this.#waits()) return;
    const known = this.#sums.get(place) ?? this.#values.nothing;
    const sum = this.#values.join(known, this.#values.timeless(value));
    if (sum === known) return;
    this.#sums.set(place, sum);
    if (this.today !== null && find(this.#script.outer, place) !== null) {
      this.#ever = this.#values.trees.set(this.#ever, place, sum);
      this.#everGrew = true;
    }
    if (this.#askers.has(place)) this.#grown.add(place);
  }

  /** Asks the nodes again that read what a place ever takes, once for all that it took meanwhile; whether there were any. */
  #tellAskers(): boolean {
    for (const place of this.#grown) {
      const askers = this.#askers.get(place)!;
      // (each asks again where it reads the place again)
      this.#askers.delete(place);
      this.program.work.charge("momentSteps", askers.size);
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
    if (steps.length === 0 || !this.#script.changedBetween(start, node)) return change;
    return { ...change, steps: chosenBefore(steps), elsewhere: true };
  }

  /** Whether a value that passes may still come to the node being visited, which is then asked again (`#countUnmet`). */
  #waits(): boolean {
    if (!this.#unmetCounts) this.#unmet.add(this.#queue.at!);
    return !this.#unmetCounts;
  }

  #change(state: State, change: Resolved, node: FlowNode): State {
    const values = this.#values;
    const { trees } = values;
    const { root, steps, does } = change;
    const whole = steps.length === 0 && WHOLE_CHANGES.has(does);
    if (whole && this.#script.makes(node, root)) this.#madeAnew(root, state, node);
    const written = this.#writtenValue(root) !== null;
    const given = change.value === undefined ? values.nothing : this.#given(change.value, node);
    const known = whole || find(state.variables, root) !== null;
    const before = whole ? values.nothing : this.#now(root, state, node);
    const made = this.#made(change, before, given, written);
    // (what no value passes a test to is lost where it joins the others, but counts for the place)
    const counted = values.counted(given);
    if (counted !== given && !written && !this.#waits())
      this.#add(root, this.#made(change, before, counted, written));
    const taken = does === "give" ? this.#accept(root, made) : this.#take(root, made);
    this.#blockGave(root, taken, node, steps);
    return known ? { ...state, variables: trees.set(state.variables, root, taken) } : state;
  }

  /** What a variable holds after a change of it or of a part. */
  #made(change: Resolved, before: Value, given: Value, written: boolean): Value {
    const values = this.#values;
    const { steps, does, elsewhere } = change;
    this.program.work.charge("momentSteps", steps.length);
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
          return values.of(NULL);
        case "text":
          return values.of(kindBits("string"));
      }
    });
    return elsewhere === true ? values.join(before, made) : made;
  }

  /** A variable is made anew: a block set before keeps the one it shares, with what it ever took where the walk gave up on it. */
  #madeAnew(place: PlaceId, state: State, node: FlowNode): void {
    if (find(this.#script.kept, place) === null) return;
    this.#holds(this.#values.trees.set(null, place, this.#now(place, state, node)));
  }

  /** Adds what blocks set before may still hold. */
  #holds(variables: Variables): void {
    const { trees, sum } = this.#values;
    const earlier = trees.merge(this.#earlier, variables, sum);
    if (earlier === this.#earlier) return;
    this.#earlier = earlier;
    this.#meanwhileChanged = this.#meanwhile !== null;
  }

  /** What a block's code gives a variable may be there at every later stop, also in a block that this code sets. */
  #blockGave(place: PlaceId, value: Value, node: FlowNode, steps: Change["steps"] = []): void {
    if (this.#in[node.id] === undefined || !this.program.blockReachable(node)) return;
    const given = this.#partAlone(value, steps);
    this.#blocksDid({ variables: this.#values.trees.set(null, place, given), blocks: null });
  }

  /**
   * Of a changed value only the property the change leads to, or the collection on the way there: joined with what the
   * script holds, it leaves the other properties as they are.
   */
  #partAlone(value: Value, steps: Change["steps"]): Value {
    const values = this.#values;
    const names: string[] = [];
    let at = value;
    for (const step of steps) {
      const isObject = (at.kinds & ~NULL) === OBJECT && (at.marks & UNMET) === 0;
      if (!isObject || (step.op !== "property" && step.op !== "selection")) break;
      at = below(values, at, step);
      names.push(step.name);
    }
    return names.reduceRight(
      (part, name) => values.property(values.of(0), values.name(name), part),
      at,
    );
  }

  /** Adds what a block's code stored or set to what may have happened wherever the script stopped. */
  #blocksDid({ variables, blocks }: State): void {
    const { trees, sum } = this.#values;
    const late = {
      variables: trees.merge(this.#late.variables, variables, sum),
      blocks: trees.merge(this.#late.blocks, blocks, sum),
    };
    if (late.variables === this.#late.variables && late.blocks === this.#late.blocks) return;
    this.#late = late;
    this.#lateChanges += this.#lateChanged ? 0 : 1;
    this.#lateChanged = true;
  }

  /** What a test shows of the path it names: nothing where a key says which element it tested. */
  #tested(state: State, { root, steps, type, negated, keyed }: Test, truth: boolean): State {
    const values = this.#values;
    if (keyed || (find(state.variables, root) === null && !this.program.isHost(root))) return state;
    const holds = truth !== negated;
    const before = this.#variable(root, state, this.#queue.at!);
    const shown = changed(
      values,
      before,
      steps,
      (at) => (holds ? values.passing(at, type) : values.failing(at, type)),
      true,
    );
    return shown === before
      ? state
      : { ...state, variables: values.trees.set(state.variables, root, shown) };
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
