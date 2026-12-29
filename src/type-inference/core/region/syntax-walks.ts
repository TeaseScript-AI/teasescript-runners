import type { Statement } from "../../../ast.js";
import {
  createSourcePosition,
  createSourceSpan,
  type SourcePosition,
  type SourceSpan,
} from "../../../source.js";

/*
 * The region's walks of parsed syntax field by field, whatever a node's kind: outside the charging lint's modules, since
 * a walk by a node's fields has no list `charged-iteration.ts` could take. A copy is charged at its caller by its parts'
 * text, debited before it is copied (`specialize.ts`, `requestOf`; `receiving.ts`), which bounds its objects within a
 * constant factor; a walk for names by `visit`, a unit for each record and each list member before it is taken.
 */

/** The text and copies of a statement and its callees: each callee one position past the text before it. */
export function copiedText(
  text: string,
  first: Statement,
  callees: readonly { readonly declaration: Statement; readonly text: string }[],
): { readonly own: string; readonly copied: Statement[]; readonly copies: number[] } {
  const start = first.span.start.offset;
  const end = first.span.end.offset;
  if (text.length < end) throw new Error("A regional declaration lies outside its text.");
  let own = text.slice(start, end);
  const copied: Statement[] = [rebased(first, start)];
  const copies: number[] = [];
  for (const callee of callees) {
    const from = callee.declaration.span.start.offset;
    const to = callee.declaration.span.end.offset;
    if (callee.text.length < to) throw new Error("A copied callee lies outside its text.");
    const at = own.length + 1;
    copies.push(at);
    copied.push(rebased(callee.declaration, from - at));
    own += " " + callee.text.slice(from, to);
  }
  return { own, copied, copies };
}

/**
 * Each name an identifier of `statements` reads or declares, by an explicit stack, `visit` charged for each record it
 * reads and for each member of a list before it is taken: a walk's cost is the nodes it reads, not the length of the
 * names and literals they hold.
 */
export function identifiersOf(statements: readonly Statement[], visit: () => void): Set<string> {
  return names(statements, visit, new Set());
}

/** Each name an identifier under `roots` reads, as `identifiersOf`, a name that declares (`name`) left out. */
export function namesRead(roots: readonly unknown[], visit: () => void): Set<string> {
  return names(roots, visit, DECLARING);
}

/** The fields that hold a declared name or a position, never a read. */
const DECLARING: ReadonlySet<string> = new Set(["name", "span"]);

function names(
  roots: readonly unknown[],
  visit: () => void,
  skipped: ReadonlySet<string>,
): Set<string> {
  const used = new Set<string>();
  const stack: unknown[] = [];
  const pushed = (list: readonly unknown[]): void => {
    for (let at = 0; at < list.length; at += 1) {
      visit();
      stack.push(list[at]);
    }
  };
  pushed(roots);
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === null || typeof node !== "object") continue;
    if (Array.isArray(node)) {
      pushed(node);
      continue;
    }
    // (a record's fields: a fixed number for each kind of node)
    visit();
    if (
      "kind" in node &&
      node.kind === "identifier" &&
      "name" in node &&
      typeof node.name === "string"
    )
      used.add(node.name);
    for (const [field, value] of Object.entries(node)) if (!skipped.has(field)) stack.push(value);
  }
  return used;
}

const moved = (position: SourcePosition, by: number): SourcePosition =>
  createSourcePosition(position.offset - by, position.line, position.column);

const isPosition = (value: unknown): value is SourcePosition =>
  typeof value === "object" &&
  value !== null &&
  "offset" in value &&
  "line" in value &&
  "column" in value;

const isSpan = (value: unknown): value is SourceSpan =>
  typeof value === "object" &&
  value !== null &&
  "start" in value &&
  isPosition(value.start) &&
  "end" in value &&
  isPosition(value.end);

/**
 * A copy of `declaration`: fresh objects, by an explicit stack so any depth the parser takes copies, each position moved
 * back by `by`, its line and column kept.
 */
function rebased<T extends Statement>(declaration: T, by: number): T {
  let copy: unknown;
  const stack: [unknown, (made: unknown) => void][] = [[declaration, (made) => (copy = made)]];
  while (stack.length > 0) {
    const [value, set] = stack.pop()!;
    if (typeof value !== "object" || value === null) set(value);
    else if (isPosition(value)) set(moved(value, by));
    else if (isSpan(value)) set(createSourceSpan(moved(value.start, by), moved(value.end, by)));
    else if (Array.isArray(value)) {
      const made = new Array<unknown>(value.length);
      set(made);
      value.forEach((member: unknown, at) => stack.push([member, (part) => (made[at] = part)]));
    } else {
      const made: Record<string, unknown> = {};
      set(made);
      for (const [field, member] of Object.entries(value))
        stack.push([member, (part) => (made[field] = part)]);
    }
  }
  // EVIDENCE: invariant: `copy` is `declaration`, a parser-owned node, field for field with only positions moved.
  return copy as T;
}
