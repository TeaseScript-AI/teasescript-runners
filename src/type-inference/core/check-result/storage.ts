import type { Expression, LoadExpression, SaveStatement } from "../../../ast.js";
import { compileChild, runCompileTask, type CompileTask } from "../../../compile-continuation.js";
import { staticText, unwrap } from "../../../expression-children.js";
import type { TypePlan } from "../../../plan/model.js";
import {
  isAssignable,
  members,
  type StaticType,
  UNKNOWN_TYPE,
  union,
} from "../../../static-types.js";
import { PropertyTable } from "../../../static-types/property-tables.js";
import { hasIdentity, type ValueKind } from "../../../values/value-kinds.js";
import { typeKey } from "../../../storage-types.js";
import { typePlan } from "../../../type-plans.js";
import type { SourceSite, TypeTerm } from "../../graph.js";
import type { Answers, KeyLoad } from "../answers.js";
import { joinSteps } from "../budget.js";
import type { FlowNode } from "../flow-graph.js";
import {
  closedType,
  COLLECTIONS,
  levelWalk,
  pastValueDepth,
  SliceDepth,
  VALUE_DEPTH,
} from "../contract-descriptors.js";
import { type ItemTag, REASON } from "../items.js";
import { staticCode } from "../messages.js";
import { runCheckedWarning } from "../messages/run-checked.js";
import { propertyStep, siteKey } from "../program.js";
import { internalStep } from "../projection-steps.js";
import type { StaticDiagnostic, StaticErrorRule, StorageEarlier } from "../result.js";
import { staticTypeOfPlan } from "../storage/plan-types.js";
import { provesAtLeastAsStrict } from "./kept-checks.js";
import { OPEN_BY_STOP, OutsideContract, type SliceIndex, nodeOf } from "./slice-index.js";
import { type Contracts, stoppedItem, writtenTermType } from "./store-contracts.js";

// The errors of ADR 0021 rules 6.2 to 6.4 over the loads and saves of each storage key written as a string literal: two
// loads that declare different types, `default: null` without a declared type, loads without a declared type that do
// not agree, and a saved value that does not fit its key's type. Facts no run changes, so they owe the runtime nothing
// (`StaticDiagnostic`).

/** The refusal of a load whose type the analysis left unknown for another reason than rule 1.7's (`unknowableOnly`). */
const UNSETTLED = "a storage key whose load's type the analysis did not settle";

/** The refusal of two readers of a key that neither accepts every value of the other by a proof nor by a disproof. */
const UNPROVED = "storage key readers whose agreement the analysis cannot prove";

/**
 * The refusal of a saved value holding an unknown the store's check does not take: external data, a missing property, a
 * value the analysis does not model and, in a listed form, a joined answer are taken.
 */
const UNSETTLED_SAVE = "a saved value whose type the analysis did not settle";

/**
 * The outermost forms of a saved value whose part left unknown only by a function's joined answer (`deferred`, beside
 * external data, an open part or a missing property) the store instruction's own check takes, as external data's (V30
 * §25, #4266, #4286). They do not limit which operators' answers reach that check: a saved name or element read
 * carries any of them.
 */
export const CHECKED_SAVED_FORMS: ReadonlySet<string> = new Set([
  "identifier",
  "indexExpression",
  "callExpression",
  "methodCall",
  "propertyAccessExpression",
  "listLiteral",
  "setLiteral",
  "objectLiteral",
  "dictLiteral",
  "binaryExpression +",
  "binaryExpression -",
  "binaryExpression *",
  "binaryExpression /",
  "binaryExpression %",
  "binaryExpression otherwise",
  "binaryExpression <",
  "binaryExpression <=",
  "binaryExpression >",
  "binaryExpression >=",
  "unaryExpression -",
]);

function savedForm(value: Expression): string {
  const at = unwrap(value);
  if (at.kind === "callExpression")
    return at.callee.kind === "propertyAccessExpression" ? "methodCall" : "callExpression";
  if (at.kind === "binaryExpression" || at.kind === "unaryExpression")
    return `${at.kind} ${at.operator}`;
  return at.kind;
}

/**
 * A distinct type the loads of a key read (a load's type: its default's written type where `writtenDefaultPlan` gives
 * one, else its published reader), with the first load that reads it.
 */
interface KeyReader {
  readonly plan: TypePlan;
  readonly type: StaticType;
  readonly first: KeyLoad;
  /** An accepted reader this one conflicts with, which its loads' errors name; `null` for an accepted reader. */
  conflict: KeyReader | null;
}

/** A storage key's type, which a saved value the compiler cannot know is checked against at run time (rule 6.5). */
export interface StorageKeyPlan {
  readonly key: string;
  readonly type: TypePlan;
}

/** A key's type and the load whose type it is, which the error of a save that does not fit it names (rule 6.4). */
interface KeyTarget {
  readonly plan: TypePlan;
  readonly load: KeyLoad;
  /** The types the key's loads read without a declared type: a suggested type accepts each. */
  readonly readers: readonly StaticType[];
  /** The plan as a type, made at the key's first fit check. */
  type: StaticType | null;
}

/**
 * The storage rules' errors, in no order, and each key's type without `null` (`types`, in key order): a declared key's
 * declared type (rule 6.2), else the narrowest of its loads' types (rule 6.5, `KeyReader`). `readerOf` is a load's
 * published reader (`Contracts.expected`), `null` where it checks nothing. An untyped load unknown for a reason other
 * than rule 1.7's (`unknowableOnly`) leaves the slice beside another load of its key or a save that may write the key.
 */
export function storageKeyDiagnostics(
  answers: Answers,
  index: SliceIndex,
  paths: readonly string[],
  readerOf: (load: LoadExpression) => TypePlan | null,
  /** `storageKeysOutside`'s: a save the slice does not follow is left out, and a load is refused only beside another. */
  outside = false,
  /** Where a save the slice does not follow goes otherwise: thrown, or listed (`coreGates`). */
  refuse: (refused: OutsideContract) => void = (refused) => {
    throw refused;
  },
): { readonly diagnostics: StaticDiagnostic[]; readonly types: StorageKeyPlan[] } {
  const keys = answers.storageKeys();
  const types: StorageKeyPlan[] = [];
  const saves: SaveStatement[] = [];
  const savedKeys = new Set<string>();
  let computedSave = false;
  for (const statement of index.statements)
    if (statement.kind === "saveStatement") {
      saves.push(statement);
      const key = staticText(statement.key);
      if (key === undefined) computedSave = true;
      else savedKeys.add(key);
    }
  if (keys.size === 0 && saves.length === 0) return { diagnostics: [], types };
  const loadAt = new Map<string, LoadExpression>();
  for (const load of index.loads) loadAt.set(siteKey(index.site(load)), load);
  const loadOf = (load: KeyLoad): LoadExpression => {
    const expression = loadAt.get(siteKey(load.site));
    if (expression === undefined)
      throw new Error("A load constraint's site is a load of the source.");
    return expression;
  };
  const found: StaticDiagnostic[] = [];
  const report = (at: Expression, rule: StaticErrorRule): void => {
    const site = index.site(at);
    found.push({ class: "compile-error", kind: "static", code: staticCode(rule), site, at, rule });
  };
  const earlier = (
    key: string,
    at: SourceSite,
    first: KeyLoad,
    type: TypePlan,
  ): StorageEarlier => ({
    key,
    earlier: type,
    at: first.site,
    path: first.site.file === at.file ? null : (paths[first.site.file] ?? null),
  });
  const targets = new Map<string, KeyTarget>();
  // (each written type's plan once, however many loads' defaults read a variable of it)
  const writtenPlans = new Map<TypeTerm, TypePlan | null>();
  for (const [key, { loads, declaration }] of keys) {
    if (declaration !== null) {
      const before = found.length;
      // rule 6.2: "A key is declared once: two loads that declare different types are an error that names both"
      const declared = new Map<string, { readonly plan: TypePlan; readonly first: KeyLoad }>();
      for (const load of loads) {
        if (load.constraint.receiver === null) continue;
        const type = writtenTermType(load.constraint.receiver);
        const text = typeKey(type);
        const plan = writtenPlan(type);
        // (the first declaration of another type: the first of all, or the second where the first is this one's)
        for (const [other, { plan: otherPlan, first }] of declared) {
          if (other === text) continue;
          report(loadOf(load), {
            rule: "storage-declared",
            declared: plan,
            ...earlier(key, load.site, first, otherPlan),
          });
          break;
        }
        if (!declared.has(text)) declared.set(text, { plan, first: load });
      }
      if (found.length > before) continue;
      // (each load reads the declared type with what its default gives below a written `object`; readers no proof orders
      // leave the slice, as the declared type governs and no rule names their disagreement)
      const accepted: KeyReader[] = [];
      const byText = new Map<string, KeyReader>();
      for (const load of loads) {
        const expression = loadOf(load);
        if (expression.defaultValue === null) continue;
        const plan = readerOf(expression);
        const stored = plan === null ? null : withoutNull(plan);
        if (
          stored !== null &&
          reading(answers, accepted, byText, load, expression, stored).conflict !== null
        )
          throw new OutsideContract(expression, UNPROVED);
      }
      // (rule 6.2, "reads the stored value as the declared type of the variable": that type without `null`, as the stored
      // value is never `null`, V30 §25; a default's object fields are the load's per-field repair, not the key's type)
      const written = writtenPlan(writtenTermType(declaration.constraint.receiver!));
      const plan = withoutNull(written) ?? written;
      types.push({ key, type: plan });
      targets.set(key, { plan, load: declaration, readers: [], type: null });
      continue;
    }
    // (the accepted readers, from the narrowest to the widest: each accepts every value of those before it)
    const accepted: KeyReader[] = [];
    const byText = new Map<string, KeyReader>();
    const conflicts: [KeyLoad, KeyReader, KeyReader][] = [];
    for (const load of loads) {
      const expression = loadOf(load);
      // (a load without a default is rule 6.1's error, and reads no type)
      if (expression.defaultValue === null) continue;
      const plan =
        writtenDefaultPlan(answers, index, expression.defaultValue, writtenPlans) ??
        readerOf(expression);
      if (
        (plan === null && onlyNull(answers, index, expression.defaultValue)) ||
        (plan !== null && withoutNull(plan) === null)
      ) {
        // rule 6.2: "without a declared type for the key, `default: null` is an error that names the fix"
        report(expression, { rule: "storage-null-default", key });
        continue;
      }
      if (plan === null) {
        // rule 6.2: "A default of a type the compiler cannot know, without a declared type, gives a value of unknown
        // type (rule 1.7)": no type to agree on; another reason of an unknown leaves a pair unshown
        if (
          (loads.length > 1 || (!outside && (savedKeys.has(key) || computedSave))) &&
          !unknowableOnly(answers, index, expression)
        )
          throw new OutsideContract(expression, UNSETTLED);
        continue;
      }
      const reader = reading(answers, accepted, byText, load, expression, withoutNull(plan)!);
      if (reader.conflict !== null) conflicts.push([load, reader, reader.conflict]);
    }
    const readers = [...byText.values()].map((reader) => reader.type);
    for (const [load, reader, conflict] of conflicts)
      report(loadOf(load), {
        rule: "storage-agreement",
        loaded: reader.plan,
        suggest: acceptsEach(union([conflict.type, reader.type]), readers),
        ...earlier(key, load.site, conflict.first, conflict.plan),
      });
    // (the narrowest accepted reader: a value that fits it fits every load of the key)
    if (accepted.length > 0) {
      types.push({ key, type: accepted[0]!.plan });
      targets.set(key, { plan: accepted[0]!.plan, load: accepted[0]!.first, readers, type: null });
    }
  }
  types.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const checkSave = (save: SaveStatement): void => {
    const site = index.site(save.value);
    // V30 §25: a value with a session identity at any level cannot be saved (`TSV043`), and is not checked further
    const kind = plainLiteral(save.value)
      ? null
      : (writtenKind(answers, index, save, save.value) ??
        sessionKind(answers, index, save, save.value));
    if (kind !== null) {
      report(save.value, { rule: "storage-session-save", kind });
      return;
    }
    const key = staticText(save.key);
    // rule 6.4: "A key that no load reads is not checked"; a computed key is checked when the script runs (rule 6.5)
    const target = key === undefined ? undefined : targets.get(key);
    const typeOf = (): StaticType => (target!.type ??= staticTypeOfPlan(target!.plan));
    const joined = {
      checked: CHECKED_SAVED_FORMS.has(savedForm(save.value)),
      found: false,
      unmodelled: false,
      unresolved: false,
    };
    const saved = savedType(answers, index, save, target === undefined ? null : typeOf, joined);
    // (V30 §13: a value checked only when the script runs has the warning: a save of a value the analysis does not
    // model, also under a computed key, #6048, or of a slot's misfit beside a joined answer or an open part under a key
    // a load reads, #6093, checked against every load of its key; at the statement, so that no warning of the value's
    // own at its span stands in for it, and only where the save has no compile error)
    const warn = (): void => {
      if (
        (joined.unmodelled || joined.unresolved) &&
        !outside &&
        (target !== undefined || (key === undefined && targets.size > 0))
      )
        refuse(
          new OutsideContract(
            save,
            UNSETTLED_SAVE,
            () =>
              `${joined.unresolved ? "a known kind beside a joined answer or an open part" : "a value the analysis does not model"}, at a ${savedForm(save.value)}`,
            runCheckedWarning({ check: "type", value: save.value }),
          ),
        );
    };
    if (target === undefined || saved.kind === "never") {
      warn();
      return;
    }
    const type = typeOf();
    // (below an element, a known misfit beside a joined answer at its own place may be another call's, ADR 0021 rule
    // 1.5, or beside an open part not the value's, rule 1.7: no error is proved, and no slot above it may check it when
    // the save runs: the refusal stays, #6108; a misfit with neither at its own place is the value's, so it keeps its
    // error, an open part in a sibling field included)
    if (joined.found)
      throw new OutsideContract(
        save,
        UNSETTLED_SAVE,
        () => `a known kind beside a joined answer or an open part, at a ${savedForm(save.value)}`,
      );
    // rule 6.4: "A saved value of known type fits the type of every load of its key, or the save is an error that names
    // the load it does not fit"; its external parts are checked when the script runs (rule 6.5)
    if (isAssignable(type, saved)) {
      warn();
      return;
    }
    const misfits = union(members(saved).filter((member) => !isAssignable(type, member)));
    report(save.value, {
      rule: "storage-save",
      saved: typePlan(misfits),
      declared: target.load.constraint.receiver !== null,
      suggest: acceptsEach(union([type, misfits]), target.readers),
      ...earlier(key!, site, target.load, target.plan),
    });
  };
  for (const save of saves)
    try {
      checkSave(save);
    } catch (error) {
      if (!(error instanceof OutsideContract)) throw error;
      if (!outside) refuse(error);
    }
  return { diagnostics: found, types };
}

/**
 * A saved value's known type: its kinds but a top-level `null`, elements and known properties. A missing property is
 * skipped; outside data, an unmodelled value and, if `joined.checked`, a joined answer are `unknown` (rule 6.5), as is
 * a slot holding a joined answer or an open part (a misfit beside it sets `joined.unresolved`, below an element
 * `joined.found`); any other unknown leaves the slice. Without `target` it refuses the same and builds no type.
 */
function savedType(
  answers: Answers,
  index: SliceIndex,
  save: SaveStatement,
  target: (() => StaticType) | null,
  joined: { readonly checked: boolean; found: boolean; unmodelled: boolean; unresolved: boolean },
): StaticType {
  return runCompileTask(
    savedTask(answers, nodeOf(answers, index, save.value), save, [], target, joined),
  );
}

function* savedTask(
  answers: Answers,
  node: FlowNode,
  save: SaveStatement,
  path: readonly string[],
  target: (() => StaticType) | null,
  joined: { readonly checked: boolean; found: boolean; unmodelled: boolean; unresolved: boolean },
): CompileTask<StaticType> {
  answers.messageWork(1);
  const { items, properties } = answers.valueAt(node, path);
  if (items.some(stoppedItem)) throw new OutsideContract(save, OPEN_BY_STOP);
  const types: StaticType[] = [];
  // (kinds an operation has only through an external operand, `extOnly`)
  const contingent: StaticType[] = [];
  let element: StaticType | null = null;
  let object: StaticType | null = null;
  let external = false;
  // (a part this call's analysis cannot resolve: a joined answer or an open part)
  let open = false;
  for (const { tag, reasons, extOnly, openPart } of items) {
    if (tag === "empty" || (tag === "null" && path.length === 0)) continue;
    if (tag === "unknown") {
      if (reasons === REASON.missing) continue;
      // (the unknowns the store's check takes: external data, a value the analysis does not model and, in a listed
      // form, a joined answer, each also beside a missing property: the save checks the value against every load of its
      // key when it runs, V30 §25 and rule 6.5, #6048)
      const taken =
        REASON.missing | REASON.external | REASON.opaque | (joined.checked ? REASON.deferred : 0);
      if ((reasons & ~taken) !== 0 || (reasons & ~REASON.missing) === 0)
        throw new OutsideContract(
          save,
          UNSETTLED_SAVE,
          () => `an unknown of reasons ${reasons}, at a ${savedForm(save.value)}`,
        );
      if ((reasons & (REASON.deferred | (openPart === true ? REASON.opaque : 0))) !== 0)
        open = true;
      if ((reasons & REASON.opaque) !== 0 && openPart !== true) joined.unmodelled = true;
      external = true;
      continue;
    }
    if ((COLLECTIONS.has(tag) || tag === "object") && pastValueDepth(path.length))
      throw new OutsideContract(save, VALUE_DEPTH);
    const into = target !== null && extOnly === true ? contingent : types;
    if (tag === "list" || tag === "set" || tag === "dict") {
      const below = target === null ? null : lazily(() => elementOf(target(), tag));
      element ??= yield* compileChild(
        savedTask(answers, node, save, joinSteps(path, ["element"]), below, joined),
      );
      if (target !== null) into.push({ kind: tag, element });
    } else if (tag === "object") {
      if (object === null) {
        const table = target === null ? null : new PropertyTable();
        for (const name of properties) {
          const below = target === null ? null : lazily(() => propertyOf(target(), name));
          const at = joinSteps(path, [propertyStep(name)]);
          const type = yield* compileChild(savedTask(answers, node, save, at, below, joined));
          table?.set(name, type);
        }
        object = table === null ? UNKNOWN_TYPE : { kind: "object", properties: table };
      }
      if (target !== null) into.push(object);
    } else if (target !== null) into.push(closedType(tag) ?? UNKNOWN_TYPE);
  }
  if (target === null) return UNKNOWN_TYPE;
  // rule 1.7: a value "none of whose possible types fits" is rejected at compile time; where one fits, the kinds only an
  // external operand gives are checked when the script runs (rule 6.5), and the known ones stay rule 6.4's
  const type = target();
  const fits = (kind: StaticType): boolean => isAssignable(type, kind);
  if (contingent.length > 0 && (contingent.some(fits) || types.some(fits))) external = true;
  else types.push(...contingent);
  // (a slot, the value itself or a property reached through properties alone, holds one value: beside a joined answer
  // or an open part its known kinds are alternatives that may be another call's (rule 1.5) or not the value's (rule
  // 1.7), so no error is proved at it or below it, and their misfit is checked when the save runs, with the warning,
  // #6093; below an element, kinds of several members stand together, so their misfit there keeps the refusal)
  if (open) {
    const misfit = types.length > 0 && !isAssignable(type, union(types));
    if (path.every((step) => !internalStep(step))) {
      if (misfit) joined.unresolved = true;
      return UNKNOWN_TYPE;
    }
    if (misfit) joined.found = true;
  }
  if (types.length > 0) return union(types);
  return external ? UNKNOWN_TYPE : { kind: "never" };
}

/** A type made once, when first asked for. */
function lazily(make: () => StaticType): () => StaticType {
  let made: StaticType | undefined;
  return () => (made ??= make());
}

/** The element type a saved collection of kind `tag` must fit, of every such collection the target admits. */
function elementOf(target: StaticType, tag: "list" | "set" | "dict"): StaticType {
  if (target.kind === "unknown") return UNKNOWN_TYPE;
  const elements = members(target).flatMap((member) =>
    member.kind === tag ? [member.element] : [],
  );
  return elements.length === 0 ? { kind: "never" } : union(elements);
}

/** The type a saved object's property `name` must fit: any, where an object the target admits does not name it. */
function propertyOf(target: StaticType, name: string): StaticType {
  if (target.kind === "unknown") return UNKNOWN_TYPE;
  const types: StaticType[] = [];
  for (const member of members(target)) {
    if (member.kind !== "object") continue;
    const type = member.properties?.get(name);
    if (type === undefined) return UNKNOWN_TYPE;
    types.push(type);
  }
  return types.length === 0 ? { kind: "never" } : union(types);
}

/** Whether a suggested type accepts every type the key's loads read (rule 6.2: a declaration governs every load). */
function acceptsEach(suggested: StaticType, readers: readonly StaticType[]): boolean {
  return readers.every((reader) => isAssignable(suggested, reader));
}

/**
 * V30 §25's `TSV043` at a load's default, which `load` gives in place of a saved value. The rule as it stands: a default
 * holds a kind with an identity where its value does at any level (`sessionKind`), or where a read of a place with a
 * written type among its literal parts holds a collection whose written element levels do (`writtenKind`); a read's own
 * level is its narrowed value's, and an untyped variable is read by its value only. A plain literal is not asked.
 */
export function sessionDefaults(
  answers: Answers,
  index: SliceIndex,
  /** `checkedResult`'s: a default the slice does not follow has no error of its own, where it is refused otherwise. */
  outside = false,
): StaticDiagnostic[] {
  const found: StaticDiagnostic[] = [];
  for (const load of index.loads) {
    if (load.defaultValue === null || plainLiteral(load.defaultValue)) continue;
    let kind: ValueKind | null;
    try {
      kind =
        writtenKind(answers, index, load, load.defaultValue) ??
        sessionKind(answers, index, load, load.defaultValue);
    } catch (error) {
      if (!outside || !(error instanceof OutsideContract)) throw error;
      continue;
    }
    if (kind === null) continue;
    const rule: StaticErrorRule = { rule: "storage-session-default", kind };
    const at = load.defaultValue;
    const site = index.site(at);
    found.push({ class: "compile-error", kind: "static", code: staticCode(rule), site, at, rule });
  }
  return found;
}

/** Whether a default is a literal number, text without interpolation, truth value or `null`. */
function plainLiteral(value: Expression): boolean {
  const literal = unwrap(value);
  return (
    literal.kind === "numberLiteral" ||
    literal.kind === "booleanLiteral" ||
    literal.kind === "nullLiteral" ||
    (literal.kind === "stringLiteral" && literal.parts.every((part) => part.kind === "stringText"))
  );
}

/**
 * The first kind with an identity the written type of a read in a load's default or a saved value holds, else `null`:
 * over the value and its literal parts, each other part that reads a place with a written type and holds a collection,
 * by its written kinds at each element level (`levelWalk`). The read's own level is its narrowed value's (V30 §13),
 * which `sessionKind` reads: a `messageHandle?` holding `null` holds no handle; a `messageHandle[]` `[]` does.
 */
function writtenKind(
  answers: Answers,
  index: SliceIndex,
  owner: LoadExpression | SaveStatement,
  value: Expression,
): ValueKind | null {
  const parts: Expression[] = [value];
  for (let part = parts.pop(); part !== undefined; part = parts.pop()) {
    const literal = unwrap(part);
    if (literal.kind === "listLiteral" || literal.kind === "setLiteral") {
      for (const element of literal.elements) parts.push(element);
      continue;
    }
    if (literal.kind === "objectLiteral") {
      for (const property of literal.properties) parts.push(property.value);
      continue;
    }
    if (literal.kind === "dictLiteral") {
      for (const entry of literal.entries) parts.push(entry.value);
      continue;
    }
    if (plainLiteral(literal)) continue;
    const read = answers.at(nodeOf(answers, index, literal));
    const place = read?.place ?? null;
    if (
      place === null ||
      !read!.items.some((item) => COLLECTIONS.has(item.tag)) ||
      answers.place(place.id, place.path).admitted.by !== "written"
    )
      continue;
    let levels: (readonly ItemTag[])[];
    try {
      levels = levelWalk((at) => {
        const { admitted, contract } = answers.place(place.id, at);
        return admitted.by === "undecided"
          ? contract.kinds.map((item) => item.tag)
          : admitted.kinds;
      }, place.path);
    } catch (error) {
      if (!(error instanceof SliceDepth)) throw error;
      throw new OutsideContract(owner, VALUE_DEPTH);
    }
    for (const tags of levels)
      for (const tag of tags)
        if (tag !== "unknown" && tag !== "empty" && hasIdentity(tag)) return tag;
  }
  return null;
}

/** A level below a load's default: the step to it from the level above (`up`), and how many steps it is down. */
interface DefaultLevel {
  readonly up: DefaultLevel | null;
  readonly step: string;
  readonly depth: number;
}

/**
 * The first kind with an identity a load's default or a saved value holds (`owner`'s), else `null`: the kinds of its
 * answer at each level, a collection's elements and an object's known properties below it (`valueAt`), by a loop over a
 * stack. A level holds one step and the level above, so the stack keeps no path; each is spelt out only to be looked
 * up. A level a stop left unread leaves the slice, as the load's reader does (`Contracts.#answerTask`).
 */
function sessionKind(
  answers: Answers,
  index: SliceIndex,
  owner: LoadExpression | SaveStatement,
  value: Expression,
): ValueKind | null {
  const node = nodeOf(answers, index, value);
  const pending: DefaultLevel[] = [{ up: null, step: "", depth: 0 }];
  for (let level = pending.pop(); level !== undefined; level = pending.pop()) {
    const path = new Array<string>(level.depth);
    for (let at: DefaultLevel | null = level; at !== null && at.depth > 0; at = at.up)
      path[at.depth - 1] = at.step;
    const { items, properties } = answers.valueAt(node, path);
    if (items.some(stoppedItem)) throw new OutsideContract(owner, OPEN_BY_STOP);
    for (const { tag } of items)
      if (tag !== "unknown" && tag !== "empty" && hasIdentity(tag)) return tag;
    const collection = items.some((item) => COLLECTIONS.has(item.tag));
    if (!collection && properties.size === 0) continue;
    // (one step longer per level, cut as the load's reader's path is, `Contracts.#answerTask`)
    if (pastValueDepth(level.depth)) throw new OutsideContract(owner, VALUE_DEPTH);
    const depth = level.depth + 1;
    if (collection) pending.push({ up: level, step: "element", depth });
    for (const name of properties) pending.push({ up: level, step: propertyStep(name), depth });
  }
  return null;
}

/**
 * Test-only (`checkedResult`, also for a program outside the slice): the storage rules' errors, where a load whose
 * reader the slice does not follow reads no type, a key's agreement it cannot show leaves no error at all, and a save it
 * does not follow none of its own.
 */
export function storageKeysOutside(
  answers: Answers,
  index: SliceIndex,
  paths: readonly string[],
  contracts: () => Contracts,
): StaticDiagnostic[] {
  const reader = (load: LoadExpression): TypePlan | null => {
    try {
      return contracts().expected(load);
    } catch (error) {
      if (error instanceof OutsideContract) return null;
      throw error;
    }
  };
  try {
    return storageKeyDiagnostics(answers, index, paths, reader, true).diagnostics;
  } catch (error) {
    if (error instanceof OutsideContract) return [];
    throw error;
  }
}

/**
 * The reader of a load's stored type among its key's (`byText`, by type), placed among the accepted (`placed`) where it
 * is the first of its type.
 */
function reading(
  answers: Answers,
  accepted: KeyReader[],
  byText: Map<string, KeyReader>,
  load: KeyLoad,
  expression: LoadExpression,
  plan: TypePlan,
): KeyReader {
  const type = staticTypeOfPlan(plan);
  const text = typeKey(type);
  let reader = byText.get(text);
  if (reader === undefined) {
    reader = { plan, type, first: load, conflict: null };
    reader.conflict = placed(answers, accepted, reader, expression);
    byText.set(text, reader);
  }
  return reader;
}

/**
 * Where a new type of a key's loads stands among its accepted readers (rule 6.3: "of two load types, one accepts every
 * value of the other, … or the later load in source order (rule 1.6) is an error that names the earlier one"): `null`
 * once it is placed among them, each of which it then accepts or is accepted by; else the accepted reader it conflicts
 * with. A conflicting reader is not accepted: rule 1.1, "The compiler ignores the rejected value, so later uses are
 * checked against the decided type and one mistake gives one error". `accepted` is a chain (each accepts every value of
 * those before it), so a binary search places a type with one comparison per halving, each charged before it is made
 * (an index step of the answers' work after the analysis, `messageWork`). The reader an error names is the one its
 * search met first in neither order: deterministic for a source, as readers join in source order, though not always the
 * earliest load it conflicts with. Met in neither order and not shown to conflict, the program leaves the slice.
 */
function placed(
  answers: Answers,
  accepted: KeyReader[],
  reader: KeyReader,
  at: LoadExpression,
): KeyReader | null {
  const { plan, type } = reader;
  let low = 0;
  let high = accepted.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    const other = accepted[middle]!;
    answers.messageWork(1);
    if (provesAtLeastAsStrict(plan, other.plan)) high = middle;
    else if (provesAtLeastAsStrict(other.plan, plan)) low = middle + 1;
    // (on the readers `Contracts.expected` builds, one alternative of each kind at every level, `isAssignable` errs only
    // toward accepting: where neither direction holds, neither accepts every value of the other)
    else if (!isAssignable(type, other.type) && !isAssignable(other.type, type)) return other;
    else throw new OutsideContract(at, UNPROVED);
  }
  // (each reader below `low` is accepted by the one at `low - 1`, which this one accepts; each from `low` on accepts the
  // one at `low`, which accepts this one)
  accepted.splice(low, 0, reader);
  return null;
}

/** A written type's plan: a written type always has one (an unwritten part is a collection's open element). */
function writtenPlan(type: StaticType): TypePlan {
  const plan = typePlan(type);
  if (plan === null) throw new Error("A written type has a plan.");
  return plan;
}

/**
 * A load's type without `null` at the top level, a nested union's included, as the stored value is never `null` (V30
 * §25); `null` where it is only `null`.
 */
function withoutNull(plan: TypePlan): TypePlan | null {
  if (plan.kind !== "union") return plan.kind === "null" ? null : plan;
  const members: TypePlan[] = [];
  const pending: TypePlan[] = [plan];
  for (let at = pending.pop(); at !== undefined; at = pending.pop())
    if (at.kind === "union")
      for (let i = at.members.length - 1; i >= 0; i -= 1) pending.push(at.members[i]!);
    else if (at.kind !== "null") members.push(at);
  if (members.length === 0) return null;
  return members.length === 1 ? members[0]! : { kind: "union", members };
}

/**
 * The written type of a load's default that reads a whole variable or parameter with one, also as an identity call's
 * argument, which the view reads as that argument (rule 6.2: "A default that is a variable with a written type, written
 * bare, in parentheses, or as the one argument of a function that only returns its parameter, gives that written type,
 * whatever value the variable holds at that line"); `null` for any other default.
 */
function writtenDefaultPlan(
  answers: Answers,
  index: SliceIndex,
  value: Expression,
  plans: Map<TypeTerm, TypePlan | null>,
): TypePlan | null {
  if (unwrap(value).kind !== "identifier") return null;
  const read = answers.at(nodeOf(answers, index, value))?.place ?? null;
  if (read === null) return null;
  const kind = answers.program().place(read.id).kind;
  const written = kind.kind === "binding" || kind.kind === "parameter" ? kind.written : null;
  if (written === null) return null;
  let plan = plans.get(written);
  if (plan === undefined) {
    plan = writtenPlan(writtenTermType(written));
    plans.set(written, plan);
  }
  return plan;
}

/**
 * Whether a default holds only `null`: its answer's kinds, unless it reads a variable with a written type, which it gives
 * (rule 6.2: "A default that is a variable with a written type, … gives that written type").
 */
function onlyNull(answers: Answers, index: SliceIndex, value: Expression): boolean {
  const answer = answers.at(nodeOf(answers, index, value));
  const items = answer?.items ?? [];
  if (!items.some((item) => item.tag === "null")) return false;
  if (!items.every((item) => item.tag === "null" || item.tag === "empty")) return false;
  const read = answer?.place ?? null;
  if (read === null) return true;
  const admitted = answers.place(read.id, read.path).admitted;
  return admitted.by !== "written" || admitted.kinds.every((kind) => kind === "null");
}

/**
 * Whether a load's answer holds an unknown, and every unknown it holds is of a type the compiler cannot know (rule 1.7):
 * external data, or a member or an operation the core does not model, such as a handle's or a speaker's property (#6851).
 */
function unknowableOnly(answers: Answers, index: SliceIndex, load: LoadExpression): boolean {
  const unknowns = (answers.at(nodeOf(answers, index, load))?.items ?? []).filter(
    (item) => item.tag === "unknown",
  );
  const unknowable = REASON.external | REASON.opaque;
  return (
    unknowns.length > 0 &&
    unknowns.every((item) => {
      const reasons = item.reasons & ~REASON.missing;
      return reasons !== 0 && (reasons & ~unknowable) === 0;
    })
  );
}
