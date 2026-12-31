import type {
  BinaryExpression,
  Expression,
  Identifier,
  IndexExpression,
  Statement,
  SwitchStatement,
  TypeAnnotation,
} from "../../../ast.js";
import { compileChild, runCompileTask, type CompileTask } from "../../../compile-continuation.js";
import { PLAYER } from "../../../speaker-terms.js";
import type { KnownValue, StaticScalar } from "../../../static-evaluation.js";
import { typeFromAnnotation } from "../../../static-types/annotations.js";
import { typeKey } from "../../../storage-types.js";
import {
  caseLiteral,
  choiceButtons,
  scalarKey,
  type ButtonFold,
  type ScalarKey,
} from "../../../switch-cases.js";
import { placeKey, type WayFacts } from "../../../way-facts.js";
import { conditionShape } from "../../narrowing-shapes.js";
import type { PlaceId } from "../../graph.js";
import type { Answers } from "../answers.js";
import { keep, textUnits } from "../budget.js";
import { typeKinds } from "../contract/terms.js";
import { literalCollectionRounds, literalRounds } from "../flow-graph.js";
import { isIdentity } from "../identity-view.js";
import { withoutMissing, type Item, type ItemTag } from "../items.js";
import { type FallbackUses } from "./otherwise.js";
import { flowNodeAt, statementPlace, unwrapped, type SliceIndex } from "./slice-index.js";
import {
  bucketsOfTag,
  listingOf,
  NULL_TEST,
  SubjectDomain,
  typeTest,
  type Bucket,
  type Listing,
  type TypeTest,
} from "./subject-domain.js";
import { TestedSteps, wholeValue, type Presence } from "./tested-steps.js";

/** What a caller adds to the ways it asks for (`ruledOutSelections`, `untoldWays`); the published ways take none. */
export interface AddedWays {
  /** A condition `conditionShape` reads as no test: whether it can be true and can be false, or `undefined`. */
  readonly condition: (node: Expression) => readonly [boolean, boolean] | undefined;
  /** Whether a `for`'s source certainly holds nothing. */
  readonly empty: (iterable: Expression) => boolean;
  /** What a tested read by index finds, or `undefined` where the caller adds nothing. */
  readonly found?: (step: IndexExpression) => Presence | undefined;
}

/**
 * The route's ways (`WayFacts`, #2660): for an `if`, a `while` and the right side of `and` and `or`, whether a condition
 * can be true and can be false, by its literals (P7) and what a tested value can be (V30 §5, §13); for a `switch`, each
 * case's and no case's, from one domain carried through the cases in order (V30 §32); a `repeat`'s body (P7), and a
 * `for`'s over a literal collection or range; an `otherwise`'s fallback (`fallbacks`, V30 §18).
 */
export function publishedWays(
  answers: Answers,
  index: SliceIndex,
  initializerOf: (identifier: Identifier) => Expression | undefined,
  known: (expression: Expression) => KnownValue | undefined,
  fallbacks: FallbackUses,
  added?: AddedWays,
): Omit<WayFacts, "cannotRun"> {
  const work = answers.work;
  const fold: ButtonFold = {
    scalar: (expression) => scalarOf(known(expression)),
    empty: (expression) => {
      const value = known(expression);
      return isCollection(value) && value.items.length === 0;
    },
    step: () => work.charge("indexSteps"),
  };
  // (a speaker's name, the built-in `player`'s or a declared one's, is that speaker wherever it is read: no binding or
  // store may take it, TSV001 and TSV004, V30 §37)
  const speakers = new Set<string>([PLAYER]);
  for (const statement of index.statements) {
    work.charge("indexSteps");
    if (statement.kind === "speakerDeclaration") speakers.add(statement.name.name);
  }
  /** The `==` key of a speaker's name (`caseValue`'s), or `undefined`; `node` has no parentheses. */
  const speakerKey = (node: Expression): ScalarKey | undefined =>
    node.kind === "identifier" && speakers.has(node.name)
      ? { of: "speaker", key: `speaker:${node.name}` }
      : undefined;
  // (a producer's values, listed once per publication, also where they are not known)
  const listings = new Map<Expression, Listing | null>();
  /**
   * The values `expression` certainly gives: a compact `askChoice`'s buttons, a declared speaker, or a scalar the fold
   * knows.
   */
  const listingAt = (expression: Expression): Listing | null => {
    work.charge("indexSteps");
    const node = unwrapped(work, expression);
    let listing = listings.get(node);
    if (listing === undefined) {
      const speaker = speakerKey(node);
      const values: StaticScalar[] | undefined =
        speaker !== undefined
          ? []
          : node.kind === "interactionExpression"
            ? node.interactionKind === "choice"
              ? choiceButtons(node, fold)?.map((button) => button.value)
              : undefined
            : wrap(fold.scalar(node));
      listing =
        values === undefined
          ? null
          : listingOf(work, speaker === undefined ? values.map(scalarKey) : [speaker]);
      listings.set(node, listing);
    }
    return listing;
  };
  /**
   * The expression whose value a read of a name gets: that of the store the exact path answers the read by, else its
   * initializer by the known-value link. A store is read only where its site is the value it stores, an initializer's or
   * a plain assignment's: a compound assignment's site is its right side.
   */
  const producerOf = (node: Identifier): Expression | undefined => {
    const at = answers.graph.expressionAt(index.site(node));
    const store = at === undefined ? null : answers.exactDefinition(at);
    return store === null ? initializerOf(node) : wholeValue(index, store);
  };
  /** The producer of a read's values: a name's (`producerOf`), else the expression itself, without its parentheses. */
  const producerAt = (node: Expression): Listing | null => {
    if (node.kind !== "identifier" || speakerKey(node) !== undefined) return listingAt(node);
    const producer = producerOf(node);
    return producer === undefined ? null : listingAt(producer);
  };
  const bounds = new Map<PlaceId, ReadonlySet<Bucket>>();
  /** V30 §§11–13: every successful store into a written name fits it, even where the stored answer is wider. */
  const writtenBound = (id: PlaceId): ReadonlySet<Bucket> | undefined => {
    const kind = answers.program().place(id).kind;
    if (
      kind.kind !== "parameter" &&
      !(kind.kind === "binding" && (kind.declared === "let" || kind.declared === "global"))
    )
      return undefined;
    if (kind.written === null) return undefined;
    let bound = bounds.get(id);
    if (bound === undefined) {
      bound = new Set(typeKinds(kind.written).flatMap(bucketsOfTag));
      bounds.set(id, bound);
    }
    return bound;
  };
  const steps = new TestedSteps(answers, index, known, producerOf, added?.found);
  /**
   * The kinds `items` give a tested read: `null` where its path may lead to nothing, text where a built-in field may give
   * its default, and any where nothing is found of a receiver that may hold more than the core knows of it.
   */
  const testedTags = (node: Expression, items: readonly Item[], presence: Presence): ItemTag[] => {
    const present = withoutMissing(items);
    const tags = present.map((item) => item.tag).filter((tag) => tag !== "empty");
    if (steps.readsDefault(node)) tags.push("string");
    if (present.length === 0 && steps.ofUnknown(node)) tags.push("unknown");
    if (present.length < items.length || (presence === "either" && tags.length > 0))
      tags.push("null");
    return tags;
  };
  /**
   * What the value of `expression` can be where it is read: the kinds the core answers there, listed by its producer
   * where the producer gives values of each of them, by its producer alone where the answer may be anything, else the
   * kinds alone. A whole name keeps only kinds its written type admits. Return `null` where neither source answers. On a
   * tested path, `presence` says whether it leads somewhere: nothing counts as `null` (ADR 0021 rule 4.6).
   */
  const domainAt = (
    expression: Expression,
    presence: Presence | null = null,
  ): SubjectDomain | null => {
    if (presence === "missing") return new SubjectDomain(work, ["null"], null);
    const node = unwrapped(work, expression);
    const at = answers.graph.expressionAt(index.site(node));
    const answer = at === undefined ? null : answers.at(at);
    const items = answer?.items ?? [];
    const tags =
      presence === null
        ? items.map((item) => item.tag).filter((tag) => tag !== "empty")
        : testedTags(node, items, presence);
    const place = answer?.place;
    const bound =
      node.kind === "identifier" && place?.path.length === 0 ? writtenBound(place.id) : undefined;
    const within = (kinds: Iterable<Bucket>) =>
      bound === undefined ? kinds : [...kinds].filter((kind) => bound.has(kind));
    const listing = producerAt(node);
    if (listing !== null && (tags.length === 0 || tags.includes("unknown")))
      return new SubjectDomain(work, within(listing.keys()), listing);
    if (tags.length === 0) return null;
    const buckets = new Set<Bucket>(tags.flatMap((tag) => bucketsOfTag(tag)));
    // (#2660, clause 2: if the producer lists no value for an answered kind, keep the kinds' domain)
    const fits =
      listing !== null &&
      tags.every((tag) => bucketsOfTag(tag).some((bucket) => listing.has(bucket)));
    return fits
      ? new SubjectDomain(
          work,
          within([...listing.keys()].filter((bucket) => buckets.has(bucket))),
          listing,
        )
      : new SubjectDomain(work, within(buckets), null);
  };
  // (a written type the union rule refuses, TSV075, V30 §13: by the site of the whole written type)
  const refused = new Set<string>();
  for (const diagnostic of answers.diagnostics) {
    work.charge("indexSteps");
    if (diagnostic.kind === "written-type")
      refused.add(`${diagnostic.site.file}:${diagnostic.site.start}:${diagnostic.site.end}`);
  }
  const tests = new Map<TypeAnnotation, TypeTest | null>();
  /**
   * The test of a written type, or `null` for one the union rule refuses: its union is never made (a union of distinct
   * whole collections costs a comparison per pair of members), and the test may pass or fail any value.
   */
  const testOf = (annotation: TypeAnnotation, file: number): TypeTest | null => {
    let test = tests.get(annotation);
    if (test === undefined) {
      if (refused.has(`${file}:${annotation.span.start.offset}:${annotation.span.end.offset}`)) {
        tests.set(annotation, null);
        return null;
      }
      // (each node of the written type, before the walks of it that follow; a union the screen takes holds kind names
      // only, one type, or two members (`rootTaken`), so making it compares each member with a bounded few others)
      const written: TypeAnnotation[] = [annotation];
      for (let next = written.pop(); next !== undefined; next = written.pop()) {
        work.charge("indexSteps");
        if (next.kind === "listType" || next.kind === "setType" || next.kind === "dictType")
          written.push(next.element);
        else if (next.kind === "optionalType") written.push(next.value);
        else if (next.kind === "unionType")
          for (const member of next.members) {
            work.charge("indexSteps");
            written.push(member);
          }
      }
      const type = typeFromAnnotation(annotation);
      const identity = typeKey(type);
      keep(work, textUnits(identity.length));
      tests.set(annotation, (test = typeTest(work, type, identity)));
    }
    return test;
  };
  const truths = new Map<Expression, readonly [boolean, boolean]>();
  /**
   * Whether a condition can be true and whether it can be false, each condition once: a literal by its value, `not`,
   * `and` and `or` from their operands, which decide at least what P7's fold of their literals does.
   */
  const truth = function* (condition: Expression): CompileTask<readonly [boolean, boolean]> {
    work.charge("indexSteps");
    const found = truths.get(condition);
    if (found !== undefined) return found;
    let answer: readonly [boolean, boolean] = [true, true];
    // (the parentheses `conditionShape` reads through, the condition's and a comparison's operands', charged first)
    const node = unwrapped(work, condition);
    if (node.kind === "binaryExpression" && (node.operator === "==" || node.operator === "!=")) {
      unwrapped(work, node.left);
      unwrapped(work, node.right);
    }
    const shape = conditionShape(node);
    if (shape.kind === "literal") answer = [shape.node.value, !shape.node.value];
    else if (shape.kind === "not") {
      const [whenTrue, whenFalse] = yield* compileChild(truth(shape.operand));
      answer = [whenFalse, whenTrue];
    } else if (shape.kind === "and" || shape.kind === "or") {
      const [leftTrue, leftFalse] = yield* compileChild(truth(shape.left));
      const [rightTrue, rightFalse] = yield* compileChild(truth(shape.right));
      answer =
        shape.kind === "and"
          ? [leftTrue && rightTrue, leftFalse || (leftTrue && rightFalse)]
          : [leftTrue || (leftFalse && rightTrue), leftFalse && rightFalse];
    } else if (shape.kind === "null" || shape.kind === "type") {
      const domain = domainAt(shape.tested, yield* compileChild(steps.presence(shape.tested)));
      if (domain !== null) {
        const test =
          shape.kind === "null" ? NULL_TEST : testOf(shape.node.type, index.fileOf(shape.node));
        // (a refused written type may pass or fail any value)
        if (test !== null) {
          const { pass, fail } = domain.outcomes(test, shape.negated);
          answer = [pass, fail];
        }
      }
    } else {
      const decided = added?.condition(node);
      if (decided !== undefined) answer = decided;
      else {
        // (a boolean whose values its domain lists)
        const domain = domainAt(condition);
        if (domain !== null && domain.within(["boolean"]))
          answer = [domain.holds(scalarKey(true)), domain.holds(scalarKey(false))];
      }
    }
    truths.set(condition, answer);
    return answer;
  };
  /** Each case's way and then the way of no case, from the subject's domain taken case by case in source order. */
  const switchWays = (statement: SwitchStatement): boolean[] => {
    const domain = domainAt(statement.subject, runCompileTask(steps.presence(statement.subject)));
    const ways: boolean[] = [];
    for (const switchCase of statement.cases) {
      work.charge("indexSteps");
      if (domain === null) {
        ways.push(true);
        continue;
      }
      const written = switchCase.typeTest;
      if (written !== null) {
        const test = testOf(written.type, index.fileOf(statement));
        // (a refused written type may match and takes nothing)
        if (test === null) {
          ways.push(!domain.isEmpty());
          continue;
        }
        ways.push(domain.outcomes(test, written.negated).pass);
        domain.takePassing(test, written.negated);
        continue;
      }
      // (a value the walk cannot key, a range, may match and takes nothing; `caseLiteral` reads through the parentheses
      // around the value and around a signed one's operand)
      const keys: (ScalarKey | undefined)[] = [];
      for (const value of switchCase.values) {
        work.charge("indexSteps");
        const node = unwrapped(work, value);
        if (node.kind === "unaryExpression" && (node.operator === "-" || node.operator === "+"))
          unwrapped(work, node.operand);
        keys.push(caseLiteral(node) ?? speakerKey(node));
      }
      ways.push(keys.some((key) => (key === undefined ? !domain.isEmpty() : domain.holds(key))));
      for (const key of keys) if (key !== undefined) domain.take(key);
    }
    ways.push(domain === null || !domain.isEmpty());
    return ways;
  };
  const paths = new Map<Statement, readonly boolean[]>();
  /** Charges each node of `expression` that the fold of its literals reads: parentheses, signs, arithmetic, a range. */
  const chargeLiterals = (expression: Expression): void => {
    const read: Expression[] = [expression];
    for (let next = read.pop(); next !== undefined; next = read.pop()) {
      work.charge("indexSteps");
      if (next.kind === "parenthesizedExpression") read.push(next.expression);
      else if (next.kind === "unaryExpression" && (next.operator === "-" || next.operator === "+"))
        read.push(next.operand);
      else if (next.kind === "binaryExpression") read.push(next.left, next.right);
      else if (next.kind === "rangeExpression") read.push(next.start, next.end);
    }
  };
  for (const statement of index.statements) {
    work.charge("indexSteps");
    if (statement.kind === "ifStatement" || statement.kind === "whileStatement")
      paths.set(statement, runCompileTask(truth(statement.condition)));
    else if (statement.kind === "switchStatement") paths.set(statement, switchWays(statement));
    else if (statement.kind === "repeatStatement") {
      // P7: whether the body runs, and whether it may run not at all, by the count's literals
      chargeLiterals(statement.count);
      const rounds = literalRounds(statement.count);
      paths.set(statement, rounds === null ? [true, true] : [rounds !== "none", rounds === "none"]);
    } else if (statement.kind === "forStatement") {
      // (a literal collection or a range of known numbers gives a `for`'s rounds, as the flow graph reads them)
      chargeLiterals(statement.iterable);
      const rounds =
        literalCollectionRounds(statement.iterable) ??
        (added?.empty(statement.iterable) === true ? "none" : null);
      if (rounds !== null) paths.set(statement, [rounds !== "none", rounds === "none"]);
    }
  }
  const operands = new Map<string, readonly boolean[]>();
  for (const { chain, first } of fallbacks)
    if (first !== null)
      for (let at = first; at < chain.length; at++) {
        work.charge("indexSteps");
        const link = chain[at]!;
        operands.set(placeKey(index.fileOf(link), link.span), [false, true]);
      }
  for (const expression of index.expressions) {
    work.charge("indexSteps");
    if (isLazy(expression)) {
      // (`and` runs its right side after a true left side, `or` after a false one)
      const [leftTrue, leftFalse] = runCompileTask(truth(expression.left));
      operands.set(
        placeKey(index.fileOf(expression), expression.span),
        expression.operator === "and" ? [leftTrue, leftFalse] : [leftFalse, leftTrue],
      );
    }
  }
  return { paths, operands };
}

/**
 * The statements, the calls, and the right sides of `and` and `or` that cannot run (`WayFacts.cannotRun`), by place, so
 * the view's result needs no translation; a statement by where it stands (`statementPlace`). A function's declaration
 * runs nothing where it stands, and an identity function's body is left out. Where the view reads an identity call as
 * its argument, the call has no node of its own.
 */
export function cannotRunWays(answers: Answers, index: SliceIndex): ReadonlySet<string> {
  const program = answers.program();
  const identities = new Set(
    answers.identity.request.files.flatMap(({ program: file }) =>
      file.statements.flatMap((statement) =>
        statement.kind === "functionDeclaration" && isIdentity(statement)
          ? statement.body.statements
          : [],
      ),
    ),
  );
  const found = new Set<string>();
  for (const statement of index.statements) {
    if (statement.kind === "functionDeclaration" || identities.has(statement)) continue;
    const place = statementPlace(answers, index, statement);
    if (place === null || !program.mayRun(place))
      found.add(placeKey(index.fileOf(statement), statement.span));
  }
  for (const expression of index.expressions) {
    if (expression.kind !== "callExpression") continue;
    const call = answers.graph.expressionAt(index.site(expression));
    if (call !== undefined && !program.mayRun(call))
      found.add(placeKey(index.fileOf(expression), expression.span));
  }
  for (const { file, expression } of program.flow.logicals) {
    const node = flowNodeAt(answers, index, expression.right);
    if (node !== undefined && !program.mayRun(node))
      found.add(placeKey(file, expression.right.span));
  }
  return found;
}

function isLazy(expression: Expression): expression is BinaryExpression {
  return (
    expression.kind === "binaryExpression" &&
    (expression.operator === "and" || expression.operator === "or")
  );
}

/** A known value that `==` compares as a scalar, or `undefined`. */
function scalarOf(value: KnownValue | undefined): StaticScalar | undefined {
  if (value === undefined || value === null || typeof value !== "object") return value;
  return value.kind === "duration" || value.kind === "calendarDuration" || value.kind === "angle"
    ? value
    : undefined;
}

function isCollection(
  value: KnownValue | undefined,
): value is Extract<KnownValue, { readonly kind: "list" | "set" }> {
  return (
    typeof value === "object" && value !== null && (value.kind === "list" || value.kind === "set")
  );
}

function wrap(value: StaticScalar | undefined): StaticScalar[] | undefined {
  return value === undefined ? undefined : [value];
}
