import type { Expression, LetStatement, Statement } from "../../../ast.js";
import { dictMethod, dictProperty, onlyReadsDict } from "../../../dict-operations.js";
import { isChoiceAsk } from "../../../ask-options.js";
import { expressionParts, statementExpressions } from "../../../expression-children.js";
import { listMethod, onlyReadsList } from "../../../list-methods.js";
import type { TypeCheckPlan, TypePlan } from "../../../plan/model.js";
import { SPEAKER_FIELD_DOMAINS } from "../../../speaker-terms.js";
import type { Answers } from "../answers.js";
import { ContractDescriptors, type LevelProof } from "../contract-descriptors.js";
import { REASON, type ItemTag } from "../items.js";
import { propertyStep } from "../program.js";
import type { StaticDiagnostic } from "../result.js";
import { provesAtLeastAsStrict } from "./kept-checks.js";
import { CARRIED } from "./literal-cell-forms.js";
import type { ReservedCell } from "./reserved-cells.js";
import {
  addsList,
  declarations,
  nodeOf,
  type SliceIndex,
  type Store,
  storedValue,
  unwrap,
} from "./slice-index.js";
import { mayBeSpeaker } from "./speaker-flow-input.js";
import { Contracts } from "./store-contracts.js";
import { BUILT, type Debt, unmodelled, WrittenLiteralLets } from "./written-literal-lets.js";

const LITERALS = new Set(["listLiteral", "setLiteral", "dictLiteral", "objectLiteral"]);
/** The operators that read a literal whole without keeping it: a comparison of it. */
const COMPARING = new Set(["==", "!="]);
/** What a method that only reads its receiver gives that holds none of its cells but at most one, read. */
const READ_RESULTS = new Set(["boolean", "integer", "integer?", "string", "element", "value"]);

/** The kinds a literal cell's warning names alone (`literalCellMessage`). */
const NAMED_KINDS: readonly ItemTag[] = ["integer", "number", "string", "boolean"];

/** What the cell rule adds: each cell's check, and the warnings that go with them. */
export interface LiteralCellRule {
  readonly checks: ReadonlyMap<Expression, TypeCheckPlan>;
  /**
   * Each warning, with the expressions that hold its cell, a store's or an error at one of them saying it already, and
   * the literal no literal holds that it stands in; `value`, the value a whole read of a variable or a host name gives,
   * whose second warning against one type the route does not publish (#5758), else `null`.
   */
  readonly warnings: readonly {
    readonly warning: StaticDiagnostic;
    readonly cell: Expression;
    readonly same: readonly Expression[];
    readonly top: Expression;
    readonly value: string | null;
  }[];
}

/** A literal's place among its parents: the step a literal parent takes to it, `null` for any other parent. */
interface Parent {
  readonly parent: Expression;
  readonly step: string | null;
}

/**
 * Who owns a literal's value: a written place's type along its path, or the literal's own decision; `start`, of the
 * start value of a speaker's custom property.
 */
type Owner = { readonly written: TypePlan } | { readonly own: true; readonly start?: true } | null;

/** A place of a literal's type: one property, or all elements of one collection together. */
interface Place {
  readonly up: Place | null;
  readonly below: Map<string, Place>;
  /** Whether a known collection or record stands here that the type decided for the literal does not prove. */
  uncounted: boolean;
  /** Whether a place inside this one is `uncounted`. */
  under: boolean;
}

/** A level the analysis left unsettled or in conflict: no type is established there. */
class Unsettled extends Error {}

/**
 * The cell rule (V30 §12, #5758, docs/specifications/type-inference-accepted-record/admission.md#r4-509): a cell of a
 * literal whose receiving type is established at the cell's whole path gets that type's check where it is built, with
 * the warning, unless its value there is proved of it; so does outside data a write brings into a written literal
 * `let` (`WrittenLiteralLets`). `taken` are the cells the base already checks.
 */
export function literalCellRule(
  answers: Answers,
  index: SliceIndex,
  written: { readonly lets: ReadonlySet<LetStatement> } | undefined,
  taken: ReadonlyMap<Expression, TypeCheckPlan>,
  /** The type the base's check of a store reads its value as, `null` where it has none. */
  storeCheck: (store: Store) => TypePlan | null = () => null,
  /** #4551: the cells reserved before the pass (`reservedCells`): each host value's check is its reservation's. */
  reserved: ReadonlyMap<Expression, ReservedCell> = new Map(),
): LiteralCellRule {
  const parents = new Map<Expression, Parent>();
  const literals: Expression[] = [];
  const pending = [...index.expressions];
  const seen = new Set<Expression>();
  for (let expression = pending.pop(); expression !== undefined; expression = pending.pop()) {
    if (seen.has(expression)) continue;
    seen.add(expression);
    answers.messageWork(1);
    if (LITERALS.has(expression.kind)) literals.push(expression);
    const steps = new Map<Expression, string>();
    if (expression.kind === "listLiteral" || expression.kind === "setLiteral")
      for (const element of expression.elements) steps.set(element, "element");
    else if (expression.kind === "dictLiteral")
      for (const entry of expression.entries) steps.set(entry.value, "element");
    else if (expression.kind === "objectLiteral")
      for (const property of expression.properties)
        steps.set(property.value, propertyStep(property.name.name));
    for (const child of expressionParts(expression)) {
      parents.set(child, {
        parent: expression,
        step: steps.get(child) ?? (expression.kind === "parenthesizedExpression" ? "" : null),
      });
      pending.push(child);
    }
  }
  /** The expression that holds `expression` through parentheses, and the step it takes. */
  const above = (expression: Expression): Parent | undefined => {
    let up = parents.get(expression);
    while (up !== undefined && up.step === "") {
      answers.messageWork(1);
      up = parents.get(up.parent);
    }
    return up;
  };
  const isMember = (up: Parent | undefined): up is Parent =>
    up !== undefined && up.step !== null && LITERALS.has(up.parent.kind);
  // (each statement's own values, for a literal no expression holds)
  const holders = new Map<Expression, Statement>();
  // (each start value of a speaker's custom property, by the property's name; a built-in field's setter checks its own)
  const starts = new Map<Expression, string>();
  for (const statement of index.statements) {
    for (const value of statementExpressions(statement)) {
      answers.messageWork(1);
      holders.set(unwrap(value), statement);
    }
    if (statement.kind === "speakerDeclaration")
      for (const { name, value } of statement.properties)
        if (!SPEAKER_FIELD_DOMAINS.has(name.name)) starts.set(unwrap(value), name.name);
  }
  /**
   * Whether `access`, a member of a literal, reads it without passing its cells on: a property but a dict literal's
   * `values`, or a call of a method of its receiver's kind that only reads it and gives a scalar or one element.
   */
  const reads = (access: Extract<Expression, { kind: "propertyAccessExpression" }>): boolean => {
    const name = access.property.name;
    const dict = unwrap(access.object).kind === "dictLiteral";
    const call = parents.get(access)?.parent;
    if (call?.kind !== "callExpression" || unwrap(call.callee) !== access)
      return !dict || dictProperty(name)?.gives !== "values";
    const method = dict ? dictMethod(name) : listMethod(name);
    return (
      method !== undefined &&
      (dict ? onlyReadsDict(name) : onlyReadsList(name)) &&
      READ_RESULTS.has(method.result)
    );
  };
  let contracts: Contracts | undefined;
  let storedInto: ReadonlySet<string> | undefined;
  /**
   * The owner of a literal that is no literal's member: a written place it is stored into whole; a `let` no code writes
   * again (`written`); a speaker's custom property that nothing stores into (`storedProperties`, r4-564); or its own
   * decision, where only a form below reads it and none keeps or passes it on. Any other literal (a carrier's operand,
   * a loop's collection) keeps the base's answer.
   */
  const ownerOf = (literal: Expression): Owner => {
    const store = index.storeOf(literal);
    if (store !== undefined && unwrap(storedValue(store)) === literal) {
      contracts ??= new Contracts(answers, index, declarations(answers, index));
      if (contracts.writtenPlace(store)) {
        const type = contracts.stored(store)?.type ?? null;
        return type === null ? null : { written: type };
      }
      return store.kind === "letStatement" && written !== undefined && !written.lets.has(store)
        ? { own: true }
        : null;
    }
    const up = above(literal);
    if (up === undefined) {
      const property = starts.get(literal);
      if (property !== undefined)
        return (storedInto ??= storedProperties(answers, index)).has(property)
          ? null
          : { own: true, start: true };
      const statement = holders.get(literal);
      return store === undefined &&
        (statement?.kind === "expressionStatement" ||
          ((statement?.kind === "sayStatement" || statement?.kind === "saveStatement") &&
            unwrap(statement.value) === literal))
        ? { own: true }
        : null;
    }
    const parent = up.parent;
    const fresh =
      (parent.kind === "indexExpression" && unwrap(parent.object) === literal) ||
      (parent.kind === "propertyAccessExpression" &&
        unwrap(parent.object) === literal &&
        reads(parent)) ||
      (parent.kind === "binaryExpression" && COMPARING.has(parent.operator)) ||
      parent.kind === "typeTestExpression" ||
      parent.kind === "stringLiteral";
    return fresh ? { own: true } : null;
  };
  const ids = new Map(literals.map((literal, id) => [literal, id]));
  const nodes = literals.map((literal) => nodeOf(answers, index, literal));
  // (a literal's own decision at each path: a copy of a written union that may hold several members decides nothing,
  // `decided`; a path nothing else decides is open there, so no cell below it is checked)
  const decidedCells = new ContractDescriptors<null>(
    {
      level: (id, path): LevelProof => {
        answers.messageWork(1);
        if (path.length === 0)
          return {
            by: "decided",
            tags: answers.valueAt(nodes[id]!, []).items.map((item) => item.tag),
            inherited: false,
            unfinished: false,
          };
        const answer = answers.literalCell(nodes[id]!, path);
        if (answer.kind === "stopped" || answer.kind === "conflict") throw new Unsettled();
        if (answer.kind === "none" || answer.decided === null)
          return { by: "undecided", tags: ["unknown"], inherited: false, unfinished: false };
        const tags = answer.decided ?? answer.tags;
        return {
          by: "decided",
          tags: answer.nullable ? [...tags, "null"] : tags,
          inherited: false,
          unfinished: false,
        };
      },
      properties: (id, path) => answers.valueAt(nodes[id]!, path).properties,
    },
    () => ({ elements: null, field: () => null, order: (names) => [...names] }),
    answers.epoch,
  );
  const own = (literal: Expression): TypePlan | null => {
    try {
      const result = decidedCells.result(ids.get(literal)!, [], null, () => {
        throw new Unsettled();
      });
      return result.state === "complete" ? result.ref : null;
    } catch (error) {
      if (!(error instanceof Unsettled)) throw error;
      return null;
    }
  };
  const members = (type: TypePlan): readonly TypePlan[] =>
    type.kind === "union" ? type.members : [type];
  // (each record type's fields by their step, made once a type)
  const fieldsOf = new Map<TypePlan, Map<string, TypePlan>>();
  /**
   * The type one step below `type`, every member that holds that step: `null` where a member leaves it open (an open
   * collection or record, or a record without that property), or none holds it.
   */
  const below = (type: TypePlan, step: string): TypePlan | null => {
    const parts: TypePlan[] = [];
    for (const member of members(type)) {
      answers.messageWork(1);
      if (member.kind === "list" || member.kind === "set" || member.kind === "dict") {
        if (step !== "element" || member.element === null) return null;
        parts.push(member.element);
      } else if (member.kind === "object") {
        let fields = fieldsOf.get(member);
        if (fields === undefined) {
          answers.messageWork(member.properties.length);
          fieldsOf.set(
            member,
            (fields = new Map(
              member.properties.map((each) => [propertyStep(each.name), each.type]),
            )),
          );
        }
        const property = fields.get(step);
        if (property === undefined) return null;
        parts.push(property);
      }
    }
    return parts.length === 0
      ? null
      : parts.length === 1
        ? parts[0]!
        : { kind: "union", members: parts };
  };
  const fits = (tag: string, expected: readonly TypePlan[]): boolean =>
    expected.some(
      (member) => member.kind === tag || (member.kind === "number" && tag === "integer"),
    );
  /**
   * Whether the value of `expression` is of `type` at each level `type` writes, type tests applied there: `proved`,
   * `unproved`, `unmodelled` where a level holds a value the analysis does not model (`unmodelled`), or `wider` where
   * the script's own stores give the variable it copies a number or a `null` there that `type` does not take.
   */
  const proved = (
    expression: Expression,
    type: TypePlan,
  ): "proved" | "unproved" | "unmodelled" | "wider" => {
    const node = nodeOf(answers, index, expression);
    const levels: { type: TypePlan; path: readonly string[] }[] = [{ type, path: [] }];
    let unproved = false;
    let wider = false;
    for (let next = levels.pop(); next !== undefined; next = levels.pop()) {
      answers.messageWork(1);
      const expected = members(next.type);
      const items = answers.valueContract(node, next.path);
      if (items.length === 0 && next.path.length === 0) unproved = true;
      for (const item of items) {
        answers.messageWork(1);
        if (item.tag === "unknown") {
          if (unmodelled(item)) return "unmodelled";
          // (an `unknown` only for a property a record lacks holds nothing: `REASON.missing`)
          if ((item.reasons & ~REASON.missing) !== 0) unproved = true;
        } else if (item.extOnly === true) unproved = true;
        else if (item.tag !== "empty" && !fits(item.tag, expected)) {
          unproved = true;
          wider ||= item.tag === "number" || item.tag === "null";
        }
      }
      for (const member of expected)
        if (member.kind === "list" || member.kind === "set" || member.kind === "dict") {
          if (member.element !== null)
            levels.push({ type: member.element, path: [...next.path, "element"] });
        } else if (member.kind === "object")
          for (const property of member.properties)
            levels.push({ type: property.type, path: [...next.path, propertyStep(property.name)] });
    }
    return wider ? "wider" : unproved ? "unproved" : "proved";
  };
  /** Whether a literal is a choice ask's option, whose elements are each a button's part (V30 §19). */
  const choiceOption = (literal: Expression): boolean => {
    const up = above(literal)?.parent;
    return (
      up?.kind === "interactionExpression" &&
      isChoiceAsk(up.interactionKind) &&
      up.options.some((option) => unwrap(option.expression) === literal)
    );
  };
  const checks = new Map<Expression, TypeCheckPlan>();
  /** Whether `cell` may give a known collection or record. */
  const built = (cell: Expression): boolean => {
    for (const item of answers.valueAt(nodeOf(answers, index, cell), []).items) {
      answers.messageWork(1);
      if (BUILT.has(item.tag)) return true;
    }
    return false;
  };
  /**
   * Whether a cell of a literal or of one inside it may owe a check (`suspect`: outside data, an untyped parameter's
   * value, or kinds of more than one family) and whether one holds an `unmodelled` value. Only each cell's own level
   * is read, so k copies of a k-field record ask no cell's decision (#4636); a part deeper in a cell that is no literal
   * keeps the base's answer here (a written literal `let`'s record copy is the debts' pass's).
   */
  const screen = (literal: Expression): { suspect: boolean; unmodelled: boolean } => {
    let suspect = false;
    const cells: Expression[] = [literal];
    for (let next = cells.pop(); next !== undefined; next = cells.pop()) {
      answers.messageWork(1);
      const expression = unwrap(next);
      if (expression.kind === "listLiteral" || expression.kind === "setLiteral") {
        for (const element of expression.elements) cells.push(element);
        continue;
      }
      if (expression.kind === "dictLiteral") {
        for (const entry of expression.entries) cells.push(entry.value);
        continue;
      }
      if (expression.kind === "objectLiteral") {
        for (const property of expression.properties) cells.push(property.value);
        continue;
      }
      const families = new Set<string>();
      for (const item of answers.valueAt(nodeOf(answers, index, expression), []).items) {
        answers.messageWork(1);
        if (unmodelled(item)) return { suspect: true, unmodelled: true };
        if (
          (item.tag === "unknown" && (item.reasons & ~REASON.missing) !== 0) ||
          item.extOnly === true ||
          item.untypedParameter === true
        )
          suspect = true;
        else if (item.tag !== "null" && item.tag !== "unknown" && item.tag !== "empty")
          families.add(item.tag === "integer" ? "number" : item.tag);
      }
      if (families.size > 1) suspect = true;
    }
    return { suspect, unmodelled: false };
  };
  const tops = new Map<Expression, Expression>();
  for (const top of literals) {
    answers.messageWork(1);
    if (isMember(above(top)) || choiceOption(top)) continue;
    const owner = ownerOf(top);
    if (owner === null) continue;
    // (a literal that decides its own type and holds a value the analysis did not model keeps the base's answer: that
    // value may be what makes a cell optional or wider; a written type decides whatever it holds)
    const { suspect, unmodelled } = screen(top);
    if (!suspect || (unmodelled && "own" in owner)) continue;
    const found: [Expression, TypeCheckPlan][] = [];
    let left = false;
    // (each literal by the type its path receives; under a list's, set's or dict's element a type no peer settles
    // leaves the cells below it as the base has them, under records' fields alone a literal decides its own)
    const at: Place = { up: null, below: new Map(), uncounted: false, under: false };
    const loads: [Expression, TypeCheckPlan, Place][] = [];
    const cells: [Expression, TypePlan, Place][] = [];
    const walk: { expression: Expression; type: TypePlan | null; fields: boolean; at: Place }[] = [
      { expression: top, type: "written" in owner ? owner.written : null, fields: true, at },
    ];
    for (let next = walk.pop(); next !== undefined; next = walk.pop()) {
      answers.messageWork(1);
      const expression = unwrap(next.expression);
      let type = next.type;
      if (LITERALS.has(expression.kind)) {
        if (type === null && next.fields && "own" in owner) type = own(expression);
        const step = (child: Expression, name: string): void => {
          let at = next!.at.below.get(name);
          if (at === undefined)
            next!.at.below.set(
              name,
              (at = { up: next!.at, below: new Map(), uncounted: false, under: false }),
            );
          walk.push({
            expression: child,
            type: type === null ? null : below(type, name),
            fields: next!.fields && name !== "element",
            at,
          });
        };
        if (expression.kind === "listLiteral" || expression.kind === "setLiteral")
          for (const element of expression.elements) step(element, "element");
        else if (expression.kind === "dictLiteral")
          for (const entry of expression.entries) step(entry.value, "element");
        else if (expression.kind === "objectLiteral")
          for (const property of expression.properties)
            step(property.value, propertyStep(property.name.name));
        continue;
      }
      if (type === null) continue;
      cells.push([expression, type, next.at]);
      if (
        reserved.has(expression) ||
        !CARRIED.has(expression.kind) ||
        // (a load without a `default:` is the name pass's `TSV020`, which leaves no plan to check)
        (expression.kind === "loadExpression" &&
          (expression.defaultValue === null || built(expression))) ||
        taken.has(expression) ||
        checks.has(expression) ||
        answers.valueAt(nodeOf(answers, index, expression), []).items.length === 0
      )
        continue;
      const shown = proved(expression, type);
      if (
        (shown === "unmodelled" && "own" in owner) ||
        (shown === "wider" && "own" in owner && owner.start === true)
      ) {
        left = true;
        break;
      }
      if (shown === "proved") continue;
      const check: TypeCheckPlan = { type, place: "this literal cell" };
      if (expression.kind === "loadExpression") loads.push([expression, check, next.at]);
      else found.push([expression, check]);
    }
    if (left) continue;
    // (a known collection or record that is not proved may hold a part the literal's type does not count, such as a
    // `null`: a load at its place, inside it or around it keeps the base's answer, r4-563)
    if (loads.length > 0 && "own" in owner)
      for (const [cell, type, at] of cells) {
        answers.messageWork(1);
        if (!built(cell) || proved(cell, type) === "proved") continue;
        at.uncounted = true;
        for (let up = at.up; up !== null && !up.under; up = up.up) up.under = true;
      }
    for (const [cell, check, at] of loads) {
      let counted = !at.under;
      for (let place: Place | null = at; counted && place !== null; place = place.up) {
        answers.messageWork(1);
        counted = !place.uncounted;
      }
      if (counted) found.push([cell, check]);
    }
    for (const [cell, check] of found) {
      checks.set(cell, check);
      tops.set(cell, top);
    }
  }
  /** Whether the check of a debt's store, read at the debt's own place in the literal, admits no more than it owes. */
  const heldByStore = (debt: Debt): boolean => {
    // (an `addAll`'s check reads each element, not the list its literal is)
    let type = addsList(debt.store) ? null : storeCheck(debt.store);
    if (type === null) return false;
    const steps: string[] = [];
    for (let at = debt.value; at !== debt.top;) {
      answers.messageWork(1);
      const up = above(at);
      if (!isMember(up) || up.step === null) return false;
      steps.push(up.step);
      at = up.parent;
    }
    for (let step = steps.pop(); step !== undefined && type !== null; step = steps.pop())
      type = below(type, step);
    return type !== null && provesAtLeastAsStrict(type, debt.type);
  };
  // (a written literal `let`'s checks, all or none: one is left to the base where the value's check proves no weaker,
  // or the store's does at the value's place; where a weaker one stands at its value or no check can, the place keeps
  // the base's answer)
  const places =
    written === undefined ? [] : new WrittenLiteralLets(answers, index, written.lets).all();
  for (const debts of places) {
    const found: [Expression, TypeCheckPlan, Expression][] = [];
    let left = false;
    for (const debt of debts) {
      answers.messageWork(1);
      if (heldByStore(debt)) continue;
      const base = taken.get(debt.value);
      if (base !== undefined && provesAtLeastAsStrict(base.type, debt.type)) continue;
      const shown =
        base !== undefined || checks.has(debt.value) || !CARRIED.has(debt.value.kind)
          ? "unmodelled"
          : proved(debt.value, debt.type);
      if (shown === "unmodelled") {
        left = true;
        break;
      }
      if (shown === "proved") continue;
      const place = debt.value === debt.top ? "the place it is stored in" : "this literal cell";
      found.push([debt.value, { type: debt.type, place }, debt.top]);
    }
    if (left) continue;
    for (const [value, check, top] of found) {
      checks.set(value, check);
      tops.set(value, top);
    }
  }
  for (const [cell, { check }] of reserved) {
    if (check === null) continue;
    let top = cell;
    for (let up = above(top); isMember(up); up = above(top)) top = up.parent;
    checks.set(cell, check);
    tops.set(cell, top);
  }
  return { checks, warnings: warningsOf(answers, index, parents, checks, tops, reserved) };
}

/**
 * The names of the properties that a store writes, or an add adds to, at or below: `p` in `a.p[0] = 1.5`. Such a store
 * may make a whole number a number (V30 §15), which the start value alone does not show. A property counts wherever
 * its holder may be a speaker: the analysis gives a speaker's custom property no place that tells whose it is.
 */
function storedProperties(answers: Answers, index: SliceIndex): ReadonlySet<string> {
  const stored = new Set<string>();
  const follow = (target: Expression): void => {
    let at = unwrap(target);
    while (at.kind === "propertyAccessExpression" || at.kind === "indexExpression") {
      answers.messageWork(1);
      if (at.kind === "propertyAccessExpression" && mayBeSpeaker(answers, index, at.object))
        stored.add(at.property.name);
      at = unwrap(at.object);
    }
  };
  for (const { target } of index.assignments) follow(target);
  for (const call of index.calls) {
    answers.messageWork(1);
    const callee = unwrap(call.callee);
    if (
      callee.kind === "propertyAccessExpression" &&
      listMethod(callee.property.name)?.changes === "adds"
    )
      follow(callee.object);
  }
  return stored;
}

/**
 * One warning for each value a check stands at, none where a checked cell lies inside this one, with the value it reads
 * where it reads a variable whole (its place) or a host name (its name).
 */
function warningsOf(
  answers: Answers,
  index: SliceIndex,
  parents: ReadonlyMap<Expression, Parent>,
  checks: ReadonlyMap<Expression, TypeCheckPlan>,
  tops: ReadonlyMap<Expression, Expression>,
  reserved: ReadonlyMap<Expression, ReservedCell>,
): LiteralCellRule["warnings"] {
  const holders = new Map<Expression, Expression[]>();
  const holding = new Set<Expression>();
  for (const cell of checks.keys()) {
    const same: Expression[] = [];
    for (let up = parents.get(cell); up !== undefined; up = parents.get(up.parent)) {
      answers.messageWork(1);
      same.push(up.parent);
      holding.add(up.parent);
    }
    holders.set(cell, same);
  }
  const warnings: LiteralCellRule["warnings"][number][] = [];
  for (const [cell, same] of holders) {
    if (holding.has(cell)) continue;
    const value = wholeRead(answers, index, cell);
    const file = index.fileOf(cell);
    const type = checks.get(cell)!.type;
    // (a reserved cell's warning names its value, kind and source; any other keeps the general sentence, ruling 140490)
    const own = reserved.get(cell);
    let up = parents.get(cell);
    while (up?.parent.kind === "parenthesizedExpression") up = parents.get(up.parent);
    const holder = up?.parent.kind;
    warnings.push({
      warning: {
        class: "warning",
        kind: "static",
        code: "TSV041",
        site: { file, start: cell.span.start.offset, end: cell.span.end.offset },
        rule: {
          rule: "literal-cell",
          name: own !== undefined && cell.kind === "identifier" ? cell.name : null,
          literal:
            holder === "setLiteral"
              ? "set"
              : holder === "dictLiteral"
                ? "dict"
                : holder === "objectLiteral"
                  ? "object"
                  : "list",
          kind: NAMED_KINDS.find((kind) => kind === type.kind) ?? null,
          host: own?.host ?? null,
        },
      },
      cell,
      same,
      top: tops.get(cell)!,
      value,
    });
  }
  return warnings;
}

/** The value `expression` reads where it reads a variable whole (by its place) or a host name (by its name), else `null`. */
export function wholeRead(
  answers: Answers,
  index: SliceIndex,
  expression: Expression,
): string | null {
  if (expression.kind !== "identifier") return null;
  const place = answers.at(nodeOf(answers, index, expression))?.place ?? null;
  return place === null
    ? `name ${expression.name}`
    : place.path.length === 0
      ? `place ${place.id}`
      : null;
}
