import type { Expression, Statement, SwitchStatement } from "../../../ast.js";
import type { SourceSite } from "../../graph.js";
import type { CorePass } from "../answers.js";
import { joinParts, keepText, type WorkLedger } from "../budget.js";
import type { FlowNode } from "../flow-graph.js";
import { REASON, type Item, type ItemTag } from "../items.js";
import type { Work } from "../solver.js";
import { each, some, sorted, steps } from "../charged-iteration.js";
import {
  caseTestForms,
  locationOf,
  peel,
  removes,
  stablePath,
  switchForms,
  testForms,
  type NarrowingForm,
  type NarrowingIndex,
} from "./narrowings.js";
import {
  countIn,
  lowerBound,
  type StatementTree,
  type TreeBlock,
  type TreeStatement,
} from "./statement-tree.js";

/** Where a statement stands: its block and index, from a callable's body down (a definition before the body: -1). */
export interface Place {
  readonly block: TreeBlock;
  readonly index: number;
}

/** How far a condition's part's truth or falsity guards: an offset, and whether to the arms (`#conditionFacts`). */
interface Guarding {
  readonly to: number;
  /** Whether it reaches the statement's `then` arm or loop body (`then`), its `else` arm or way past (`else`). */
  readonly arm: "then" | "else" | null;
}

/**
 * A condition's test as a fact (`RouteTests.#conditionFacts`): the tested text, the form it proves, and where it
 * guards: within the condition from the test's end up to `to`, and the `then` arm (or a loop's body) or the `else`
 * arm (or the way past); a `switch` case's, its arm from the start alone.
 */
interface ConditionFact {
  /** The tested read's refined location (`locationOf`), where it is a stable path. */
  readonly location: string | null;
  readonly form: NarrowingForm;
  readonly from: number;
  readonly to: number;
  /** It guards the `then` arm or a loop's body (the condition's truth). */
  readonly holding: boolean;
  /** It guards the `else` arm or the way past (the condition's falsity). */
  readonly otherwise: boolean;
  /** The `switch` arm it guards (`SwitchForms.knows`), `null` for a condition's. */
  readonly arm: number | null;
}

/** An `if`'s or a `while`'s condition's facts, or a `switch`'s cases', in walk order and by tested text. */
interface ConditionFacts {
  readonly list: readonly ConditionFact[];
  readonly byText: ReadonlyMap<string, readonly ConditionFact[]>;
}

/**
 * A text's tests of one offending kind (`RouteTests.#tests`): the arms a condition's test of the needed form
 * guards from their start, and per block the indexes (sorted) of its statements every route past which passed one.
 */
interface TextTests {
  readonly entered: Set<TreeBlock>;
  readonly passed: Map<number, number[]>;
}

/**
 * Whether a statement chooses one of its arms as an `if` does: an `if`, or a `switch`, whose case runs alone and in
 * which `break` and `continue` behave as in an `if` (V30 §32).
 */
function branches(statement: TreeStatement, work: WorkLedger): boolean {
  work.charge("indexSteps");
  const kind = statement.statement.kind;
  return kind === "ifStatement" || kind === "switchStatement";
}

/** The statements that leave the code after them for good on every route through them (`RouteTests.#ends`). */
const ENDING: ReadonlySet<string> = new Set([
  "returnStatement",
  "exitStatement",
  "endStatement",
  "gotoStatement",
  "breakStatement",
  "continueStatement",
]);

/**
 * Whether a statement of each kind may stand before a promoting route's use, or after its writer within its arm, in a
 * program the default holds (#1938): one entry per kind, so a kind the language gains fails the type check until it is
 * classified. A compound statement passes where every statement it holds does, and a statement holding a call of a
 * function or a file, or a handler's declaration, never does (`feasibility`).
 */
const PASSABLE: Readonly<Record<Statement["kind"], boolean>> = {
  speakerDeclaration: true,
  speakerSetterStatement: true,
  sayStatement: true,
  showButtonStatement: false,
  waitStatement: true,
  timerStatement: true,
  showImageStatement: true,
  hideImageStatement: true,
  showCameraStatement: true,
  hideCameraStatement: true,
  showPopupStatement: true,
  openUrlStatement: true,
  exportTextStatement: true,
  showPermanentButtonStatement: false,
  playMediaStatement: true,
  stopAudioStatement: true,
  saveStatement: true,
  deleteStatement: true,
  exitStatement: false,
  endStatement: false,
  labelStatement: false,
  gotoStatement: false,
  callFileStatement: false,
  letStatement: true,
  globalStatement: true,
  assignmentStatement: true,
  ifStatement: true,
  switchStatement: true,
  repeatStatement: false,
  forStatement: false,
  whileStatement: false,
  breakStatement: false,
  continueStatement: false,
  functionDeclaration: true,
  returnStatement: false,
  expressionStatement: true,
};

/** The tree's blocks that end on every route through them, and per block its labels' indexes (`#ends`). */
interface Endings {
  readonly ending: Set<TreeBlock>;
  readonly labels: Map<number, number[]>;
}

type ArmFeasibility = "feasible" | "infeasible" | "unavailable";

/**
 * In a program that holds an arm no run is proved to enter, the arms the route rule's corridor passes through none of
 * (#1938, `RouteTests.feasibility`).
 */
export interface Feasibility {
  /** The live arms of tested `if`s, `switch`es and `while` bodies that are `infeasible` or `unavailable`. */
  readonly unentered: ReadonlySet<TreeBlock>;
  /** The statements that own such an arm. */
  readonly owners: readonly TreeStatement[];
  /** The bodies of the program's files: a promoting route stands in one. */
  readonly files: ReadonlySet<TreeBlock>;
  /**
   * Per block, the indexes (sorted) of its statements a promoting route may not pass: one `PASSABLE` refuses, or one
   * that holds, at any depth, such a statement, a call of a function or a file, or a handler's declaration.
   */
  readonly hazards: ReadonlyMap<number, readonly number[]>;
  /**
   * `hazards` for an entry route (r4-451, under the program default): a statement inside an `infeasible` arm marks no
   * statement above that arm; marks from its owner's own expressions, its entered arms and `unavailable` arms stay.
   */
  readonly entryHazards: ReadonlyMap<number, readonly number[]>;
  /**
   * The statements whose own expressions, not their arms', hold a call of a function or a file or a handler's
   * declaration: a condition, a subject, a stored value, a statement's call. A route evaluates the own expressions of
   * every statement of its chains before going on.
   */
  readonly headed: ReadonlySet<TreeStatement>;
}

/** A condition's own guards of a text and kind (`#ownGuarded`): their starts sorted, and the furthest end by each. */
interface OwnGuards {
  readonly from: readonly number[];
  readonly reach: readonly number[];
}

/** Whether a form removes every kind of an arm's items, none `unknown`. */
function leavesNone(form: NarrowingForm, items: readonly Item[], work: WorkLedger): boolean {
  work.charge("eventSteps");
  return !some(
    work,
    "eventSteps",
    items,
    (item) => item.tag === "unknown" || !removes(form, item.tag, work),
  );
}

/** The route rule's condition tests of one pass, each built on its first query. */
export class RouteTests {
  #tested: Map<string, TreeStatement[]> | null = null;
  /** Per (text, offending kind), its tests (`#tests`). */
  readonly #textTests = new Map<string, TextTests>();
  /** Per `if` or `while`, its condition's own guards by (text, offending kind) (`#ownGuarded`). */
  readonly #own = new Map<TreeStatement, Map<string, OwnGuards>>();
  /** The blocks that end and the labels (`#ends`), made on the first query. */
  #endings: Endings | null = null;
  /** The `if`s and `switch`es with a fact (`#testing`). */
  readonly #branching: TreeStatement[] = [];
  /** The program's `while`s whose conditions hold a test (`#testing`). */
  readonly #whiles: TreeStatement[] = [];
  /**
   * In a program the default holds, the arms its corridors pass through none of; `null` elsewhere, where every route
   * query is unrestricted.
   */
  protected feasible: Feasibility | null = null;
  /** Whether the route rule's default holds (`defaultHolds`), made on the first query. */
  #holds: boolean | null = null;
  /** Per arm, its feasibility: infeasible, unavailable evidence, or feasible (`#infeasible`). */
  readonly #infeasibleArms = new Map<TreeBlock, ArmFeasibility>();
  readonly #emptiedArms = new Map<TreeStatement, ReadonlySet<TreeBlock>>();
  /** Per `switch`, whether it has a live arm (`#pruned`). */
  readonly #pruning = new Map<TreeStatement, boolean>();
  readonly #conditions = new Map<TreeStatement, ConditionFacts | null>();
  /** The program's ledger. */
  readonly #work: WorkLedger;

  public constructor(
    protected readonly pass: CorePass,
    protected readonly index: NarrowingIndex,
    protected readonly tree: StatementTree,
  ) {
    pass.program.work.charge("indexSteps");
    this.#work = pass.program.work;
  }

  /**
   * The tested-producer rule's one decision (V30 §13, r4-444): whether a check removing `tag` from `text` stands
   * after `from` on every route to `node`. Only a narrowing form (`#conditionFacts`) counts, guarding the use from an
   * arm's start (an `if`'s, a `while` body, a `switch` arm by its case), later in its own condition, or after a
   * statement every route past which passed one, no label between (`#tests`); anything else is no check.
   */
  protected checked(node: FlowNode, text: string, tag: ItemTag, from: number): boolean {
    this.#work.charge("exactQueries");
    const work = this.#work;
    const chain = this.chainOf(node);
    if (chain === null || node.span === null) return false;
    const use = node.span.start.offset;
    const tests = this.#tests(text, tag);
    const labels = this.#ends().labels;
    for (const place of each(work, "exactQueries", chain)) {
      const owner = place.block.owner;
      if (owner !== null && owner.start > from && tests.entered.has(place.block)) return true;
      if (place.index < 0) continue;
      const statement = place.block.statements[place.index]!;
      if (statement.start > from && this.#ownGuarded(statement, text, tag, use)) return true;
      const passed = tests.passed.get(place.block.id);
      if (passed === undefined) continue;
      // (a route may enter the block at a label: only a statement after the last label before the use counts)
      const marks = labels.get(place.block.id) ?? [];
      const label = lowerBound(work, marks, place.index) - 1;
      const after = this.#firstAfter(place.block, from);
      const low = label >= 0 && marks[label]! + 1 > after ? marks[label]! + 1 : after;
      if (countIn(work, passed, low, place.index) > 0) return true;
    }
    return false;
  }

  /** The index of a block's first statement that starts after `from`: a binary search, each comparison charged. */
  #firstAfter(block: TreeBlock, from: number): number {
    this.#work.charge("exactQueries");
    let low = 0;
    let high = block.statements.length;
    for (const _ of steps(this.#work, "exactQueries", () => low < high)) {
      const middle = (low + high) >> 1;
      if (block.statements[middle]!.start <= from) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  /**
   * Per text and offending kind, once: the arms a test of the needed form guards from their start, and the statements
   * every route past which passed one: an `if` or `switch` (`branches`) whose live arms are so guarded, hold one or end
   * (`#ends`), one so guarded or holding not ending, none pruned (`#pruned`); a `while` its falsity proves, left by no
   * `break`; up through each holding `if` or `switch`, never a loop (`break` and `continue` skip the rest of its body).
   */
  #tests(text: string, tag: ItemTag): TextTests {
    this.#work.charge("indexSteps");
    const memo = joinParts(text, tag);
    const known = this.#textTests.get(memo);
    if (known !== undefined) return known;
    const work = this.#work;
    const ending = this.#ends().ending;
    const entered = new Set<TreeBlock>();
    const holding = new Set<TreeBlock>();
    const passed = new Map<number, number[]>();
    const pending: TreeStatement[] = [];
    const statements = this.#testing().get(text) ?? [];
    for (const statement of each(work, "indexSteps", statements)) {
      const facts = this.#conditionFacts(statement)?.byText.get(text) ?? [];
      const failing = some(
        work,
        "indexSteps",
        facts,
        (fact) => fact.otherwise && removes(fact.form, tag, work),
      );
      if (some(work, "indexSteps", facts, (fact) => fact.holding && removes(fact.form, tag, work)))
        entered.add(statement.arms[0]!);
      if (statement.statement.kind === "ifStatement") {
        if (failing) entered.add(statement.arms[1]!);
        pending.push(statement);
      } else if (statement.statement.kind === "switchStatement") {
        for (const fact of each(work, "indexSteps", facts))
          if (fact.arm !== null && removes(fact.form, tag, work))
            entered.add(statement.arms[fact.arm]!);
        pending.push(statement);
      } else if (failing && !this.#broken(statement)) pending.push(statement);
    }
    const done = new Set<TreeStatement>();
    // (per `if` or `switch`, its open arms, live ones neither entered, holding nor ending and pruned ones (`#pruned`),
    // and whether an entered or holding one does not end: counted on its first visit and updated as each comes to
    // hold, so a proved arm never rescans)
    const counts = new Map<TreeStatement, { open: number; through: boolean }>();
    for (const _ of steps(work, "indexSteps", () => pending.length > 0)) {
      const statement = pending.pop()!;
      if (done.has(statement)) continue;
      if (branches(statement, work)) {
        let count = counts.get(statement);
        if (count === undefined) {
          count = { open: 0, through: false };
          for (const arm of each(work, "indexSteps", statement.arms)) {
            if (!arm.live) {
              if (statement.statement.kind === "switchStatement" && this.#pruned(statement))
                count.open += 1;
              continue;
            }
            if (ending.has(arm)) continue;
            if (entered.has(arm) || holding.has(arm)) count.through = true;
            else count.open += 1;
          }
          counts.set(statement, count);
        }
        if (count.open > 0 || !count.through) continue;
      }
      done.add(statement);
      const arm = statement.block;
      const list = passed.get(arm.id);
      if (list === undefined) passed.set(arm.id, [statement.index]);
      else list.push(statement.index);
      const owner = arm.owner;
      const count = owner === null ? undefined : counts.get(owner);
      if (count !== undefined && arm.live && !holding.has(arm) && !ending.has(arm)) {
        if (!entered.has(arm)) count.open -= 1;
        count.through = true;
      }
      holding.add(arm);
      if (owner !== null && branches(owner, work)) pending.push(owner);
    }
    for (const list of each(work, "indexSteps", passed.values()))
      sorted(work, "indexSteps", list, (a, b) => a - b);
    const made = { entered, passed };
    keepText(work, memo.length);
    this.#textTests.set(memo, made);
    return made;
  }

  /**
   * The blocks that end on every route through them, found once bottom-up: one holding a statement that leaves
   * (`ENDING`) or an `if` or a `switch` every live arm of which ends (`branches`), none of it pruned (`#pruned`); never
   * by a loop. And per block its labels' indexes (a `goto`'s way in).
   */
  #ends(): Endings {
    this.#work.charge("indexSteps");
    if (this.#endings !== null) return this.#endings;
    const work = this.#work;
    const ending = new Set<TreeBlock>();
    const labels = new Map<number, number[]>();
    // (an arm's block is made after its owner's: from the last block, each arm before the block holding its owner)
    let index = this.tree.blocks.length;
    for (const _ of steps(work, "indexSteps", () => index > 0)) {
      index -= 1;
      const block = this.tree.blocks[index]!;
      for (const statement of each(work, "indexSteps", block.statements)) {
        const kind = statement.statement.kind;
        if (kind === "labelStatement") {
          const list = labels.get(block.id);
          if (list === undefined) labels.set(block.id, [statement.index]);
          else list.push(statement.index);
        }
        if (
          ENDING.has(kind) ||
          (branches(statement, work) &&
            !some(work, "indexSteps", statement.arms, (arm) =>
              arm.live
                ? !ending.has(arm)
                : statement.statement.kind === "switchStatement" && this.#pruned(statement),
            ))
        )
          ending.add(block);
      }
    }
    this.#endings = { ending, labels };
    return this.#endings;
  }

  /**
   * Whether a `switch` with a dead arm is live, so the flow graph pruned that arm for its literal subject
   * (`flow-graph/statements.ts`, `switchTask`). Its chain's arm stays live, so the arm counts as open: it neither
   * ends nor holds a passed statement, and nothing inside it is read (#3654). Once per `switch`.
   */
  #pruned(statement: TreeStatement): boolean {
    this.#work.charge("indexSteps");
    let known = this.#pruning.get(statement);
    if (known === undefined) {
      known = some(this.#work, "indexSteps", statement.arms, (arm) => arm.live);
      this.#pruning.set(statement, known);
    }
    return known;
  }

  /**
   * Whether a live way past a loop its header's test does not guard leads into its exit: a `break`, or any way but the
   * branch past a false condition (`whileTask`, flow-graph/statements.ts).
   */
  #broken(statement: TreeStatement): boolean {
    this.#work.charge("indexSteps");
    const program = this.pass.program;
    const exit = statement.loop?.exit;
    return (
      exit === undefined ||
      some(
        this.#work,
        "indexSteps",
        program.flow.predecessors(exit),
        (before) =>
          program.live(before) &&
          !program.flow.isDeadEdge(before, exit) &&
          (before.statement?.kind === "breakStatement" || before.kind !== "branch"),
      )
    );
  }

  /** Per tested text, the `if`s, `while`s and `switch`es that test it: one walk of the tree on the first query. */
  #testing(): ReadonlyMap<string, readonly TreeStatement[]> {
    this.#work.charge("indexSteps");
    if (this.#tested !== null) return this.#tested;
    const work = this.#work;
    const made = new Map<string, TreeStatement[]>();
    for (const block of each(work, "indexSteps", this.tree.blocks)) {
      for (const statement of each(work, "indexSteps", block.statements)) {
        const facts = this.#conditionFacts(statement);
        if (facts === null) continue;
        if (branches(statement, work) && facts.list.length > 0) this.#branching.push(statement);
        if (statement.statement.kind === "whileStatement" && facts.list.length > 0)
          this.#whiles.push(statement);
        for (const [text] of each(work, "indexSteps", facts.byText)) {
          const list = made.get(text);
          if (list === undefined) made.set(text, [statement]);
          else list.push(statement);
        }
      }
    }
    this.#tested = made;
    return made;
  }

  /**
   * Whether an earlier part of an `if`'s or a `while`'s own condition guards the use at offset `use` with a test that
   * removes `tag` from the text `text` (`f() != null and f() > 0`): per statement and (text, kind), the guarding facts'
   * starts sorted with the furthest end among each prefix, built once, then one binary search.
   */
  #ownGuarded(statement: TreeStatement, text: string, tag: ItemTag, use: number): boolean {
    this.#work.charge("exactQueries");
    const work = this.#work;
    const facts = this.#conditionFacts(statement)?.byText.get(text);
    if (facts === undefined) return false;
    const memo = joinParts(text, tag);
    let per = this.#own.get(statement);
    if (per === undefined) this.#own.set(statement, (per = new Map()));
    let guards = per.get(memo);
    if (guards === undefined) {
      const kept: ConditionFact[] = [];
      for (const fact of each(work, "exactQueries", facts))
        if (removes(fact.form, tag, work)) kept.push(fact);
      sorted(work, "exactQueries", kept, (a, b) => a.from - b.from);
      const from: number[] = [];
      const reach: number[] = [];
      let far = -1;
      for (const fact of each(work, "exactQueries", kept)) {
        if (fact.to > far) far = fact.to;
        from.push(fact.from);
        reach.push(far);
      }
      guards = { from, reach };
      keepText(work, memo.length);
      per.set(memo, guards);
    }
    const at = lowerBound(work, guards.from, use + 1) - 1;
    return at >= 0 && guards.reach[at]! > use;
  }

  /**
   * Whether the route rule's default holds (#1937, narrowed by #1938): a live `if` or `switch` arm (an uncalled
   * function has none) that `#infeasible` answers `infeasible` or `unavailable`. An arm no narrowing applies to is
   * `feasible`: a comparison constant outside the narrowing forms (`o.k == 1`), a loop's exit, another location's
   * test. One answer per program, from the arms `#testing` finds once.
   */
  protected *defaultHolds(): Work<boolean> {
    this.#work.charge("eventSteps");
    if (this.#holds !== null) return this.#holds;
    const work = this.#work;
    this.#testing();
    let holds = false;
    for (const statement of each(work, "eventSteps", this.#branching)) {
      for (const arm of each(work, "eventSteps", statement.arms))
        if (arm.live && (yield* this.#infeasible(arm)) !== "feasible") {
          holds = true;
          break;
        }
      if (holds) break;
    }
    this.#holds = holds;
    return holds;
  }

  /**
   * In a program the default holds (#1938): each live arm of a tested `if` or `switch` and each tested `while`'s body
   * that `#infeasible` does not answer `feasible`, the bodies of the program's files, and the blocks that hold a
   * statement a promoting route may not pass (`PASSABLE`, a call site, a handler's declaration). One walk of the
   * statements, call sites and regions.
   */
  protected *feasibility(): Work<Feasibility> {
    this.#work.charge("eventSteps");
    const work = this.#work;
    this.#testing();
    const unentered = new Set<TreeBlock>();
    const infeasible = new Set<TreeBlock>();
    const owners: TreeStatement[] = [];
    for (const list of each(work, "eventSteps", [this.#branching, this.#whiles]))
      for (const statement of each(work, "eventSteps", list)) {
        let owns = false;
        for (const arm of each(work, "eventSteps", statement.arms)) {
          const answer = arm.live ? yield* this.#infeasible(arm) : "feasible";
          if (answer === "feasible") continue;
          unentered.add(arm);
          if (answer === "infeasible") infeasible.add(arm);
          owns = true;
        }
        if (owns) owners.push(statement);
      }
    const program = this.pass.program;
    const files = new Set<TreeBlock>();
    for (const region of each(work, "eventSteps", program.flow.regions)) {
      const root = region.kind === "file" ? this.tree.root(region.id) : undefined;
      if (root !== undefined) files.add(root);
    }
    const marked: TreeStatement[] = [];
    const calls: TreeStatement[] = [];
    for (const block of each(work, "eventSteps", this.tree.blocks))
      for (const statement of each(work, "eventSteps", block.statements))
        if (statement.loop !== null || !PASSABLE[statement.statement.kind]) marked.push(statement);
    for (const site of each(work, "eventSteps", program.flow.sites)) {
      const at = site.callIn;
      const statement =
        at.span === null ? null : this.tree.statementAt(at.file, at.span.start.offset);
      if (statement !== null) calls.push(statement);
    }
    for (const region of each(work, "eventSteps", program.flow.regions)) {
      if (region.kind !== "handler") continue;
      const statement = this.tree.statementAt(region.file, region.block.span.start.offset);
      if (statement !== null) calls.push(statement);
    }
    const above = (pending: TreeStatement[], into: Set<TreeStatement>, entry: boolean): void => {
      work.charge("eventSteps");
      for (const _ of steps(work, "eventSteps", () => pending.length > 0)) {
        const statement = pending.pop()!;
        if (into.has(statement)) continue;
        into.add(statement);
        if (statement.block.owner !== null && !(entry && infeasible.has(statement.block)))
          pending.push(statement.block.owner);
      }
    };
    const headed = new Set<TreeStatement>();
    for (const statement of each(work, "eventSteps", calls)) headed.add(statement);
    const hazardsOf = (entry: boolean): Map<number, number[]> => {
      work.charge("eventSteps");
      const pending: TreeStatement[] = [];
      for (const statement of each(work, "eventSteps", calls)) pending.push(statement);
      const calling = new Set<TreeStatement>();
      above(pending, calling, entry);
      for (const statement of each(work, "eventSteps", marked)) pending.push(statement);
      for (const statement of each(work, "eventSteps", calling)) pending.push(statement);
      const hazardous = new Set<TreeStatement>();
      above(pending, hazardous, entry);
      const byBlock = new Map<number, number[]>();
      for (const statement of each(work, "eventSteps", hazardous)) {
        const list = byBlock.get(statement.block.id);
        if (list === undefined) byBlock.set(statement.block.id, [statement.index]);
        else list.push(statement.index);
      }
      for (const list of each(work, "eventSteps", byBlock.values()))
        sorted(work, "eventSteps", list, (a, b) => a - b);
      return byBlock;
    };
    const hazards = hazardsOf(false);
    const entryHazards = infeasible.size === 0 ? hazards : hazardsOf(true);
    return { unentered, owners, files, hazards, entryHazards, headed };
  }

  /**
   * Whether an `if` or `switch` arm or a `while` body is one no run enters (`infeasible`): its narrowing (`atEntry`),
   * or for a `switch` arm one form its `if` chain proves (`#emptied`), removes every kind its read holds.
   * `unavailable`, which blocks promotion (#1937), where that answer is missing: stopped (`budget`), an `unknown`
   * without the `external` reason (#2009, #2011), or empty. Else `feasible`: external data is any kind. One answer.
   */
  *#infeasible(arm: TreeBlock): Work<ArmFeasibility> {
    this.#work.charge("eventSteps");
    const known = this.#infeasibleArms.get(arm);
    if (known !== undefined) return known;
    const work = this.#work;
    const owner = arm.owner;
    const ast = owner === null ? null : owner.statement;
    let answer: ArmFeasibility = "feasible";
    const facts = owner === null ? null : this.#conditionFacts(owner);
    // (each location's narrowings at the entry once: a condition may test one location many times, and every fact of a
    // `switch` tests its subject's, so its first stands for all)
    const seen = new Set<string>();
    const list =
      facts === null || facts.list.length === 0
        ? []
        : ast?.kind === "switchStatement"
          ? [facts.list[0]!]
          : facts.list;
    if (arm.entry !== null)
      for (const fact of each(work, "eventSteps", list)) {
        if (fact.location === null || seen.has(fact.location)) continue;
        seen.add(fact.location);
        for (const g of each(work, "eventSteps", this.index.atEntry(arm.entry, fact.location))) {
          const items = yield* this.pass.values.keyItems(g.key, g.input);
          if (
            items.length === 0 ||
            some(
              work,
              "eventSteps",
              items,
              (item) =>
                (item.reasons & REASON.budget) !== 0 ||
                (item.tag === "unknown" && (item.reasons & REASON.external) === 0),
            )
          ) {
            answer = "unavailable";
            break;
          }
          if (
            ast?.kind === "switchStatement"
              ? this.#emptied(owner!, ast, items).has(arm)
              : leavesNone(g.form, items, work)
          ) {
            answer = "infeasible";
            break;
          }
        }
        if (answer !== "feasible") break;
      }
    this.#infeasibleArms.set(arm, answer);
    return answer;
  }

  /**
   * A `switch`'s arms where one form of its `if` chain's tests, as the condition walk proves them (`caseTestForms`),
   * removes every item of the subject: the arm's own case true, an earlier case under its `not`, or the first case
   * false, whose `else` holds every later arm. Once per `switch`, its subject peeled once: every arm's narrowing reads
   * the subject at one node.
   */
  #emptied(
    statement: TreeStatement,
    ast: SwitchStatement,
    items: readonly Item[],
  ): ReadonlySet<TreeBlock> {
    this.#work.charge("eventSteps");
    const known = this.#emptiedArms.get(statement);
    if (known !== undefined) return known;
    const work = this.#work;
    const made = new Set<TreeBlock>();
    const empties = (forms: readonly NarrowingForm[]): boolean => {
      work.charge("eventSteps");
      return some(work, "eventSteps", forms, (form) => leavesNone(form, items, work));
    };
    let failed = false;
    const subject = peel(ast.subject, work);
    for (const [index, arm] of each(work, "eventSteps", statement.arms.entries())) {
      const forms =
        index < ast.cases.length ? caseTestForms(subject, ast.cases[index]!, work) : null;
      if (failed || (forms !== null && empties(forms.holding))) made.add(arm);
      if (forms !== null)
        failed ||= empties(forms.negated) || (index === 0 && empties(forms.failing));
    }
    this.#emptiedArms.set(statement, made);
    return made;
  }

  /**
   * An `if`'s or a `while`'s condition's tests as facts (`testForms`), found once per statement by one walk of the
   * condition: each test's form where it holds, guarding the rest of an `and` and, through every `and` above it, the
   * `then` arm or the loop's body; its form where it fails, likewise through `or`s, the `else` arm or the way past; a
   * `not` swaps the two. A `switch`'s are its cases' (`#caseFacts`).
   */
  #conditionFacts(statement: TreeStatement): ConditionFacts | null {
    this.#work.charge("exactQueries");
    const known = this.#conditions.get(statement);
    if (known !== undefined) return known;
    const ast = statement.statement;
    if (ast.kind === "switchStatement") {
      const made = this.#caseFacts(statement, ast);
      this.#conditions.set(statement, made);
      return made;
    }
    if (ast.kind !== "ifStatement" && ast.kind !== "whileStatement") {
      this.#conditions.set(statement, null);
      return null;
    }
    const list: ConditionFact[] = [];
    const byText = new Map<string, ConditionFact[]>();
    const end = ast.condition.span.end.offset;
    // (its tests read from the source, where an identity call is a call: no path, r4-520)
    const program = this.pass.program;
    const pending: {
      readonly at: Expression;
      readonly holding: Guarding | null;
      readonly failing: Guarding | null;
    }[] = [
      {
        at: program.identity.sourceOf(ast.condition),
        holding: { to: end, arm: "then" },
        failing: { to: end, arm: "else" },
      },
    ];
    const add = (
      text: string,
      location: string | null,
      form: NarrowingForm,
      from: number,
      side: Guarding,
    ): void => {
      this.#work.charge("exactQueries");
      const fact: ConditionFact = {
        location,
        form,
        from,
        to: side.to,
        holding: side.arm === "then",
        otherwise: side.arm === "else",
        arm: null,
      };
      list.push(fact);
      const same = byText.get(text);
      if (same === undefined) byText.set(text, [fact]);
      else same.push(fact);
    };
    for (const _ of steps(this.#work, "exactQueries", () => pending.length > 0)) {
      const { at: raw, holding, failing } = pending.pop()!;
      const at = peel(raw, this.#work);
      const close = at.span.end.offset;
      if (at.kind === "binaryExpression" && (at.operator === "and" || at.operator === "or")) {
        const and = at.operator === "and";
        const kept = and ? holding : failing;
        const left: Guarding =
          kept === null
            ? { to: close, arm: null }
            : { to: kept.to > close ? kept.to : close, arm: kept.arm };
        pending.push(
          and
            ? { at: at.left, holding: left, failing: null }
            : { at: at.left, holding: null, failing: left },
          and ? { at: at.right, holding, failing: null } : { at: at.right, holding: null, failing },
        );
        continue;
      }
      if (at.kind === "unaryExpression" && at.operator === "not") {
        pending.push({ at: at.operand, holding: failing, failing: holding });
        continue;
      }
      const forms = testForms(at, this.#work);
      if (forms === null) continue;
      const tested = peel(forms.tested, this.#work);
      const text = this.text({
        file: statement.file,
        start: tested.span.start.offset,
        end: tested.span.end.offset,
      });
      const path = program.identity.substitutes(tested)
        ? null
        : stablePath(program, statement.file, program.identity.viewOf(tested));
      const location = path === null ? null : locationOf(path, this.#work);
      if (holding !== null) add(text, location, forms.holding, close, holding);
      if (failing !== null) add(text, location, forms.failing, close, failing);
    }
    const made = { list, byText };
    this.#conditions.set(statement, made);
    return made;
  }

  /**
   * A `switch`'s cases as facts, once per statement: each arm's form from the walk the narrowing and the guards read
   * (`switchForms`), guarding that arm from its start and no part of the subject.
   */
  #caseFacts(statement: TreeStatement, ast: SwitchStatement): ConditionFacts {
    this.#work.charge("exactQueries");
    const work = this.#work;
    const program = this.pass.program;
    const tested = peel(program.identity.sourceOf(ast.subject), work);
    const text = this.text({
      file: statement.file,
      start: tested.span.start.offset,
      end: tested.span.end.offset,
    });
    // (none for a subject of the source that holds an identity call the view reads: a call's result, r4-520)
    const path = program.identity.substitutes(tested)
      ? null
      : stablePath(program, statement.file, program.identity.viewOf(tested));
    const location = path === null ? null : locationOf(path, work);
    const end = ast.subject.span.end.offset;
    const list: ConditionFact[] = [];
    const { knows } = switchForms(ast.cases, work);
    for (const [arm, known] of each(work, "exactQueries", knows.entries()))
      if (known !== null)
        list.push({
          location,
          form: known.form,
          from: end,
          to: end,
          holding: false,
          otherwise: false,
          arm,
        });
    const byText = new Map<string, ConditionFact[]>();
    if (list.length > 0) byText.set(text, list);
    return { list, byText };
  }

  /** The source text at a site, kept as charged text. */
  protected text(site: SourceSite): string {
    this.#work.charge("exactQueries");
    keepText(this.#work, site.end - site.start);
    return this.pass.program.textAt(site);
  }

  /** Where a node's statement stands, from its callable's body down, or `null` outside the bodies. */
  protected chainOf(node: FlowNode): Place[] | null {
    this.#work.charge("eventSteps");
    const tree = this.tree;
    const body = tree.root(node.region);
    if (body === undefined) return null;
    // a callable's parameters and their defaults stand before its body
    if (node.kind === "parameter" || node.span === null) return [{ block: body, index: -1 }];
    const statement = tree.statementAt(node.file, node.span.start.offset);
    const chain = statement === null ? [] : this.#up(statement);
    return chain.length > 0 && chain[0]!.block === body ? chain : [{ block: body, index: -1 }];
  }

  /** A statement's places from its callable's body down to it. */
  protected placesOf(statement: TreeStatement): Place[] {
    this.#work.charge("eventSteps");
    return this.#up(statement);
  }

  #up(statement: TreeStatement): Place[] {
    this.#work.charge("eventSteps");
    const upward: Place[] = [];
    let at: TreeStatement | null = statement;
    for (const _ of steps(this.#work, "eventSteps", () => at !== null)) {
      upward.push({ block: at!.block, index: at!.index });
      at = at!.block.owner;
    }
    let index = upward.length;
    const chain: Place[] = [];
    for (const _ of steps(this.#work, "eventSteps", () => index > 0)) {
      index -= 1;
      chain.push(upward[index]!);
    }
    return chain;
  }
}
