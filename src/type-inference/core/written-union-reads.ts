// The reads of a written union the base's screen refused, or of a type it refused (#3965, report 90610, ruling 91623):
// one passes at a consuming use (clause 2), a written destination (clause 3), an observing parameter (#2768), a call
// statement, or with a `number` at a finishing use (#6140). Other reads stay held (clause 4), #5945's literal cells
// too. A store the identity view would make a key's declaration keeps "this written type" (clause 5).

import type {
  AssignmentStatement,
  CallExpression,
  Expression,
  GlobalStatement,
  LetStatement,
  Statement,
  TypeAnnotation,
} from "../../ast.js";
import { staticText, statementExpressions, unwrap } from "../../expression-children.js";
import { isConversion } from "../../conversions.js";
import { lazyDefaultArgument } from "../../lazy-defaults.js";
import type { PlaceId, TypeTerm } from "../graph.js";
import { family } from "./admission/kinds.js";
import type { Answers } from "./answers.js";
import {
  declarationOf,
  declarations,
  flowNodeAt,
  isTransfer,
  nodeOf,
  OutsideContract,
  type SliceIndex,
  storedValue,
  storePlace,
  transferAt,
} from "./check-result/slice-index.js";
import { knownNumber } from "./check-result/check-result.js";
import { conversionDefaulted, failsOnText } from "./check-result/conversion-operands.js";
import { Observations, scalarDepth } from "./check-result/observations.js";
import { Contracts } from "./check-result/store-contracts.js";
import { termAt, typeKinds, writtenOf } from "./contract/terms.js";
import type { IdentityView } from "./identity-view.js";
import type { ItemTag } from "./items.js";
import { runCheckedWarning } from "./messages/run-checked.js";
import { leaves } from "./narrowing/kind-bits.js";
import { programSyntax } from "./program-syntax.js";
import { propertyStep } from "./projection-steps.js";
import { namesOnly, type Outside, runChecked, screenReads } from "./slice-syntax.js";
import { operandRules, positionsOf, runCheckedPosition } from "./slice-syntax/operand-rules.js";
import { numberBesideFamilies, shownNumberUnion } from "./slice-syntax/union-reads.js";

/** A read of a written union at a consumer outside the closed set (clause 4). */
const UNION_READ = "this read of a written union";
/** The refusal of a read of a written union in a collection literal's cell that lands in no written place (#5945). */
const UNION_CELL_READ = "this read of a written union into a collection literal";
/** A store the identity view would turn into its key's declaration (clause 5), as the screen words a written type. */
const WRITTEN_TYPE = "this written type";

type Refused = Generator<Outside, void, undefined>;

/**
 * The operators whose operands a read may be (clause 2): a comparison, a logical operation, `*` and `-`; `+` where
 * `summed` takes the read.
 */
const CONSUMING_OPERATORS: ReadonlySet<string> = new Set([
  "==",
  "!=",
  "<",
  "<=",
  ">",
  ">=",
  "and",
  "or",
  "*",
  "-",
]);

/**
 * What a read of a written union carries: whether it is one, and whether its union holds a `number` at any level, whose
 * every judged read keeps the base's refusal (ruling 92040 point 7) but a `number | string` read at a text's `${…}` and
 * a finishing read (`finishing`, #6140).
 */
interface Carried {
  /** List layers above a scalar union without `number`, zero for the union itself, null for any other shape. */
  readonly depth: number | null;
  readonly union: boolean;
  readonly number: boolean;
  /** The written kinds the read itself holds (`typeKinds` of its place's term), narrowed by its items where they do. */
  readonly tags: readonly ItemTag[] | null;
  /** The written kinds before that narrowing: a load's default gives them whatever the variable holds there. */
  readonly written: readonly ItemTag[] | null;
  /**
   * Whether the term is `number | string` itself (#6140): its read passes at a text's `${…}` also under `Reads.held`
   * (r4-502). The screen decides where such a term stands: a `let`'s own type and a function's result
   * (`numberBesideFamilies`); it refuses the form at a parameter and a global, whose reads this would admit too.
   */
  readonly shown: boolean;
  /**
   * Whether the read is a whole read of a `let`, or a call of a function, whose own type or result is
   * `numberBesideFamilies`'s (#6140): it passes where a use finishes it (`finishedRead`).
   */
  readonly finishing: boolean;
}

/**
 * The facts the three gates share: the statement each statement-level expression stands in, the written terms' unions
 * (memoized per term), the reads judged (the module comment), and the `let`s by place.
 */
interface Reads {
  readonly answers: Answers;
  readonly index: SliceIndex;
  readonly view: IdentityView;
  /**
   * Whether one literal key has a union receiver and a load without a written receiver, which reads the key's declared
   * union without a variable the gate judges (ADR 0021 rule 6.2): every finishing `let` but `number | string` then
   * keeps the base's answer, and every finishing read but a `number | string` one at a text's `${…}` stays held
   * (#6140, #7118).
   */
  readonly held: boolean;
  readonly statementOf: (expression: Expression) => Statement | undefined;
  /** The assignment whose target `expression` is. */
  readonly assignmentOf: (expression: Expression) => AssignmentStatement | undefined;
  readonly lets: () => ReadonlyMap<PlaceId, LetStatement>;
  readonly contracts: () => Contracts;
  /**
   * Whether any read can carry a written union: a declaration judged or a read the screen lifted, without which
   * `carried` is `null` for every read and `unionCellReads` and `unionReads` refuse none (#7306).
   */
  readonly judges: boolean;
  /**
   * What the read of `read` carries by the analysis's resolved place and path (clause 1): its place's written term
   * there, a union of more than one family, or with `number`, at any level; or, for a call of an author function, its written
   * result. `null` for no written union, and for a read the gates do not judge.
   */
  readonly carried: (read: Expression) => Carried | null;
  /** Whether a place is a `finishing` declaration's own (#6140), the whole `let` or result, which the gate judges. */
  readonly finishes: (place: { readonly id: PlaceId; readonly path: readonly string[] }) => boolean;
  /** The sites of the operands an operator's compile error names, by `siteKey` (`summed`). */
  readonly erredOperands: () => ReadonlySet<string>;
}

export function readsOf(answers: Answers, index: SliceIndex, view: IdentityView): Reads {
  const statementOf = new Map<Expression, Statement>();
  for (const statement of index.statements)
    for (const expression of statementExpressions(statement))
      statementOf.set(expression, statement);
  const targets = new Map<Expression, AssignmentStatement>();
  for (const assignment of index.assignments) targets.set(assignment.target, assignment);
  // (the reads of a root union the base's screen refused, by their source node, which the screen's walk finds again)
  const lifted = view.source.files.some((file) => programSyntax(file.program).union)
    ? screenReads(view.source.files)
    : new Set<Expression>();
  answers.messageWork(
    2 * (index.statements.length + index.expressions.length) + index.assignments.length,
  );
  const memo = new WeakMap<TypeTerm, Carried>();
  // (the sites of the declarations whose every read is judged, as their places' sites name them: a type the base refused)
  const judged = new Set<string>();
  // (of those, the `let`s and the results whose reads may finish at a use, #6140)
  const finishing = new Set<string>();
  for (const statement of index.statements) {
    const file = index.fileOf(statement);
    for (const { span, annotation, root } of writtenDeclarations(statement)) {
      const key = siteKey(file, span.start.offset, span.end.offset);
      if (namesOnly(annotation, root)) judged.add(key);
      if (root && numberBesideFamilies(annotation)) finishing.add(key);
    }
  }
  // (each function's result place by its site, the function's name, where a call's written result is read)
  const results = new Map<string, PlaceId>();
  const places = answers.program().places;
  for (const { id, site, kind } of places)
    if (kind.kind === "result" && site !== null)
      results.set(siteKey(site.file, site.start, site.end), id);
  answers.messageWork(places.length);
  const carriedAt = (read: Expression, id: PlaceId, path: readonly string[]): Carried | null => {
    const { site, kind } = answers.program().place(id);
    if (site === null) return null;
    if (!judged.has(siteKey(site.file, site.start, site.end)) && !lifted.has(view.sourceOf(read)))
      return null;
    const written = writtenOf(kind);
    const term = written === null ? null : termAt(written, path);
    if (term === null) return null;
    let carried = memo.get(term);
    if (carried === undefined) {
      carried = termCarried(term);
      answers.messageWork(1);
      memo.set(term, carried);
    }
    if (!carried.union) return null;
    return path.length === 0 && finishing.has(siteKey(site.file, site.start, site.end))
      ? { ...carried, finishing: true }
      : carried;
  };
  let contracts: Contracts | null = null;
  let erredOperands: Set<string> | null = null;
  // (a call of an author function, or a selection of its result, `path` below it: its written result's term there)
  const resultCarried = (call: CallExpression, read: Expression, path: readonly string[]) => {
    const callee = index.authorOf(call);
    const { span } = callee?.name ?? {};
    const id =
      callee === undefined || span === undefined
        ? undefined
        : results.get(siteKey(index.fileOf(callee), span.start.offset, span.end.offset));
    return id === undefined ? null : carriedAt(read, id, path);
  };
  return {
    answers,
    index,
    view,
    held: finishing.size > 0 && inheritsUnion(answers),
    statementOf: (expression) => statementOf.get(expression),
    assignmentOf: (expression) => targets.get(expression),
    lets: () => declarations(answers, index),
    contracts: () => (contracts ??= new Contracts(answers, index, declarations(answers, index))),
    erredOperands: () => {
      if (erredOperands !== null) return erredOperands;
      erredOperands = new Set();
      answers.messageWork(answers.diagnostics.length);
      for (const diagnostic of answers.diagnostics)
        if (
          diagnostic.class === "compile-error" &&
          "rule" in diagnostic &&
          diagnostic.rule.rule === "operator"
        )
          for (const { file, start, end } of diagnostic.rule.operands)
            erredOperands.add(siteKey(file, start, end));
      return erredOperands;
    },
    judges: judged.size > 0 || lifted.size > 0,
    finishes: ({ id, path }) => {
      const { site } = answers.program().place(id);
      if (site === null || path.length > 0) return false;
      const key = siteKey(site.file, site.start, site.end);
      return judged.has(key) && finishing.has(key);
    },
    carried: (read) => {
      const node = flowNodeAt(answers, index, read);
      const answer = node === undefined ? null : answers.at(node);
      const place = read.kind === "callExpression" ? null : (answer?.place ?? null);
      let carried: Carried | null = null;
      if (read.kind === "callExpression") carried = resultCarried(read, read, []);
      else if (place !== null) carried = carriedAt(read, place.id, place.path);
      else {
        // (a selection of a call's result, which no place holds)
        const path: string[] = [];
        let at: Expression = read;
        while (at.kind === "indexExpression" || at.kind === "propertyAccessExpression") {
          path.unshift(at.kind === "indexExpression" ? "element" : propertyStep(at.property.name));
          at = unwrap(at.object);
        }
        if (at.kind === "callExpression") carried = resultCarried(at, read, path);
      }
      if (carried === null) return null;
      if (answer === null) return carried;
      // (a union the read's items narrow to some of its written kinds, as after `is string`, holds those alone; an item
      // of another kind narrows none)
      const written = carried.tags;
      if (written === null || answer.items.some((item) => !written.includes(item.tag)))
        return carried;
      const tags = written.filter((tag) => answer.items.some((item) => item.tag === tag));
      return { ...carried, tags };
    },
  };
}

/** A declaration with a written type, spanned as its place's site; `root` a `let`'s or a result's. */
interface WrittenDeclaration {
  readonly span: Statement["span"];
  readonly annotation: TypeAnnotation;
  readonly root: boolean;
}

/**
 * A statement's declarations with a written type: a `let`'s and a `global`'s, a function's parameters and its result
 * (spanned as its name, as the collector places it).
 */
function writtenDeclarations(statement: Statement): WrittenDeclaration[] {
  if (statement.kind === "letStatement" || statement.kind === "globalStatement")
    return statement.typeAnnotation === null
      ? []
      : [
          {
            span: statement.span,
            annotation: statement.typeAnnotation,
            root: statement.kind === "letStatement",
          },
        ];
  if (statement.kind !== "functionDeclaration") return [];
  const found: WrittenDeclaration[] = [];
  for (const parameter of statement.parameters)
    if (parameter.typeAnnotation !== null)
      found.push({ span: parameter.span, annotation: parameter.typeAnnotation, root: false });
  if (statement.returnTypeAnnotation !== null)
    found.push({
      span: statement.name.span,
      annotation: statement.returnTypeAnnotation,
      root: true,
    });
  return found;
}

function siteKey(file: number, start: number, end: number): string {
  return `${file}:${start}:${end}`;
}

/**
 * `Reads.held`, read in the analysis's view: a load with a written receiver is that variable's, whose reads the gate
 * judges, and a second written type is rule 6.2's error (`storageKeyDiagnostics`). An identity call's store keeps "this
 * written type" only where `namesOnly` takes its type (`keyDeclarations`), and the view reads an identity call in a key
 * as its literal, which V30 §25 counts as computed (#6103).
 */
function inheritsUnion(answers: Answers): boolean {
  const keys = answers.storageKeys();
  answers.messageWork(keys.size);
  for (const { loads } of keys.values()) {
    answers.messageWork(loads.length);
    if (loads.length < 2) continue;
    let union = false;
    let unwritten = false;
    for (const { constraint } of loads) {
      union ||= constraint.receiver?.kind === "union";
      unwritten ||= constraint.receiver === null;
      if (union && unwritten) return true;
    }
  }
  return false;
}

const isNumber = (term: TypeTerm): boolean => term.kind === "atom" && term.name === "number";

/** Whether a term holds a union of more than one family, or with `number`, at any level, and whether it holds `number`. */
function termCarried(term: TypeTerm): Carried {
  let union = false;
  let number = false;
  const pending: TypeTerm[] = [term];
  for (let next = pending.pop(); next !== undefined; next = pending.pop())
    switch (next.kind) {
      case "atom":
        if (next.name === "number") number = true;
        break;
      case "union":
        // (one with `number` too, as `number?` in a root union's collection: its reads keep the base's refusal)
        if (!family(typeKinds(next)) || next.members.some(isNumber)) union = true;
        for (const member of next.members) pending.push(member);
        break;
      case "list":
      case "set":
      case "dict":
        pending.push(next.element);
        break;
      case "object":
        for (const property of next.properties ?? []) pending.push(property.type);
        break;
      default:
        break;
    }
  const tags = typeKinds(term);
  const shown =
    term.kind === "union" &&
    term.members.length === 2 &&
    term.members.every((member) => member.kind === "atom") &&
    term.members.some(isNumber) &&
    term.members.some((member) => member.kind === "atom" && member.name === "string");
  return {
    union,
    number,
    tags,
    written: tags,
    shown,
    finishing: false,
    depth: union && !number ? scalarDepth(term) : null,
  };
}

/**
 * A union with a `number` keeps its gate even at an observing call, and passes only a finishing use (#6140).
 * A literal's cell of a union without one is `unionCellReads`'.
 */
export function* unionReads(reads: Reads): Refused {
  const { index } = reads;
  let observed: Observations | undefined;
  for (const read of index.expressions) {
    if (
      read.kind !== "identifier" &&
      read.kind !== "propertyAccessExpression" &&
      read.kind !== "indexExpression" &&
      read.kind !== "callExpression"
    )
      continue;
    const carried = reads.carried(read);
    if (carried === null) continue;
    const consumer = carried.number
      ? finishedRead(reads, read, carried)
      : consumed(reads, read, carried);
    if (consumer === false && carried.depth !== null) {
      const { outer, identity } = outermost(reads, read);
      const argument = index.storeOf(outer);
      if (!identity && argument?.kind === "positionalArgument" && argument.value === outer) {
        const place = transferAt(reads.answers, index, outer, "argument");
        if (place !== null && place.path.length === 0) {
          observed ??= new Observations(reads.answers);
          if (observed.only(place.id, carried.depth)) continue;
        }
      }
    }
    const outside = { file: index.fileOf(read), span: read.span, what: UNION_READ };
    if (consumer === false) yield outside;
    // (a run-checked row whose domain may refuse a member: the warning and the check at the use, not the initializer's)
    else if (consumer === "warn") {
      // (a conversion without a `default:`, which its warning suggests, V30 §13)
      const call = index.parentOf(outermost(reads, read).outer);
      yield call?.kind === "callExpression" &&
      call.callee.kind === "identifier" &&
      isConversion(call.callee.name)
        ? runChecked(
            outside,
            runCheckedWarning({ check: "conversion", value: read, call: call.callee.name }),
            "creator can act",
          )
        : runChecked(outside, runCheckedWarning({ check: "type", value: read }));
    }
  }
}

/**
 * Whether a read of a union holding a `number`, through source parentheses but no identity call, stands at a use that
 * finishes it (#6140, r4-537): a call statement (`dropped`); a text's `${…}` (of `number | string` also under
 * `Reads.held`, r4-502); and for a `finishing` read where the hold is off, the closed list below, whose uses show,
 * compare, test, convert or store the value (V30 §§12–13) and pass no `number` on to a place the gate does not judge.
 */
function finishedRead(reads: Reads, read: Expression, carried: Carried): boolean {
  const { outer, identity } = outermost(reads, read);
  if (identity) return false;
  const parent = reads.index.parentOf(outer) ?? reads.statementOf(outer);
  if (dropped(parent, outer)) return true;
  if (carried.shown && parent?.kind === "stringLiteral") return true;
  if (!carried.finishing || reads.held) return false;
  switch (parent?.kind) {
    case "stringLiteral":
      // (`${…}` of a list selects one element, V30 §16)
      return carried.written !== null && !carried.written.includes("list");
    case "sayStatement":
    case "sayExpression":
    case "typeTestExpression":
      return parent.value === outer;
    case "switchStatement":
      return parent.subject === outer;
    case "binaryExpression":
      // (an ordering of a read `summed` would take: narrowed to one kind, or one its operator error names)
      return (
        parent.operator === "==" ||
        parent.operator === "!=" ||
        (ORDERING.has(parent.operator) && summed(reads, read, outer, carried))
      );
    case "callExpression":
      return integerConversion(reads, parent, outer);
    case "letStatement":
    case "returnStatement":
      return storedWhole(reads, outer, carried);
    case "assignmentStatement":
      return (
        parent.value === outer && parent.operator === "=" && storedWhole(reads, outer, carried)
      );
    default:
      return false;
  }
}

/** The comparisons that order their operands, which give a `boolean` (V30 §5). */
const ORDERING: ReadonlySet<string> = new Set(["<", "<=", ">", ">="]);

/**
 * Whether `value` is a store's whole value into a `finishing` declaration's own place that holds each of its kinds, an
 * equal or wider union (V30 §13), whose reads the gate judges in turn; a place it does not judge, as `number` or
 * `number?`, would hand the `number` to the plain deciders.
 */
function storedWhole(reads: Reads, value: Expression, carried: Carried): boolean {
  const place = storedPlace(reads, value);
  if (place === null || !reads.finishes(place) || carried.tags === null) return false;
  const term = writtenOf(reads.answers.program().place(place.id).kind);
  const kinds = term === null ? [] : typeKinds(term);
  return carried.tags.every((tag) => kinds.includes(tag));
}

/**
 * Whether `call` is `toInteger(value, default: d)` with `value` its first positional argument and `d` a whole number the
 * shared known-value fold gives (`knownNumber`), as a literal `0` or `-1` is; the conversion's own rule judges the
 * default's type (V30 §13).
 */
function integerConversion(reads: Reads, call: CallExpression, value: Expression): boolean {
  const fallback = lazyDefaultArgument(call);
  if (
    fallback?.operation !== "toInteger" ||
    call.arguments[0]?.kind !== "positionalArgument" ||
    call.arguments[0].value !== value
  )
    return false;
  const fold = knownNumber(reads.answers, reads.index, fallback.argument.value);
  return fold !== undefined && Number.isInteger(fold);
}

/** Whether a read's parent is a call statement that drops it, so that no use meets the value (#6140). */
function dropped(parent: Statement | Expression | undefined, outer: Expression): boolean {
  return parent?.kind === "expressionStatement" && parent.expression === outer;
}

/**
 * The outermost source parentheses around `read`, where a read is judged, and whether one of them stands for an
 * identity call, which the view reads as its argument in parentheses (r4-452).
 */
function outermost(reads: Reads, read: Expression): { outer: Expression; identity: boolean } {
  const { index, view } = reads;
  let outer = read;
  let identity = false;
  for (
    let up = index.parentOf(outer);
    up?.kind === "parenthesizedExpression";
    up = index.parentOf(outer)
  ) {
    if (view.sourceOf(up).kind === "callExpression") identity = true;
    outer = up;
  }
  return { outer, identity };
}

/**
 * Whether the consumer of `read` uses it up (clause 2) or is a written place that receives it whole (clause 3), or
 * `"cell"` for a literal's cell, which `unionCellReads` judges, or `"warn"` at a run-checked row whose domain may
 * refuse one of its members. A read is judged at its outermost source parentheses; the parentheses that stand for an
 * identity call are an untyped argument (clause 3), except as a literal key's load's `default:`.
 */
// DEPTH: two calls: the inner call's read is the load, no identifier, so it takes no load's branch again
function consumed(reads: Reads, read: Expression, carried: Carried): boolean | "cell" | "warn" {
  const { index } = reads;
  const { outer, identity } = outermost(reads, read);
  const parent: Statement | Expression | undefined =
    index.parentOf(outer) ?? reads.statementOf(outer);
  // (a variable's whole read as a literal key's load's `default:`, directly or as an identity call's argument, which the
  // view reads as that argument (r4-452): the default gives the variable's written type (ADR 0021 rule 6.2), and the load
  // is judged as the read at its own consumer, by those written kinds, which must use it up or take it whole)
  if (parent?.kind === "loadExpression")
    return (
      read.kind === "identifier" &&
      parent.defaultValue === outer &&
      staticText(parent.key) !== undefined &&
      consumed(reads, parent, { ...carried, tags: carried.written }) === true
    );
  if (identity) return false;
  if (dropped(parent, outer)) return true;
  if (parent === undefined) {
    // (an assignment's variable: `=` writes it, `+=` reads it on its checked arithmetic path)
    const assignment = reads.assignmentOf(outer);
    if (assignment !== undefined)
      return assignment.operator === "=" || assignment.operator === "+=";
    return received(reads, outer, carried);
  }
  // (a run-checked row's operand, and a text's `${…}`, which is its own row)
  if (parent.kind === "stringLiteral") return true;
  const position = positionsOf(parent).find(([, operand]) => operand === outer)?.[0];
  if (position !== undefined && runCheckedPosition(parent.kind, position)) {
    // (beside a conversion's `default:`, V30 §13 asks no warning: the conversion's own gate decides, `slice-answers.ts`;
    // else a kind the read holds outside the row's kinds, or text at a conversion that may fail on it)
    if (parent.kind === "callExpression" && conversionDefaulted(parent)) return true;
    const rule = operandRules(parent.kind)?.[position];
    const takes = rule?.takes ?? [];
    const textMayFail =
      parent.kind === "callExpression" &&
      parent.callee.kind === "identifier" &&
      failsOnText(parent.callee.name);
    const allowed =
      rule?.tested === true
        ? reads.answers.provedAllowed(nodeOf(reads.answers, index, read))
        : null;
    const members = (carried.tags ?? (["unknown"] as const)).filter((tag) => leaves(allowed, tag));
    return members.some((tag) => !takes.includes(tag) || (textMayFail && tag === "string"))
      ? "warn"
      : true;
  }
  switch (parent.kind) {
    case "listLiteral":
    case "setLiteral":
    case "dictLiteral":
    case "objectLiteral":
      return "cell";
    case "binaryExpression":
      return parent.operator === "+"
        ? summed(reads, read, outer, carried)
        : CONSUMING_OPERATORS.has(parent.operator);
    case "unaryExpression":
      return parent.operator === "not";
    case "typeTestExpression":
      return parent.value === outer;
    case "propertyAccessExpression":
      return parent.object === outer;
    case "indexExpression":
      return parent.object === outer || parent.index === outer;
    case "switchStatement":
      return parent.subject === outer;
    // A say consumes the shown value. Only a message handle can pass on (V30 §§16, 37).
    case "sayStatement":
    case "sayExpression":
      return parent.value === outer;
    case "ifStatement":
    case "whileStatement":
      return parent.condition === outer;
    case "callExpression": {
      // (a method's receiver, which the method uses up; a value callee is held; an argument of an author function
      // whose parameter has a written type; a built-in's is its checked row's)
      if (parent.callee === outer) return false;
      if (parent.callee.kind === "propertyAccessExpression" && parent.callee.object === outer)
        return true;
      const argument = parent.arguments.find((each) => each.value === outer);
      if (argument === undefined || index.calleeOf(argument) === undefined) return false;
      const place = transferAt(reads.answers, index, outer, "argument");
      return place !== null && receivedAt(reads, place, carried);
    }
    case "assignmentStatement":
      // (a part of the target, its receiver or its key, selects the written place a store writes; `+=` on its checked
      // arithmetic path, either side; `=` a store)
      if (parent.value !== outer) return true;
      return (
        parent.operator === "+=" || (parent.operator === "=" && received(reads, outer, carried))
      );
    case "letStatement":
    case "globalStatement":
    case "returnStatement":
      return received(reads, outer, carried);
    default:
      return false;
  }
}

/**
 * The collection kinds a read may be narrowed to: their `+` may join them (a list's, `operator-table.ts`), and a join
 * holds the read's elements, written union and all, further on.
 */
const CARRYING_SUMS: ReadonlySet<ItemTag> = new Set(["list", "set", "dict"]);

/**
 * Whether a `+` uses up its operand `read` (#3965, V30 §13 "Union types"), or an ordering a finishing one (#6140): a
 * read narrowed to one kind that is no collection, as after `is integer` or an assignment, whose sum holds none of the
 * union; or one at an operand site an operator's compile error names, which publication delivers with no runnable plan.
 * Any other read stays held.
 */
function summed(reads: Reads, read: Expression, operand: Expression, carried: Carried): boolean {
  const tags = carried.tags;
  if (tags !== null && tags.length === 1 && !CARRYING_SUMS.has(tags[0]!)) return true;
  const file = reads.index.fileOf(read);
  const erred = reads.erredOperands();
  return [read, operand].some(({ span }) =>
    erred.has(siteKey(file, span.start.offset, span.end.offset)),
  );
}

/**
 * Clause 3: whether `value` is a store's whole value into a written place that checks or keeps its union, the store a
 * `let`, a `global`, an assignment, an argument of an author function, a parameter's default or a `return`. A bare or
 * open written place (`unknown` among its kinds) erases the union's path.
 */
function received(reads: Reads, value: Expression, carried: Carried): boolean {
  const place = storedPlace(reads, value);
  return place !== null && receivedAt(reads, place, carried);
}

/** The place a store whose whole value is `value` writes, or `null` (`received`). */
function storedPlace(
  reads: Reads,
  value: Expression,
): { readonly id: PlaceId; readonly path: readonly string[] } | null {
  const { answers, index } = reads;
  const store = index.storeOf(value);
  if (store === undefined || storedValue(store) !== value) return null;
  // (a statement or an add the flow graph has no node for writes no place it answers)
  if (!isTransfer(store) && flowNodeAt(answers, index, store) === undefined) return null;
  return storePlace(answers, index, store);
}

/** Whether a written place that checks or keeps a union takes the value whole (`received`). */
function receivedAt(
  reads: Reads,
  place: { readonly id: PlaceId; readonly path: readonly string[] },
  carried: Carried,
): boolean {
  const { answers } = reads;
  const admitted = answers.place(place.id, place.path).admitted;
  if (admitted.by !== "written" || admitted.kinds.includes("unknown")) return false;
  // (a union below the value's own level, which an open part of the written place would erase: a bare collection's
  // element or an `object`'s properties)
  if (carried.tags !== null && family(carried.tags)) {
    const term = writtenOf(answers.program().place(place.id).kind);
    const at = term === null ? null : termAt(term, place.path);
    if (at === null || openTerm(at)) return false;
  }
  return true;
}

/** Whether a written term has an open part: a bare collection's element (`dynamic`) or an `object`'s properties. */
function openTerm(term: TypeTerm): boolean {
  const pending: TypeTerm[] = [term];
  for (let next = pending.pop(); next !== undefined; next = pending.pop())
    switch (next.kind) {
      case "dynamic":
        return true;
      case "object":
        if (next.properties === null) return true;
        for (const property of next.properties) pending.push(property.type);
        break;
      case "union":
        for (const member of next.members) pending.push(member);
        break;
      case "list":
      case "set":
      case "dict":
        pending.push(next.element);
        break;
      default:
        break;
    }
  return false;
}

/**
 * #5945: a read of a written union (a name, a property, an index, a call of an author function) in a collection
 * literal's cell or an object literal's property that lands in no written place that takes it whole (`receivedAt` at
 * `Contracts.landing`): the cell would take its kinds unchecked (ADR 0021 1.3, #5758).
 */
export function* unionCellReads(reads: Reads): Refused {
  const { index } = reads;
  for (const literal of index.expressions) {
    const cells =
      literal.kind === "listLiteral" || literal.kind === "setLiteral"
        ? literal.elements
        : literal.kind === "dictLiteral"
          ? literal.entries.map((entry) => entry.value)
          : literal.kind === "objectLiteral"
            ? literal.properties.map((property) => property.value)
            : [];
    for (const cell of cells) {
      const read = unwrap(cell);
      if (
        read.kind !== "identifier" &&
        read.kind !== "propertyAccessExpression" &&
        read.kind !== "indexExpression" &&
        read.kind !== "callExpression"
      )
        continue;
      const carried = reads.carried(read);
      // (a union with a `number` keeps the base's sentence at every read, `unionReads`', ruling 92040 point 7)
      if (carried === null || carried.number) continue;
      const landing = reads.contracts().landing(read);
      if (landing !== null && receivedAt(reads, landing, carried)) continue;
      yield { file: index.fileOf(read), span: read.span, what: UNION_CELL_READ };
    }
  }
}

/**
 * Clause 5: a store whose written variable the screen takes by #3965's names alone (`namesOnly` at the declaration's own
 * root, as `readsOf`'s `judged` asks it), `let`, `global` or `=`, whose original value is no load but whose view, through
 * identity calls and parentheses, is a load of a literal key: the view would make it that key's declaration (V30 §25,
 * ADR 0021 6.2), so it keeps "this written type".
 */
export function* keyDeclarations(reads: Reads): Refused {
  const { answers, index, view } = reads;
  // (under the hold, every `let` the read gate would let finish but the base's own `number | string`, #6140)
  if (reads.held)
    for (const local of index.lets) {
      const type = local.typeAnnotation;
      if (type !== null && numberBesideFamilies(type) && !shownNumberUnion(type))
        yield { file: index.fileOf(local), span: type.span, what: WRITTEN_TYPE };
    }
  const stores: (LetStatement | GlobalStatement | AssignmentStatement)[] = [
    ...index.lets,
    ...index.statements.filter((each): each is GlobalStatement => each.kind === "globalStatement"),
    ...index.assignments.filter(
      (each) => each.operator === "=" && each.target.kind === "identifier",
    ),
  ];
  for (const store of stores) {
    const viewed = unwrap(storedValue(store));
    if (viewed.kind !== "loadExpression" || staticText(viewed.key) === undefined) continue;
    const original = view.sourceOf(store);
    if (unwrap(storedValue(original)).kind === "loadExpression") continue;
    if (store.kind === "assignmentStatement" && flowNodeAt(answers, index, store) === undefined)
      continue;
    let declaration;
    try {
      declaration = declarationOf(answers, index, reads.lets(), store);
    } catch (error) {
      // (an assignment to a name with no declaration the slice follows)
      if (!(error instanceof OutsideContract)) throw error;
      continue;
    }
    const written = declaration.typeAnnotation;
    const root = declaration.kind === "letStatement" || declaration.kind === "functionResult";
    if (written === null || !namesOnly(written, root)) continue;
    yield {
      file: index.fileOf(store),
      span: store.kind === "assignmentStatement" ? storedValue(store).span : written.span,
      what: WRITTEN_TYPE,
    };
  }
}
