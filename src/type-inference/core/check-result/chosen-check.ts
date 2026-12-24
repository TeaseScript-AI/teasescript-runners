import type { AssignmentStatement, Expression, FunctionDeclaration } from "../../../ast.js";
import { createDiagnostic, DiagnosticSeverity } from "../../../diagnostics.js";
import type { ChosenCheck, TypeAnalysisOutcome, TypeCheckResult } from "../../backend.js";
import type { PlaceId, SourceSite } from "../../graph.js";
import { admitsNumber, SCALAR } from "../admission/kinds.js";
import type { Answers } from "../answers.js";
import { copied, each, passing, some, sorted } from "../charged-iteration.js";
import type { FlowNode } from "../flow-graph.js";
import { type IdentityView, isIdentity } from "../identity-view.js";
import { type IngressNode, type Item, leafNodes, REASON } from "../items.js";
import { chosenCheckWarning } from "../messages/warnings.js";
import { kindBits } from "../narrowing/kind-bits.js";
import { testForms } from "../narrowing/narrowings.js";
import { siteKey } from "../program.js";
import { SOURCE_TYPE_RULES } from "../region/source-type.js";
import { testedRead, untypedParameter } from "../slice-answers.js";
import { sameSite } from "./function-places.js";
import { takes } from "./runtime-plan.js";
import {
  flowNodeAt,
  type FunctionPlaceReason,
  type SliceIndex,
  transferAt,
} from "./slice-index.js";

// A store `old = fresh` into a parameter without a written type, of a value from outside, whose check `old`'s value
// before the store chooses (V30 §11, #2768; accepted record r4-540): at the route's final refusal of the store, the
// families the parameter's calls and default bring, read from the core's answers, each accounted for by a closed list
// of sources, conditions and uses; anything the list does not hold keeps the refusal.

const STEPS = "regionSteps";

type Family = ChosenCheck["kinds"][number];

/**
 * The refusals at the store's value this lifts: the check into the parameter, over all its calls. This proof's own
 * closed list, apart from the route's (every `FunctionPlaceReason`) on purpose: a reason added there does not extend
 * this proof.
 */
const LIFTED: ReadonlySet<FunctionPlaceReason> = new Set([
  "untypedFunctionPlace",
  "transferDerived",
]);

const lifts = (refused: StoreRefusal): boolean =>
  refused.functionPlace !== null && LIFTED.has(refused.functionPlace);

/** The operators of a source whose result's type its operands' types decide alone (`SOURCE_TYPE_RULES`). */
const OPERATORS: ReadonlySet<string> = new Set([
  ...SOURCE_TYPE_RULES.arithmetic.operators,
  ...SOURCE_TYPE_RULES.comparison.operators,
]);

/** A value a parameter takes: a call's argument, or its default. */
interface Supplier {
  readonly value: Expression;
  readonly how: "argument" | "parameter default";
}

/** The route's refusal the attempt starts from (`CandidateOutsideSlice`). */
interface StoreRefusal {
  readonly site: SourceSite;
  readonly functionPlace: FunctionPlaceReason | null;
  readonly limit: boolean;
}

/** The store `old = fresh` at the refusal's site, into a parameter without a written type (`seed`). */
interface ParameterStore {
  readonly write: AssignmentStatement;
  readonly seed: PlaceId;
}

/**
 * The store at the refusal's site into a parameter without a written type, the only store the check is about, or
 * `null`. It charges nothing, so a route refused anywhere else does the work it did without the check (#7332).
 */
export function parameterStore(
  a: Answers,
  ix: SliceIndex,
  refusal: StoreRefusal,
): ParameterStore | null {
  const write = ix.storeAt(refusal.site);
  if (
    write?.kind !== "assignmentStatement" ||
    write.operator !== "=" ||
    write.target.kind !== "identifier"
  )
    return null;
  const writeNode = flowNodeAt(a, ix, write);
  const target = writeNode === undefined ? null : a.storedPlace(writeNode);
  return target === null || target.path.length > 0 || !untypedParameter(a, target.id)
    ? null
    : { write, seed: target.id };
}

/**
 * The outcome with the check of `store` (`parameterStore`) chosen where it runs, or `null` where anything of it is
 * unproved, and the route keeps `refusal`. `publish` gives the route's outcome with the refusals at one site passed
 * over; a refusal it throws is the route's to keep.
 */
export function chosenCheck(
  a: Answers,
  ix: SliceIndex,
  view: IdentityView,
  refusal: StoreRefusal,
  { write, seed }: ParameterStore,
  publish: (passes: (refused: StoreRefusal) => boolean) => TypeAnalysisOutcome,
): TypeAnalysisOutcome | null {
  const { work } = a;
  work.charge(STEPS);
  if (
    refusal.limit ||
    !lifts(refusal) ||
    view.request.files.length !== 1 ||
    // (r4-452 reads one identity call as its argument; a second may widen its parameter where its result is unused,
    // #3856)
    view.calls > 1 ||
    a.budget.exhausted !== null
  )
    return null;
  const program = a.program();
  // (parentheses as written; those the view reads an identity call as are a call)
  const grouped = (expression: Expression): Expression | null => {
    let bare = expression;
    for (;;) {
      work.charge(STEPS);
      if (bare.kind !== "parenthesizedExpression") return bare;
      if (view.sourceOf(bare).kind !== "parenthesizedExpression") return null;
      bare = bare.expression;
    }
  };
  // (an expression the slice's walk did not meet, as a store's target, has no node)
  const nodeOf = (expression: Expression): FlowNode | null =>
    ix.knows(expression) ? (flowNodeAt(a, ix, expression) ?? null) : null;
  const bindingRead = (expression: Expression): PlaceId | null => {
    const node = nodeOf(expression);
    return node === null ? null : a.bindingAt(node);
  };
  const incoming = grouped(write.value);
  if (incoming?.kind !== "identifier") return null;
  // (a site of the stored value, as written or inside its parentheses)
  const stored = (site: SourceSite): boolean =>
    sameSite(site, ix.site(incoming)) || sameSite(site, ix.site(write.value));
  const owner = ix.functionRegistering(write);
  if (!stored(refusal.site) || owner === undefined) return null;
  const seedPlace = program.place(seed).kind;
  if (seedPlace.kind !== "parameter" || program.functionRegion(seedPlace.fn)?.declaration !== owner)
    return null;

  // (every call of each function the script declares, as the program binds it, and every store into a variable, dead
  // ones included: the relation's)
  const arrivals = a.arrivals();
  for (const signature of each(work, STEPS, program.functions)) {
    const calls = arrivals.callsOf(signature.id);
    if (calls.length === 0) continue;
    // (a call of an identity function the view leaves a call, beside one it reads as its argument, #3856)
    const declaration = program.functionRegion(signature.id)?.declaration;
    if (view.calls > 0 && declaration !== undefined && isIdentity(declaration)) return null;
    if (some(work, STEPS, calls, (call) => call.bound === null)) return null;
  }
  /** The stores into a variable, each `=`, `+=`, `-=` and change of a part. */
  const storesOf = (id: PlaceId): number => arrivals.writersOf(id).length;

  // (each binding a test anywhere tests: a read of one is proved by its own test, or is of one never tested, or holds
  // the value of a store after the test, `through`)
  const mentioned = new Set<PlaceId>();
  const mention = (tested: Expression): void => {
    const root = grouped(tested);
    const id = root?.kind === "identifier" ? bindingRead(root) : null;
    if (id !== null) mentioned.add(id);
  };
  for (const expression of each(work, STEPS, ix.expressions)) {
    const forms = testForms(expression, work);
    if (forms !== null) mention(forms.tested);
  }
  for (const statement of each(work, STEPS, ix.statements))
    if (statement.kind === "switchStatement") mention(statement.subject);

  // (a parameter's values, each call's argument and its default, each landing where the core's definitions put it;
  // each call's line for the message, an omitted argument's too: a unit a call)
  const lines = new Set<number>();
  const suppliersOf = (id: PlaceId): readonly Supplier[] | null => {
    work.charge(STEPS);
    const place = program.place(id).kind;
    if (place.kind !== "parameter") return null;
    const declaration = program.functionRegion(place.fn)?.declaration;
    const formal =
      declaration === undefined ? undefined : ix.parameterNamed(declaration, place.name);
    if (declaration === undefined || formal === undefined) return null;
    const found: Supplier[] = [];
    for (const call of each(work, STEPS, arrivals.callsOf(place.fn))) {
      const called = ix.findExpressionAt(call.site.call.site);
      if (called === undefined) return null;
      lines.add(called.span.start.line + 1);
      const bound = call.bound!.get(id);
      if (bound === undefined) continue;
      // (a call that never runs: no definition holds its argument, so no answer accounts for it, #4491)
      if (!call.live || bound.written === undefined) return null;
      // (as written, its parentheses included: where the call's transfer stands)
      found.push({ value: bound.written, how: "argument" });
    }
    if (formal.defaultValue !== null)
      found.push({ value: formal.defaultValue, how: "parameter default" });
    let stores = 0;
    for (const definition of each(work, STEPS, a.wholeDefinitions(id))) {
      if (definition.kind !== "whole" || definition.weak || definition.path.length > 0) return null;
      if (definition.how === "argument" || definition.how === "parameter default") continue;
      if (id === seed && definition.how === "assignment" && stored(definition.site)) stores += 1;
      else return null;
    }
    if (stores !== (id === seed ? 1 : 0)) return null;
    for (const supplier of each(work, STEPS, found)) {
      const landed = transferAt(a, ix, supplier.value, supplier.how);
      if (landed === null || landed.id !== id || landed.path.length > 0) return null;
    }
    return found;
  };

  // (the reads each watched place may have; any other read of one keeps the refusal)
  const permitted = new Set<Expression>([incoming]);
  const watched = new Set<PlaceId>([seed]);

  // (a parameter one of whose stores alone reaches the stored value's read, with no test after it proving the read,
  // holds that store's value: a test the store ends is no test of the read, as `testedRead` reads one)
  const through = (read: Expression): Expression | null => {
    work.charge(STEPS);
    const id = bindingRead(read);
    const node = nodeOf(read);
    if (id === null || node === null || id === seed || !untypedParameter(a, id)) return read;
    if (arrivals.writersOf(id).length === 0) return read;
    const definition = a.exactDefinition(node);
    const test = a.typeTestAt(id, node);
    if (
      definition === null ||
      definition.kind !== "whole" ||
      definition.weak ||
      definition.path.length > 0 ||
      (test !== null && program.position(definition.node) < program.position(test.node))
    )
      return null;
    const at = ix.findExpressionAt(definition.site);
    const store = at === undefined ? undefined : ix.storeOf(at);
    if (
      store?.kind !== "assignmentStatement" ||
      store.operator !== "=" ||
      ix.functionOf(store) !== owner
    )
      return null;
    const value = grouped(store.value);
    return value?.kind === "identifier" ? value : null;
  };

  // The value from outside: a host value read by name, or passed to the store through plain parameters only, the
  // stored one's last through the store that reaches its read (`through`).
  const fresh = through(incoming);
  if (fresh === null) return null;
  permitted.add(fresh);
  const incomingPlace = bindingRead(fresh);
  if (incomingPlace === null || incomingPlace === seed) return null;
  const carried = new Set<PlaceId>([incomingPlace]);
  const hosts = new Set<PlaceId>();
  // (each read of a host value the walk accepts, where its data enters, by its site's key)
  const hostReads = new Set<string>(a.isHost(incomingPlace) ? [siteKey(ix.site(fresh))] : []);
  for (const id of each(work, STEPS, carried)) {
    if (mentioned.has(id)) return null;
    if (a.isHost(id)) {
      hosts.add(id);
      continue;
    }
    if (!untypedParameter(a, id) || id === seed) return null;
    watched.add(id);
    const suppliers = suppliersOf(id);
    if (suppliers === null || suppliers.length === 0) return null;
    for (const supplier of each(work, STEPS, suppliers)) {
      const read = grouped(supplier.value);
      const from = read?.kind === "identifier" ? bindingRead(read) : null;
      if (read === null || from === null || supplier.how === "parameter default") return null;
      permitted.add(read);
      carried.add(from);
      if (a.isHost(from)) hostReads.add(siteKey(ix.site(read)));
    }
  }
  // (a host value the script stores into holds more than outside data)
  if (hosts.size === 0 || some(work, STEPS, hosts, (id) => a.wholeDefinitions(id).length > 0))
    return null;

  // The old value: each family its leaves give, through plain parameters that pass it on unchanged.
  const leaves = new Leaves(a, ix, mentioned, storesOf, grouped, nodeOf, work);
  const families: { readonly family: Family; readonly at: number }[] = [];
  let defaulted = false;
  const relays = new Set<PlaceId>([seed]);
  for (const id of each(work, STEPS, relays)) {
    if (mentioned.has(id) || carried.has(id)) return null;
    const suppliers = suppliersOf(id);
    if (suppliers === null || suppliers.length === 0) return null;
    for (const supplier of each(work, STEPS, suppliers)) {
      if (supplier.how === "parameter default") defaulted = true;
      const read = grouped(supplier.value);
      const from = read?.kind === "identifier" ? bindingRead(read) : null;
      if (read !== null && from !== null && untypedParameter(a, from)) {
        // (the parameter passed on by a call of its own function may hold the store's value there)
        if (from === seed) return null;
        permitted.add(read);
        watched.add(from);
        relays.add(from);
        continue;
      }
      const family = leaves.family(supplier.value);
      if (family === null) return null;
      families.push({ family, at: supplier.value.span.start.offset });
    }
  }
  if (families.length === 0 || lines.size === 0) return null;

  // The parameter's families and each relay's, against the leaves': a `number` needs a leaf that can have decimals,
  // which makes every whole number of the parameter one (V30 §11).
  const entered = (site: SourceSite): boolean => {
    work.charge(STEPS);
    return hostReads.has(siteKey(site));
  };
  const arms = contractFamilies(a, seed, stored, entered);
  if (arms === null) return null;
  const numeric = arms.has("number") ? "number" : arms.has("integer") ? "integer" : null;
  const widened = (family: Family): Family =>
    family === "integer" && numeric === "number" ? "number" : family;
  const ordered: Family[] = [];
  for (const { family } of each(
    work,
    STEPS,
    sorted(work, STEPS, families, (x, y) => x.at - y.at),
  ))
    if (!ordered.includes(widened(family))) ordered.push(widened(family));
  if (ordered.length !== arms.size || some(work, STEPS, ordered, (family) => !arms.has(family)))
    return null;
  if (numeric === "number" && !some(work, STEPS, families, (leaf) => leaf.family === "number"))
    return null;
  for (const relay of each(work, STEPS, relays)) {
    if (relay === seed) continue;
    const own = contractFamilies(
      a,
      relay,
      () => false,
      () => false,
    );
    if (own === null || some(work, STEPS, own, (family) => !arms.has(widened(family)))) return null;
  }

  // Every read of a watched place is a use accounted for, the parameter shown or plainly returned.
  const shown = new Set<Expression>();
  for (const value of each(work, STEPS, ix.shown)) {
    const bare = grouped(value);
    if (bare !== null) shown.add(bare);
  }
  const returned = returnedRead(owner, seed, grouped, bindingRead);
  if (returned === undefined) return null;
  if (returned !== null) permitted.add(returned);
  for (const read of each(work, STEPS, ix.reads)) {
    const id = bindingRead(read);
    if (id === null) return null;
    if (!watched.has(id) || permitted.has(read) || (id === seed && shown.has(read))) continue;
    return null;
  }
  // (nor does any store but the write stand into a watched parameter, dead or not, whole or a part, in a block too)
  const writeSite = ix.site(write);
  for (const id of each(work, STEPS, watched))
    if (some(work, STEPS, arrivals.writersOf(id), (site) => !sameSite(site, writeSite)))
      return null;

  // Publication: the route's outcome without the refusal at the store's value, and the check it owes there.
  const outcome = publish((refused) => sameSite(refused.site, refusal.site) && lifts(refused));
  const { checked } = outcome;
  const store = view.sourceOf(write);
  const value = view.sourceOf(incoming);
  const core = checked.coreChecks;
  if (
    value.kind !== "identifier" ||
    core === undefined ||
    core.cellChecks?.has(value) === true ||
    core.partChecks.has(store) ||
    core.chosenChecks?.has(store) === true ||
    some(work, STEPS, checked.diagnostics[0]!, (d) => d.severity === DiagnosticSeverity.Error)
  )
    return null;
  // (a check the store already has stays, where each family fits it)
  const whole = checked.runtimeChecks.get(store);
  if (whole !== undefined && some(work, STEPS, ordered, (kind) => !takes(whole.type, kind)))
    return null;
  if (returned !== null) {
    // (each call's result dropped or shown: a written type it is stored into keeps a check over all calls)
    const dropped = new Set<Expression>();
    for (const statement of each(work, STEPS, ix.statements))
      if (statement.kind === "expressionStatement") {
        const call = grouped(statement.expression);
        if (call !== null) dropped.add(call);
      }
    const unused = (call: Expression): boolean => !shown.has(call) && !dropped.has(call);
    const calledAt = (site: SourceSite): boolean => {
      const call = ix.findExpressionAt(site);
      return call === undefined || unused(call);
    };
    if (some(work, STEPS, arrivals.callsOf(seedPlace.fn), (call) => calledAt(call.site.call.site)))
      return null;
  }
  const place = `'${seedPlace.name}'`;
  // (the warning over all calls at the stored value, as written or inside its parentheses, gives way to this one)
  const written = view.sourceOf(write.value);
  const kept = passing(
    work,
    STEPS,
    checked.diagnostics[0]!,
    (d) =>
      d.code !== "TSV041" ||
      !(
        (d.span.start.offset === value.span.start.offset &&
          d.span.end.offset === value.span.end.offset) ||
        (d.span.start.offset === written.span.start.offset &&
          d.span.end.offset === written.span.end.offset)
      ),
  );
  // (each line once, in order: a unit a line)
  const named = sorted(work, STEPS, copied(work, STEPS, lines), (x, y) => x - y);
  work.charge(STEPS, named.length);
  const warning = createDiagnostic(
    DiagnosticSeverity.Warning,
    "TSV041",
    chosenCheckWarning(
      seedPlace.name,
      value.name,
      ordered,
      named.map((line) => ({ line, path: null })),
      defaulted,
    ),
    value.span,
  );
  // (one family: `fresh`'s one check; the map it joins copied with it)
  work.charge(STEPS, (ordered.length === 1 ? core.cellChecks : core.chosenChecks)?.size ?? 0);
  const chosen: Partial<NonNullable<TypeCheckResult["coreChecks"]>> =
    ordered.length === 1
      ? {
          cellChecks: new Map(core.cellChecks ?? []).set(value, {
            type: { kind: ordered[0]! },
            place,
          }),
        }
      : { chosenChecks: new Map(core.chosenChecks ?? []).set(store, { kinds: ordered, place }) };
  return {
    ...outcome,
    checked: {
      ...checked,
      diagnostics: [[...kept, warning], ...checked.diagnostics.slice(1)],
      coreChecks: { ...core, ...chosen },
    },
  };
}

/** One definite family of a value's kinds, a whole number among numbers a `number`; `null` for anything else. */
export function definite(items: readonly Item[]): Family | null {
  let family: Family | null = null;
  for (const item of items) {
    if (item.cert !== "def" || item.extOnly === true) return null;
    if (item.tag === "integer" || item.tag === "number") {
      if (family === "string" || family === "boolean") return null;
      family = item.tag === "number" || family === "number" ? "number" : "integer";
    } else if (item.tag === "string" || item.tag === "boolean") {
      if (family !== null && family !== item.tag) return null;
      family = item.tag;
    } else return null;
  }
  return family;
}

/**
 * The families a parameter's contract holds, a whole number beside a number counted as a number; beside them, the
 * unknown a parameter of several calls defers and the value from outside a store at a site `outside` holds brings, or
 * whose every ingress is a host read at a site `entered` holds (a joined unknown keeps its earliest writer, F28);
 * `null` for any other kind.
 */
function contractFamilies(
  a: Answers,
  id: PlaceId,
  outside: (site: SourceSite) => boolean,
  entered: (site: SourceSite) => boolean,
): Set<Family> | null {
  const { work } = a;
  const program = a.program();
  const brought = (item: Item): boolean => {
    if (item.writer !== null && outside(item.writer)) return true;
    if (item.ingress === undefined || item.loose === true) return false;
    const leaves: IngressNode[] = [];
    return (
      leafNodes(item.ingress, leaves, program.scope) &&
      leaves.length > 0 &&
      !some(work, STEPS, leaves, (leaf) => !("ingress" in leaf) || !entered(leaf.ingress))
    );
  };
  const families = new Set<Family>();
  for (const item of each(work, STEPS, a.place(id).contract.kinds)) {
    if (item.tag === "integer" || item.tag === "string" || item.tag === "boolean")
      families.add(item.tag);
    else if (item.tag === "number" && admitsNumber(item)) families.add("number");
    else if (
      item.tag !== "unknown" ||
      item.reasons === 0 ||
      (item.reasons & ~(REASON.deferred | REASON.external)) !== 0 ||
      ((item.reasons & REASON.external) !== 0 && !brought(item))
    )
      return null;
  }
  if (families.has("number")) families.delete("integer");
  return families;
}

/**
 * The read of the parameter that its function's last statement, a `return` of it, gives back, with no written result
 * type; `null` where that statement gives no read of it back, `undefined` where it does under a written result type.
 * Any other `return` of it is a read the uses' walk refuses.
 */
function returnedRead(
  owner: FunctionDeclaration,
  seed: PlaceId,
  grouped: (expression: Expression) => Expression | null,
  bindingRead: (expression: Expression) => PlaceId | null,
): Expression | null | undefined {
  const last = owner.body.statements.at(-1);
  if (last?.kind !== "returnStatement" || last.value === null) return null;
  const read = grouped(last.value);
  if (read === null || read.kind !== "identifier" || bindingRead(read) !== seed) return null;
  return owner.returnTypeAnnotation === null ? read : undefined;
}

/** A part of a leaf still to walk, or the mark completing a variable once its sources, pushed after it, are done. */
type Pending = Expression | { readonly kind: "sourced"; readonly id: PlaceId };

/**
 * A leaf's family: a source of the closed list (r4-540), each part and each deciding source of a variable it reads
 * accounted for once, its type the core's answer at its occurrence.
 */
class Leaves {
  readonly #a: Answers;
  readonly #ix: SliceIndex;
  readonly #mentioned: ReadonlySet<PlaceId>;
  readonly #storesOf: (id: PlaceId) => number;
  readonly #grouped: (expression: Expression) => Expression | null;
  readonly #nodeOf: (expression: Expression) => FlowNode | null;
  readonly #work: Answers["work"];
  /** Each variable whose deciding sources are being accounted for, or are. */
  readonly #sourced = new Map<PlaceId, "walking" | "complete">();
  /** Each read's family by the core's answer at it (`definite`), asked once. */
  readonly #definite = new Map<FlowNode, Family | null>();

  public constructor(
    a: Answers,
    ix: SliceIndex,
    mentioned: ReadonlySet<PlaceId>,
    storesOf: (id: PlaceId) => number,
    grouped: (expression: Expression) => Expression | null,
    nodeOf: (expression: Expression) => FlowNode | null,
    work: Answers["work"],
  ) {
    this.#a = a;
    this.#ix = ix;
    this.#mentioned = mentioned;
    this.#storesOf = storesOf;
    this.#grouped = grouped;
    this.#nodeOf = nodeOf;
    this.#work = work;
  }

  public family(value: Expression): Family | null {
    this.#work.charge(STEPS);
    const node = this.#nodeOf(value);
    return node !== null && this.#eligible(value) ? this.#definiteAt(node) : null;
  }

  #definiteAt(node: FlowNode): Family | null {
    const known = this.#definite.get(node);
    if (known !== undefined) return known;
    const family = definite(this.#a.valueContract(node, []));
    this.#definite.set(node, family);
    return family;
  }

  /** Whether each part of `root` is of the closed list, and each variable it reads, through its deciding sources. */
  #eligible(root: Expression): boolean {
    const work = this.#work;
    const pending: Pending[] = [root];
    while (pending.length > 0) {
      work.charge(STEPS);
      const expression = pending.pop()!;
      switch (expression.kind) {
        case "sourced":
          this.#sourced.set(expression.id, "complete");
          break;
        case "numberLiteral":
        case "booleanLiteral":
          break;
        case "stringLiteral":
          for (const part of each(work, STEPS, expression.parts))
            if (part.kind === "stringInterpolation") pending.push(part.expression);
          break;
        case "parenthesizedExpression":
          // (parentheses, or the one identity call the view reads as its argument)
          pending.push(expression.expression);
          break;
        case "unaryExpression":
          if (expression.operator !== "-") return false;
          pending.push(expression.operand);
          break;
        case "binaryExpression":
          if (!OPERATORS.has(expression.operator)) return false;
          pending.push(expression.left, expression.right);
          break;
        case "identifier":
          if (!this.#variable(expression, pending)) return false;
          break;
        default:
          return false;
      }
    }
    return true;
  }

  /**
   * A read of a variable as a source: a `let` of a written scalar type or of whole stores alone, or a global of a
   * written scalar type, read untested where nothing tests it, or under its own test of one type that no store
   * follows; its deciding sources pushed onto `pending` once.
   */
  #variable(read: Expression, pending: Pending[]): boolean {
    const a = this.#a;
    const work = this.#work;
    const node = this.#nodeOf(read);
    const id = node === null ? null : a.bindingAt(node);
    if (node === null || id === null) return false;
    const place = a.program().place(id).kind;
    if (place.kind !== "binding" || (place.declared !== "let" && place.declared !== "global"))
      return false;
    const written = place.written;
    const scalar =
      written?.kind === "atom" && some(work, STEPS, SCALAR, (tag) => tag === written.name);
    if (place.written !== null && !scalar) return false;
    if (place.declared === "global" && !scalar) return false;
    if (!this.#tested(id, node) || this.#definiteAt(node) === null) return false;
    if (scalar) return true;
    // (a variable read again while its own sources are walked is a cycle, which keeps the refusal)
    const state = this.#sourced.get(id);
    if (state !== undefined) return state === "complete";
    this.#sourced.set(id, "walking");
    pending.push({ kind: "sourced", id });
    // (an untyped `let`: its initializer and each whole `=` store as sources too, every store the source writes into it
    // one the core defines, a dead one included)
    let defined = 0;
    for (const definition of each(work, STEPS, a.wholeDefinitions(id))) {
      if (definition.kind !== "whole" || definition.weak || definition.path.length > 0)
        return false;
      const stored = this.#ix.findExpressionAt(definition.site);
      if (stored === undefined) return false;
      if (definition.how === "assignment") {
        const store = this.#ix.storeOf(stored);
        if (
          store?.kind !== "assignmentStatement" ||
          store.operator !== "=" ||
          this.#grouped(store.target)?.kind !== "identifier"
        )
          return false;
        defined += 1;
      } else if (definition.how !== "initializer") return false;
      pending.push(stored);
    }
    return defined === this.#storesOf(id);
  }

  /**
   * Whether a read is of a variable no test tests, or one its own nearest test proves (`testedRead`, V30 §13), adding
   * two restrictions: that test is of one integer, text or boolean type, and every item of the read is of it, with no
   * other kind's bit proved.
   */
  #tested(id: PlaceId, node: FlowNode): boolean {
    const a = this.#a;
    const test = a.typeTestAt(id, node);
    if (test === null) return !this.#mentioned.has(id);
    const kind = test.kinds.length === 1 ? test.kinds[0]! : null;
    if (kind !== "integer" && kind !== "string" && kind !== "boolean") return false;
    const items = a.at(node)?.items ?? [];
    return (
      testedRead(a, id, node, items, [kind]) &&
      a.provedAllowed(node) === kindBits(kind) &&
      !some(this.#work, STEPS, items, (item) => item.tag !== kind)
    );
  }
}
