import type { ESTree } from "@oxlint/plugins";

export type VisitorKeys = Readonly<Record<string, readonly string[]>>;

function isNode(value: unknown): value is ESTree.Node {
  return (
    typeof value === "object" && value !== null && "type" in value && typeof value.type === "string"
  );
}

/** The child nodes of `node` under its type's visitor keys, in their order, a list's members each in turn. */
export function visitorChildren(node: ESTree.Node, visitorKeys: VisitorKeys): ESTree.Node[] {
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- EVIDENCE: Oxlint's visitor keys identify properties on this ESTree node, while its Node union omits the matching index signature.
  const fields = node as unknown as Readonly<Record<string, unknown>>;
  return (visitorKeys[node.type] ?? []).flatMap((key) => {
    const value = fields[key];
    if (isNode(value)) return [value];
    return Array.isArray(value) ? value.filter(isNode) : [];
  });
}
