/** A record of the parser's tree, as an object of named fields: a statement, an expression or one of their parts. */
export interface SyntaxNode {
  readonly kind?: unknown;
}

/**
 * Every record under `root`, a record root first, with arrays expanded, found with a list rather than by recursion, as
 * source may nest deeply: the last child first. Source spans, the fields `span` and `…Span`, are left out, and so are
 * the fields of a record `enter` refuses.
 */
export function* syntaxNodes(
  root: unknown,
  enter: (node: SyntaxNode) => boolean = () => true,
): Generator<SyntaxNode, void, undefined> {
  const pending: unknown[] = [root];
  while (pending.length > 0) {
    const value = pending.pop();
    if (typeof value !== "object" || value === null) continue;
    if (Array.isArray(value)) {
      for (const item of value) pending.push(item);
      continue;
    }
    // EVIDENCE: invariant: the parser builds its tree of plain objects, arrays and primitive values.
    const node = value as { readonly kind?: unknown; readonly [field: string]: unknown };
    yield node;
    if (!enter(node)) continue;
    for (const field in node)
      if (field !== "span" && !field.endsWith("Span")) pending.push(node[field]);
  }
}
