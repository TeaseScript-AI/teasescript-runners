// The syntax forms `tools/form-count.mjs` counts (its header), one entry of `FORMS` per form: a necessary syntactic
// condition over the parser's tree, a superset of the sites a fault can meet, never the checker's answer there. Each
// form has its levels, each a narrower condition than the one before, and `hits(program, source, helpers)`, each hit a
// level and the node whose start is its place (helpers: `{ nodes, isName, programs }`, for a form module of one's own,
// the header of `form-count.mjs`). The walk is on a stack of its own: a held entry's generated source nests
// deeper than the native stack walks (#7026's shard 6).

/** Each node of `root` (the parser's tree: objects with `kind`) with its parent, `root`'s `null`, parents first. */
export function* nodes(root) {
  const stack = [{ node: root, parent: null }];
  while (stack.length > 0) {
    const { node, parent } = stack.pop();
    yield { node, parent };
    const children = [];
    for (const [key, value] of Object.entries(node)) {
      if (key === "span") continue;
      for (const child of Array.isArray(value) ? value : [value])
        if (child !== null && typeof child === "object" && typeof child.kind === "string")
          children.push(child);
    }
    for (let at = children.length - 1; at >= 0; at -= 1)
      stack.push({ node: children[at], parent: node });
  }
}

const start = (node) => node.span.start.offset;
export const isName = (node, name) => node?.kind === "identifier" && node.name === name;

/** Whether a written type's text names `integer` (`integer`, `integer?`, `integer | string`). */
const holdsInteger = (source, type) =>
  /\binteger\b/.test(source.slice(type.span.start.offset, type.span.end.offset));

/** The names a condition tests as of a type holding `integer`, anywhere in it: `negated` for `V is not …`. */
const testedNames = (condition, source, negated) =>
  [...nodes(condition)]
    .map(({ node }) => node)
    .filter(
      (node) =>
        node.kind === "typeTestExpression" &&
        node.negated === negated &&
        node.value?.kind === "identifier" &&
        holdsInteger(source, node.type),
    )
    .map((node) => node.value.name);

/**
 * #7026's regions: where a test of a name V narrows it to a type holding `integer`. An `if`'s then-block for
 * `V is …integer…` anywhere in its condition; a `while`'s body likewise; a switch case `case is …integer…` on the subject
 * V; and for `V is not …integer…` in an `if`'s condition, its else-block and the statements after the `if` in its block.
 * Each region: `{ name, roots, at }`, the subtrees in it and the node its place is (the test's statement or case).
 */
function integerRegions(program, source) {
  const regions = [];
  for (const { node, parent } of nodes(program)) {
    if (node.kind === "ifStatement") {
      for (const name of testedNames(node.condition, source, false))
        regions.push({ name, roots: [node.thenBlock], at: node });
      for (const name of testedNames(node.condition, source, true)) {
        const after =
          parent?.kind === "block" || parent?.kind === "program"
            ? parent.statements.filter((statement) => start(statement) > start(node))
            : [];
        regions.push({
          name,
          roots: [...(node.elseBlock ? [node.elseBlock] : []), ...after],
          at: node,
        });
      }
    } else if (node.kind === "whileStatement") {
      for (const name of testedNames(node.condition, source, false))
        regions.push({ name, roots: [node.body], at: node });
    } else if (node.kind === "switchStatement" && node.subject?.kind === "identifier") {
      for (const one of node.cases)
        if (one.typeTest && !one.typeTest.negated && holdsInteger(source, one.typeTest.type))
          regions.push({ name: node.subject.name, roots: [one.body], at: one });
    }
  }
  return regions;
}

/** Whether a read `node` of a name is taken by a reader (#7026's `reader` level) through its parent. */
function takenByReader(node, parent) {
  if (parent === null) return false;
  if (parent.kind === "loadExpression" && parent.defaultValue === node) return true;
  if (parent.kind === "namedArgument" && parent.name.name === "default") return true;
  if (parent.kind === "repeatStatement" && parent.count === node) return true;
  if (parent.kind === "indexExpression" && parent.index === node) return true;
  return (
    parent.kind === "letStatement" && parent.typeAnnotation !== null && parent.initializer === node
  );
}

export const FORMS = {
  "integer-test-assignment": {
    issue: 7026,
    describe:
      "inside a test narrowing a name to a type holding integer: an assignment to the name (assign), a read of it after the first assignment's end (read), that read a load's or fromJson's default, a repeat count, an index or a typed let's start (reader)",
    levels: ["assign", "read", "reader"],
    hits(program, source) {
      const hits = [];
      for (const region of integerRegions(program, source)) {
        const inside = region.roots.flatMap((root) => [...nodes(root)]);
        const assigned = inside
          .map(({ node }) => node)
          .filter(
            (node) => node.kind === "assignmentStatement" && isName(node.target, region.name),
          );
        if (assigned.length === 0) continue;
        hits.push({ level: "assign", at: region.at });
        const first = assigned.reduce(
          (least, node) => Math.min(least, node.span.end.offset),
          Infinity,
        );
        const targets = new Set(assigned.map((node) => node.target));
        const reads = inside.filter(
          ({ node }) => isName(node, region.name) && start(node) > first && !targets.has(node),
        );
        if (reads.length === 0) continue;
        hits.push({ level: "read", at: region.at });
        if (reads.some(({ node, parent }) => takenByReader(node, parent)))
          hits.push({ level: "reader", at: region.at });
      }
      return hits;
    },
  },
};
