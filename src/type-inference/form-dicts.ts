// The asks whose `fields:` is a dict of toggles filled in place (#3770, V30 §20), decided from the source alone.

import type { Block, Expression, InteractionExpression, Program, Statement } from "../ast.js";
import { handlerBlocks, unwrap } from "../expression-children.js";

/** A part of the parser's AST as the walk reads it: a node (its `kind`), a kindless part of one or a list. */
interface Part {
  readonly kind?: unknown;
}
type Syntax = Statement | Expression | Block | Program;
/** A node of `kind`, as `src/ast.ts` declares it. */
type Node<K extends Syntax["kind"]> = Extract<Syntax, { readonly kind: K }>;

const is = <K extends Syntax["kind"]>(part: Part | undefined, kind: K): part is Node<K> =>
  part?.kind === kind;
const kindOf = (part: Part): string | undefined =>
  typeof part.kind === "string" ? part.kind : undefined;

/** An AST node holding another (an array between them skipped), and the key it is held under. */
interface Holder {
  readonly node: Part;
  readonly key: string;
}

/** The holders' keys that declare a name, by the holder's kind. */
const DECLARES: Readonly<Record<string, readonly string[]>> = {
  letStatement: ["name"],
  globalStatement: ["name"],
  functionParameter: ["name"],
  functionDeclaration: ["name"],
  forStatement: ["variable", "valueVariable"],
  speakerDeclaration: ["name"],
};

/**
 * The `askForm`s whose `fields:` names a dict of toggles: declared once, by an untyped `let` of an empty `dict{}`
 * before the ask in a block around it; its other occurrences labels, this ask's `fields:`, `length` reads or toggles'
 * stores (one at least) before the ask; the `let`, stores and ask in one body (the top level, a function's body or a
 * handler block). One walk of the program and one pass over each name's occurrences.
 */
export function toggleDictAsks(program: Program): ReadonlySet<InteractionExpression> {
  // (each part's holder and key; a list's element is held by the list)
  const held = new Map<Part, Holder>();
  // (a node held twice, as a shared part, has no single holder: no occurrence through it is admitted)
  const shared = new Set<Part>();
  const named = new Map<string, Part[]>();
  // (each part's body: the program, a function's body or a handler block, whichever holds it nearest)
  const bodies = new Map<Part, Part>([[program, program]]);
  // (the handler blocks the nodes met so far name, `handlerBlocks`, at any depth below them: each starts a body)
  const handlerBodies = new Set<unknown>();
  const pending: Part[] = [program];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const body = bodies.get(next)!;
    const kind = kindOf(next);
    if (kind !== undefined)
      // EVIDENCE: invariant: `handlerBlocks` reads a node's `kind` and only the handler fields of the kinds it names.
      for (const block of handlerBlocks(next as Statement)) handlerBodies.add(block);
    if (is(next, "identifier")) {
      const list = named.get(next.name);
      if (list === undefined) named.set(next.name, [next]);
      else list.push(next);
    }
    for (const [key, value] of Object.entries(next))
      if (key !== "span" && value !== null && typeof value === "object") {
        if (held.has(value)) {
          shared.add(value);
          continue;
        }
        held.set(value, { node: next, key });
        const own = (kind === "functionDeclaration" && key === "body") || handlerBodies.has(value);
        bodies.set(value, own ? value : body);
        pending.push(value);
      }
  }
  /** The nearest holder that is an AST node (a list is skipped), with its key; none through a shared node. */
  const holder = (part: Part): Holder | undefined => {
    const first = held.get(part);
    if (first === undefined || shared.has(part) || shared.has(first.node)) return undefined;
    if (!Array.isArray(first.node)) return first;
    const list = held.get(first.node);
    return list === undefined || shared.has(list.node) ? undefined : list;
  };
  const taken = new Set<InteractionExpression>();
  for (const occurrences of named.values()) {
    let declaration: Part | undefined;
    let declarations = 0;
    const stores: Node<"assignmentStatement">[] = [];
    const readers = new Set<InteractionExpression>();
    let other = false;
    for (const occurrence of occurrences) {
      const at = holder(occurrence);
      if (at !== undefined && (DECLARES[kindOf(at.node) ?? ""] ?? []).includes(at.key)) {
        declarations += 1;
        declaration = at.node;
        continue;
      }
      const role = roleOf(occurrence, holder);
      if (role === null) other = true;
      else if (typeof role === "object") {
        if (role.kind === "assignmentStatement") stores.push(role);
        else readers.add(role);
      }
    }
    if (declarations !== 1 || other || stores.length === 0 || readers.size !== 1) continue;
    if (!is(declaration, "letStatement")) continue;
    const start = unwrap(declaration.initializer);
    if (
      declaration.typeAnnotation !== null ||
      start.kind !== "dictLiteral" ||
      start.entries.length > 0
    )
      continue;
    const ask = [...readers][0]!;
    const within = bodies.get(ask);
    // (every store in the ask's body, ending before the ask starts: the dict holds a toggle as the form opens wherever
    // one of them ran)
    const filled = stores.every(
      (store) => bodies.get(store) === within && store.span.end.offset <= ask.span.start.offset,
    );
    if (filled && bodies.get(declaration) === within && encloses(declaration, ask, held))
      taken.add(ask);
  }
  return taken;
}

/**
 * Whether `binding` ends before `ask` starts, inside the block (or program) whose statement list holds `binding`: by
 * spans, which nest as the tree does. The caller has the two in one body.
 */
function encloses(
  binding: Node<"letStatement">,
  ask: InteractionExpression,
  held: ReadonlyMap<Part, Holder>,
): boolean {
  const list = held.get(binding)?.node;
  const owner = list === undefined || !Array.isArray(list) ? undefined : held.get(list)?.node;
  if (!(is(owner, "block") || is(owner, "program"))) return false;
  return (
    binding.span.end.offset <= ask.span.start.offset &&
    owner.span.start.offset <= ask.span.start.offset &&
    ask.span.end.offset <= owner.span.end.offset
  );
}

/** The holders' keys whose identifier is a label, never a reference: an argument's, a property's or a member's name. */
const LABELS: Readonly<Record<string, string>> = {
  namedArgument: "name",
  objectProperty: "name",
  propertyAccessExpression: "property",
};

/**
 * What an occurrence of the dict's name is: a label (`LABELS`, a form argument's name), the `fields:` of an `askForm`
 * (that ask), a toggle's store (its statement) or a `length` read; `null` for anything else.
 */
function roleOf(
  occurrence: Part,
  holder: (part: Part) => Holder | undefined,
): "label" | "length" | InteractionExpression | Node<"assignmentStatement"> | null {
  const at = holder(occurrence);
  if (at === undefined) return null;
  const kind = kindOf(at.node);
  if (kind !== undefined && LABELS[kind] === at.key) return "label";
  // (a form argument, `{ name, value }`, has no kind)
  if (kind === undefined && at.key === "name") return "label";
  // (an askForm's `fields:`, in parentheses or not)
  let within: Holder | undefined = at;
  while (within !== undefined && is(within.node, "parenthesizedExpression"))
    within = holder(within.node);
  if (within !== undefined && kindOf(within.node) === undefined && within.key === "value") {
    const argument = within.node;
    const ask = holder(argument)?.node;
    if (!is(ask, "interactionExpression") || ask.interactionKind !== "form") return null;
    return ask.formArguments.some((one) => one === argument && one.name.name === "fields")
      ? ask
      : null;
  }
  if (is(at.node, "indexExpression") && at.key === "object") {
    const store = holder(at.node);
    if (store === undefined || !is(store.node, "assignmentStatement") || store.key !== "target")
      return null;
    return store.node.operator === "=" && toggle(store.node.value) ? store.node : null;
  }
  if (is(at.node, "propertyAccessExpression") && at.key === "object") {
    // (where the read's value goes, past parentheses)
    let use = holder(at.node);
    while (use !== undefined && is(use.node, "parenthesizedExpression")) use = holder(use.node);
    return at.node.property.name === "length" &&
      use !== undefined &&
      !(is(use.node, "assignmentStatement") && use.key === "target") &&
      !(is(use.node, "callExpression") && use.key === "callee")
      ? "length"
      : null;
  }
  return null;
}

/** A toggle's descriptor written in place: exactly `value:`, written `true` or `false`, and `text:`. */
function toggle(value: Expression): boolean {
  const descriptor = unwrap(value);
  if (descriptor.kind !== "objectLiteral" || descriptor.properties.length !== 2) return false;
  const names = descriptor.properties.map((property) => property.name.name).sort();
  const start = descriptor.properties.find((property) => property.name.name === "value")?.value;
  return (
    names[0] === "text" &&
    names[1] === "value" &&
    start !== undefined &&
    unwrap(start).kind === "booleanLiteral"
  );
}
