// The solver oracle of #2486: within one solve from bottom, each run of a component's member keeps what its previous run
// gave, so a component settles once its inputs do. A transfer that loses an item, a reason or a word as what
// it reads grows makes a component that alternates until the allowance stops it.
import { withWorkRecords } from "../../../src/type-inference/core/budget.js";
import { Contract } from "../../../src/type-inference/core/contract.js";
import {
  firstContext,
  REASON,
  reasonContext,
  type Item,
} from "../../../src/type-inference/core/items.js";
import { Solver, withSolverSeam, type Work } from "../../../src/type-inference/core/solver.js";

/**
 * long-comment -- the invariant the oracle judges, a run's losses and an answer's words, which judgeRun shows only branch by branch
 * What a run may not do to its member's previous answer: drop one of its kinds (`empty`, the emptiness mark, included;
 * an `integer` where `number` is listed instead, with every reason it had, is kept), drop a reason of a kind it keeps, or
 * move an unknown's word, or a known item's from one of its reasons' words to another, later in the merge's order
 * (`firstContext`) while its reasons stay as they were. A word may follow its reasons as they grow (`reasonContext`),
 * which happens at most once per reason; a word that moves later under the same reasons went round a component (#2486's
 * Domme ring on an unknown, #2765's ring on a list). And what no answer may hold (r4-457): an item of any kind whose
 * word is one its reasons can give and whose reasons give one, with a word other than its reasons'.
 */
export type ViolationKind =
  | "kind lost"
  | "reason lost"
  | "unknown's word later"
  | "known word later"
  | "word not its reasons'";

export interface Violation {
  readonly kind: ViolationKind;
  /** The member's demand key. */
  readonly key: string;
  readonly tag: string;
  readonly before: string;
  readonly after: string;
}

/** What the oracle saw over the runs it heard. */
export interface MonotoneRecord {
  /** Every run of a member it heard, and those with a previous answer to compare with. */
  readonly runs: number;
  readonly compared: number;
  /** Every finished demand's answer it judged, an acyclic one's too. */
  readonly answers: number;
  /** Every violation, counted; the first of each kind, key and kind of item kept. */
  readonly violations: number;
  readonly first: readonly Violation[];
}

const shown = (item: Item): string =>
  `${item.tag}/${item.cert}/r${item.reasons}/${item.context ?? ""}`;

/** The reasons that give a word, and the words they give (`reasonContext`, r4-457). */
const WORD_REASONS = REASON.external | REASON.opaque | REASON.deferred | REASON.missing;
const REASON_WORDS: ReadonlySet<Item["context"]> = new Set(
  [REASON.external, REASON.opaque, REASON.deferred, REASON.missing].map(reasonContext),
);

/**
 * The items of one answer or read whose word is not the one their reasons give it (r4-457), stated here rather than
 * read from the compiler's own helper, so that it judges that helper and loads where the helper does not exist.
 */
export function unreasoned(key: string, items: readonly Item[]): Violation[] {
  return items
    .filter(
      (item) =>
        REASON_WORDS.has(item.context) &&
        (item.reasons & WORD_REASONS) !== 0 &&
        item.context !== reasonContext(item.reasons),
    )
    .map((item) => ({
      kind: "word not its reasons'",
      key,
      tag: item.tag,
      before: "",
      after: shown(item),
    }));
}

/** Whether `after` comes later than `before` in the merge's order of words (`firstContext`). */
const later = (before: Item["context"], after: Item["context"]): boolean =>
  before !== after && firstContext(before, after) === before;

/** One run judged against its member's previous answer: its violations. */
export function judgeRun(
  key: string,
  before: readonly Item[],
  after: readonly Item[],
): Violation[] {
  const now = new Map(after.map((item) => [item.tag, item]));
  const violations: Violation[] = [];
  for (const was of before) {
    const is = now.get(was.tag);
    const violation = (kind: ViolationKind): void =>
      void violations.push({
        kind,
        key,
        tag: was.tag,
        before: shown(was),
        after: is === undefined ? "" : shown(is),
      });
    if (is === undefined) {
      // (`number` holds every integer, so an `integer` replaced by `number` widens: a narrowed read whose test a store
      // in its loop fails takes the place's own kinds, once, as in `let n: number | string = 2` / `if n is integer {
      // repeat 2 { repeat n {} n = n / 2 } }`, #2486)
      const wider = was.tag === "integer" ? now.get("number") : undefined;
      if (wider === undefined || (was.reasons & ~wider.reasons) !== 0)
        violation(wider === undefined ? "kind lost" : "reason lost");
      continue;
    }
    if ((was.reasons & ~is.reasons) !== 0) violation("reason lost");
    if (was.tag === "unknown") {
      if (was.reasons === is.reasons && later(was.context, is.context))
        violation("unknown's word later");
    } else if (
      was.reasons === is.reasons &&
      REASON_WORDS.has(was.context) &&
      REASON_WORDS.has(is.context) &&
      later(was.context, is.context)
    )
      violation("known word later");
  }
  return violations;
}

/**
 * `run` with every member run of every solver made inside it judged (`judgeRun`), every finished demand's answer of
 * every such solver judged by r4-457 (`unreasoned`; an acyclic answer is memoised without a member run),
 * and what the oracle saw; with `reverseWorklist`, the members run in the reverse of the canonical order (one seam
 * carries both). A solver made before it and run inside it is refused.
 */
export function withMonotoneOracle<T>(
  run: () => T,
  reverseWorklist = false,
): { readonly result: T; readonly record: MonotoneRecord } {
  let runs = 0;
  let compared = 0;
  let answers = 0;
  let violations = 0;
  const first = new Map<string, Violation>();
  // (the reads that put a word on the items they read, a contract read and a value read entering its root, judged as
  // the solver's answers are: their items are consumers' results, never a member's answer, r4-457)
  const reads = Contract.prototype;
  const { contractRead, entered } = reads;
  const heard = (at: string, items: readonly Item[]): void => {
    for (const violation of unreasoned(at, items)) {
      violations += 1;
      const key = `${violation.kind}|${violation.key}|${violation.tag}`;
      if (!first.has(key)) first.set(key, violation);
    }
  };
  reads.contractRead = function* (this: Contract, ...args): Work<readonly Item[]> {
    const items = yield* contractRead.call(this, ...args);
    heard("contractRead", items);
    return items;
  };
  reads.entered = function (this: Contract, ...args): readonly Item[] {
    const items = entered.call(this, ...args);
    heard("entered", items);
    return items;
  };
  const solvers = new Set<Solver>();
  const { run: solverRun } = Solver.prototype;
  Solver.prototype.run = function <W>(this: Solver, work: Work<W>): W {
    solvers.add(this);
    return solverRun.call<Solver, [Work<W>], W>(this, work);
  };
  let result: T;
  try {
    result = withWorkRecords(() =>
      withSolverSeam(
        {
          reverseWorklist,
          onRerun: (key, before, after) => {
            runs += 1;
            const judged = [...unreasoned(key, after)];
            if (before.length > 0) {
              compared += 1;
              judged.push(...judgeRun(key, before, after));
            }
            for (const violation of judged) {
              violations += 1;
              const at = `${violation.kind}|${violation.key}|${violation.tag}`;
              if (!first.has(at)) first.set(at, violation);
            }
          },
        },
        run,
      ),
    );
    for (const solver of solvers) {
      const finished = solver.demandWork();
      if (finished === null) throw new Error("A solver the oracle judges was made before it.");
      for (const { key } of finished) {
        const items = solver.answer(key);
        if (items === undefined) continue;
        answers += 1;
        heard(key, items);
      }
    }
  } finally {
    reads.contractRead = contractRead;
    reads.entered = entered;
    Solver.prototype.run = solverRun;
  }
  return { result, record: { runs, compared, answers, violations, first: [...first.values()] } };
}
