import type { Expression } from "../../../ast.js";
import { staticText, unwrap } from "../../../expression-children.js";
import { listHasPosition } from "../../../runtime/values/collection-operations.js";
import type { PlaceId, TypeTerm } from "../../graph.js";
import type { Admission } from "../admission.js";
import type { WorkLedger } from "../budget.js";
import { writtenOf } from "../contract.js";
import { restSteps, stepsArray, type PathRef } from "../contract/key-ids.js";
import { readerDefault, typedCallWritten } from "../contract/value-kinds.js";
import type { Definition, Key } from "../definitions.js";
import { withoutEmpty } from "../exact-path.js";
import { literalCount } from "../flow-graph/literals.js";
import { readNow, type Reads } from "../inherited/reads.js";
import { getProof } from "../values.js";
import { wholeOf } from "./eligibility.js";
import { typedByDefault } from "./ingress-landings.js";
import { concrete, deciding } from "./kinds.js";
import { chooses, live } from "./links.js";
import type { Candidate, Expansion, Part } from "./model.js";
import { permittedAt, unrestricted } from "./permitted.js";
import { sourceOfRead } from "./structure.js";
import { expandRead, partOfRead } from "./walk.js";

// A result's answer at a value, node and path (design reports 61286 and 61542, record r4-476): the written type it
// supplies there, and whether its concrete contributions there come through a governed `otherwise` right; a place
// published from the fallback of such a right alone is open (`governedAt`).

/**
 * The written type a result supplies at a path: open there, only `null`, nothing (no part of it is given, a literal or
 * `null` with no value there), or anything else (`unproved`), which keeps the fallback's type and its check.
 */
type Answer = "open" | "null" | "none" | "unproved";

/**
 * A result at its task's path: the written type it supplies there, and whether a concrete contribution there comes
 * through the right of an `otherwise` whose left supplies a type open there (`governed`) or from another source, a
 * cycle included (`independent`). Alternatives OR the two contribution flags and merge their types (`any`, `merge`).
 */
interface Result {
  readonly type: Answer;
  readonly governed: boolean;
  readonly independent: boolean;
}

const NONE: Result = { type: "none", governed: false, independent: false };

/** A cycle's answer: unproved, an independent contribution. */
const CUT: Result = { type: "unproved", governed: false, independent: true };

/** The tasks a task's result is made from (`combine`, given their results in order). */
interface Plan {
  readonly children: readonly Expansion[];
  readonly combine: (results: readonly Result[]) => Result;
}

/** Each admission's results, by task id (`Expansion.id`: a value, node and path); `null` while asked. */
const RESULTS = new WeakMap<Admission, Map<number, Result | null>>();

/**
 * Whether a published path's stores are governed (report 61542 clause 4): a concrete contribution of one comes through
 * a governed right, none from another source, and no value that may be selected there is unproved (only a proved
 * absence is neutral). A store with no value to follow is unproved.
 */
export function governedAt(
  admission: Admission,
  direct: readonly Candidate[],
  prefixes: readonly { readonly key: Key; readonly rest: PathRef }[],
): boolean {
  return readNow(governedRead(admission, direct, prefixes));
}

function* governedRead(
  admission: Admission,
  direct: readonly Candidate[],
  prefixes: readonly { readonly key: Key; readonly rest: PathRef }[],
): Reads<boolean> {
  const stores: (readonly [Definition, readonly string[]])[] = direct.map(({ d, at }) => [
    d,
    stepsArray(at),
  ]);
  for (const { key, rest } of prefixes) {
    // (an add's value lands below its key's element: no store whose path this answer composes)
    if (wholeOf(admission, key, true).length > 0) return false;
    for (const d of wholeOf(admission, key, false)) stores.push([d, stepsArray(restSteps(rest))]);
  }
  admission.pass.program.work.charge("checks", stores.length);
  let governed = false;
  for (const [d, path] of stores) {
    if (d.value === undefined) return false;
    // (each store's remaining path, made from its prefix's span, charged as read)
    admission.pass.program.work.charge("checks", path.length);
    const result = yield* resultOf(admission, yield* expandRead(admission, d.value, d.node, path));
    if (result.independent || result.type === "unproved") return false;
    governed ||= result.governed;
  }
  return governed;
}

/**
 * A task's result, by an explicit stack of the tasks it is made from, each once per pass; a task met while it is asked
 * (a cycle) answers `CUT` there.
 */
function* resultOf(admission: Admission, start: Expansion): Reads<Result> {
  const { work } = admission.pass.program;
  let results = RESULTS.get(admission);
  if (results === undefined) RESULTS.set(admission, (results = new Map()));
  const known = results.get(start.id);
  if (known !== undefined) return known ?? CUT;
  results.set(start.id, null);
  const stack: { readonly task: Expansion; plan: Plan | null; next: number }[] = [
    { task: start, plan: null, next: 0 },
  ];
  while (stack.length > 0) {
    const frame = stack.at(-1)!;
    frame.plan ??= yield* planOf(admission, frame.task);
    const { children, combine } = frame.plan;
    let asked: Expansion | null = null;
    for (; frame.next < children.length; frame.next += 1) {
      work.charge("checks");
      const child = children[frame.next]!;
      if (!results.has(child.id)) {
        asked = child;
        break;
      }
    }
    if (asked !== null) {
      results.set(asked.id, null);
      stack.push({ task: asked, plan: null, next: 0 });
      continue;
    }
    stack.pop();
    results.set(frame.task.id, combine(children.map((child) => results.get(child.id) ?? CUT)));
  }
  return results.get(start.id)!;
}

function* planOf(admission: Admission, task: Expansion): Reads<Plan> {
  admission.pass.program.work.charge("checks");
  return task.inherits !== null || task.stop !== null || task.parts.length === 0
    ? yield* ownPlan(admission, task)
    : yield* carrierPlan(admission, task);
}

/**
 * A value read as itself: its written type, else only `null` supplies no type and a literal or a `null` with no value at
 * the path nothing; anything else, an inherited type among it, is unproved (an empty answer may be provisional). Its
 * definite kinds contribute independently, unless its written type is open there, and so do a copy's concrete ones: a
 * named read's stores are not followed and its inherited type not taken (#5170).
 */
function* ownPlan(admission: Admission, task: Expansion): Reads<Plan> {
  const { values } = admission.pass;
  // (a literal with no cell at the path's first step proves the value absent there, whatever kinds its read gives)
  if (task.literal && task.stop === null && task.strip.length > 0)
    return { children: [], combine: () => NONE };
  const items = withoutEmpty(
    yield* admission.runRead(() => values.valueItems(task.value, task.node, task.strip)),
  );
  let type: Answer;
  if (task.inherits !== null) type = "unproved";
  else if (task.stop?.list === "written")
    type = openTerm(permittedAt(task.stop.term!, task.stop.strip));
  else if (items.length > 0)
    type = items.every((item) => item.tag === "null") ? "null" : "unproved";
  else if (task.literal) type = "none";
  else if (task.strip.length === 0) type = "unproved";
  else {
    const whole = withoutEmpty(
      yield* admission.runRead(() => values.valueItems(task.value, task.node, [])),
    );
    type = whole.length > 0 && whole.every((item) => item.tag === "null") ? "none" : "unproved";
  }
  const copy =
    task.stop?.list !== "written" && (yield* sourceOfRead(admission, task.value)) !== null;
  const own: Result = {
    type,
    governed: false,
    // (a written type open at the path governs the value's own kinds there: they decide nothing, rules 1.1, 7.1)
    independent: type === "open" ? false : copy ? items.some(concrete) : deciding(items).length > 0,
  };
  return { children: [], combine: () => own };
}

/**
 * An operation's or a literal's result, by what supplies it at the path: a literal's cells (a fixed selector's one);
 * an `otherwise`'s open left, else each arm it may give; a `get`'s entry and reached default; a typed read's
 * expectation as its reader takes it; a list `+`'s, a projection's, an iteration's, a copy's or a removal's operands.
 * Any other operation, a choice's included, is unproved.
 */
function* carrierPlan(admission: Admission, task: Expansion): Reads<Plan> {
  const { program, contract } = admission.pass;
  const operands = task.parts.filter((part) => !part.after);
  const given = function* (parts: readonly Part[]): Reads<Expansion[]> {
    const out: Expansion[] = [];
    for (const part of parts)
      if (yield* gives(admission, task, part)) out.push(yield* partOfRead(admission, part));
    return out;
  };
  if (program.projOf.has(task.value)) {
    const owner = operands.length === 1 ? operands[0]! : undefined;
    const read = expressionOf(admission, task.value);
    const at =
      read?.kind === "indexExpression"
        ? selectedCell(program.work, read.object, read.index)
        : undefined;
    return coverage(
      owner !== undefined && at !== undefined && (yield* gives(admission, task, owner))
        ? yield* selectedCells(admission, owner, at)
        : yield* given(operands),
    );
  }
  if (task.literal || task.parts.every((part) => !part.after))
    return coverage(yield* given(operands));
  const kind = operands[0]?.role?.slice(0, operands[0].role.indexOf("/")) ?? null;
  const c = program.opOf.get(task.value);
  if (kind === "otherwise" && c?.kind === "fallback") {
    // (the left's type before `null` is pruned at the join: an arm it never gives supplies no type, a left only `null`
    // there, a right after a left never `null`, but its kinds, which the key's contract holds, still count; where the
    // left is open, all the right brings there is governed)
    const left = operands.find((part) => part.value === c.left);
    const right = operands.find((part) => part.value === c.right);
    const leftGives = left !== undefined && (yield* gives(admission, task, left));
    const rightGives = right !== undefined && (yield* gives(admission, task, right));
    const children: Expansion[] = [];
    if (left !== undefined) children.push(yield* partOfRead(admission, left));
    if (right !== undefined) children.push(yield* partOfRead(admission, right));
    return {
      children,
      combine: (results) => {
        const l = left === undefined ? NONE : results[0]!;
        const r = right === undefined ? NONE : results.at(-1)!;
        return l.type === "open"
          ? {
              type: "open",
              governed: l.governed || r.governed || r.independent,
              independent: l.independent,
            }
          : {
              ...any([l, r]),
              type: merge(leftGives ? l.type : "none", rightGives ? r.type : "none"),
            };
      },
    };
  }
  if (kind === "get" && c?.kind === "get") {
    const { reached, only } = getProof(program, c, task.node);
    const receiver = expressionOf(admission, c.receiver);
    const key = c.key === null ? null : expressionOf(admission, c.key);
    const at =
      receiver === null || key === null ? undefined : selectedCell(program.work, receiver, key);
    const children: Expansion[] = [];
    for (const part of operands) {
      if (part.value === c.fallback ? !reached : part.value !== c.receiver || only) continue;
      if (!(yield* gives(admission, task, part))) continue;
      if (part.value === c.receiver && at !== undefined)
        children.push(...(yield* selectedCells(admission, part, at)));
      else children.push(yield* partOfRead(admission, part));
    }
    return coverage(children);
  }
  if ((kind === "load default" || kind === "parse default") && c !== undefined) {
    // (the successful read by the type its reader expects, `expectedOf`: its own written one or a key's declaration;
    // where its reader takes the path from the default (`readerDefault`), the default's there, or the stored value's
    // where the default proves none; else a written name's type where that default types the read; a computed default
    // with no written expectation, unproved (#5170, ruling 63474). Its own result contributes apart from its default's)
    const fallback = operands.find((part) => part.role === `${kind}/default`);
    const own = task.parts.find((part) => part.after);
    const written = typedCallWritten(contract, c);
    const name = fallback === undefined ? undefined : program.occurrenceOf.get(fallback.value);
    let type: Answer | "named" | "taken";
    if (written === null)
      type =
        name !== undefined &&
        writtenOf(program.place(name).kind) !== null &&
        typedByDefault(admission, task.value)
          ? "named"
          : "unproved";
    else {
      program.work.charge("checks", task.strip.length);
      type =
        readerDefault(c, written, task.strip) === undefined
          ? openTerm(permittedAt(written, task.strip))
          : "taken";
    }
    const children: Expansion[] = [];
    if (fallback !== undefined) children.push(yield* partOfRead(admission, fallback));
    if (own !== undefined) children.push(yield* partOfRead(admission, own));
    return {
      children,
      combine: (results) => {
        const found = any(results);
        if (type !== "named" && type !== "taken") return { ...found, type };
        const taken = fallback === undefined ? "none" : results[0]!.type;
        return {
          ...found,
          type: taken === "open" || (type === "taken" && taken === "none") ? "open" : "unproved",
        };
      },
    };
  }
  // (a list `+` by each operand that may supply the element, not by the joined domain: #5170, ruling 63247)
  if (kind === "concatenation" || kind === "iteration" || kind === "copy" || kind === "removal")
    return coverage(yield* given(operands));
  const children: Expansion[] = [];
  for (const part of task.parts) children.push(yield* partOfRead(admission, part));
  return { children, combine: (results) => ({ ...any(results), type: "unproved" }) };
}

/** Parts that may each supply the result (`any`). */
function coverage(children: readonly Expansion[]): Plan {
  return { children, combine: any };
}

function any(results: readonly Result[]): Result {
  let type: Answer = "none";
  let governed = false;
  let independent = false;
  for (const result of results) {
    type = merge(type, result.type);
    governed ||= result.governed;
    independent ||= result.independent;
  }
  return { type, governed, independent };
}

/**
 * The tasks of a literal operand read at a fixed selector: the cell that starts at `at` (none where it has none, a
 * position it lacks); a value that is no literal, or a selected cell not found among its cells, read whole.
 */
function* selectedCells(admission: Admission, part: Part, at: number | null): Reads<Expansion[]> {
  const inner = yield* partOfRead(admission, part);
  if (!inner.literal || inner.stop !== null) return [inner];
  if (at === null) return [];
  admission.pass.program.work.charge("checks", inner.parts.length);
  const cells = inner.parts.filter((cell) => cell.position === at);
  if (cells.length === 0) return [inner];
  const out: Expansion[] = [];
  for (const cell of cells)
    if (yield* gives(admission, inner, cell)) out.push(yield* partOfRead(admission, cell));
  return out;
}

/**
 * The start of the cell a fixed selector reads from a list or dict literal (`[a, b][0]`, `dict{"k": a}.get("k")`),
 * `null` where the literal has no such cell (a list's position by the runtime's rule, `listHasPosition`); `undefined`
 * where it is no such selection.
 */
function selectedCell(
  work: WorkLedger,
  object: Expression,
  selector: Expression,
): number | null | undefined {
  const receiver = unwrap(object);
  if (receiver.kind === "listLiteral") {
    const index = literalCount(selector);
    if (index === null) return undefined;
    return listHasPosition(receiver.elements.length, index)
      ? receiver.elements[index]!.span.start.offset
      : null;
  }
  if (receiver.kind === "dictLiteral") {
    const key = chargedText(work, selector);
    if (key === undefined) return undefined;
    let found: number | null = null;
    for (const entry of receiver.entries) {
      const text = chargedText(work, entry.key);
      if (text === undefined) return undefined;
      if (text === key) found = entry.value.span.start.offset;
    }
    return found;
  }
  return undefined;
}

/** The expression a place is the value of, unwrapped, where the program has it. */
function expressionOf(admission: Admission, place: PlaceId): Expression | null {
  const { program } = admission.pass;
  program.work.charge("checks");
  const site = program.ownPlaces[place]?.site ?? null;
  const expression = site === null ? null : (program.exprAt(site)?.expression ?? null);
  return expression === null ? null : unwrap(expression);
}

/** `staticText`, its parts charged as read. */
function chargedText(work: WorkLedger, expression: Expression): string | undefined {
  const text = unwrap(expression);
  if (text.kind === "stringLiteral") work.charge("checks", text.parts.length);
  return staticText(text);
}

/** Whether a part of a task may supply its value: it runs, and its operation may give it (`chooses`). */
function* gives(admission: Admission, task: Expansion, part: Part): Reads<boolean> {
  return (
    live(admission, part.value) &&
    (part.role === null ||
      (yield* chooses(
        admission,
        { value: task.value, node: task.node, operand: part.value },
        false,
      )))
  );
}

function merge(a: Answer, b: Answer): Answer {
  if (a === "unproved" || b === "unproved") return "unproved";
  if (a === "open" || b === "open") return "open";
  return a === "null" || b === "null" ? "null" : "none";
}

function openTerm(term: TypeTerm | null): Answer {
  return term !== null && unrestricted(term) ? "open" : "unproved";
}
