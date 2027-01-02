// What stands around each gate of `tools/refusal-count.mjs count --gates --uses` (its header gives the row's `use`):
// the use the refusal stands at, its function, the declarations its read names and the parameter an argument fills,
// read off the parser's tree of the files the analysis received; and `summary`'s and `compare`'s counts by them.

/** Where no node of the file has the gate's span. */
const NO_NODE = "(no node at the site)";

/**
 * The fields of the parser's tree (`src/ast.ts`) whose identifier names something rather than reads a variable: those
 * that hold an identifier alone, by name wherever they stand, or by their node's kind where the name also holds a value.
 */
const NAMES = new Set(["name", "property", "variable", "valueVariable", "speaker"]);
const NAMED_IN = new Set([
  "labelTarget.label",
  "fileTarget.label",
  "interactionChoiceOption.value",
]);
const naming = (parent, slot) => {
  const key = slot.slice(slot.lastIndexOf(".") + 1);
  return NAMES.has(key) || NAMED_IN.has(`${parent.kind}.${key}`);
};

/** A written type as its kinds: unions sorted and each member once, `list[T]`, `set[T]`, `dict[string, T]`, `T?`. */
function shapeOf(type) {
  switch (type.kind) {
    case "namedType":
      return type.name;
    case "optionalType":
      return type.value.kind === "unionType"
        ? `(${shapeOf(type.value)})?`
        : `${shapeOf(type.value)}?`;
    case "listType":
      return `list[${shapeOf(type.element)}]`;
    case "setType":
      return `set[${shapeOf(type.element)}]`;
    case "dictType":
      return `dict[string, ${shapeOf(type.element)}]`;
    case "unionType":
      return [...new Set(type.members.map(shapeOf))].sort().join(" | ");
  }
  return `?${type.kind}`;
}
const typeOf = (annotation) => (annotation === null ? null : shapeOf(annotation));

/** The innermost of `functions` (`{ name, path, start, end }`) that holds `start` in `path`, else `null`. */
export function innermostFunction(functions, path, start) {
  let inner = null;
  for (const one of functions)
    if (one.path === path && one.start <= start && start < one.end)
      if (inner === null || one.end - one.start < inner.end - inner.start) inner = one;
  return inner;
}

/**
 * Each node of `root` (the parser's tree: objects with `kind`) once, parents first, with its parent node and the field
 * that holds it. A part without a `kind` (a form's argument) is passed through: its fields are its holder's, `a.b`.
 */
function* nodes(root) {
  const seen = new WeakSet();
  // (a stack of its own: a 5,000-term sum is deep for a recursive walk)
  const stack = [{ value: root, parent: null, slot: null }];
  while (stack.length > 0) {
    const { value, parent, slot } = stack.pop();
    if (seen.has(value)) continue;
    seen.add(value);
    const isNode = typeof value.kind === "string";
    if (isNode) yield { node: value, parent, slot };
    const children = [];
    for (const [key, child] of Object.entries(value))
      if (key !== "span" && !key.endsWith("Span") && child !== null && typeof child === "object")
        for (const one of Array.isArray(child) ? child : [child])
          if (one !== null && typeof one === "object")
            children.push({
              value: one,
              parent: isNode ? value : parent,
              slot: isNode ? key : `${slot}.${key}`,
            });
    for (let at = children.length - 1; at >= 0; at -= 1) stack.push(children[at]);
  }
}

/**
 * A file's nodes: each one's parent and field (`{ parent, slot }`), and the innermost node at each span, `start:end`. A
 * wrapper shares its value's span (a call's argument, a statement of a call alone), and the refusal is the value's.
 */
function indexOf(program) {
  const parents = new Map();
  const at = new Map();
  // (parents first, so a node at its parent's span replaces it)
  for (const { node, parent, slot } of nodes(program)) {
    parents.set(node, { parent, slot });
    if (node.span?.start !== undefined)
      at.set(`${node.span.start.offset}:${node.span.end.offset}`, node);
  }
  return { parents, at };
}

/** Each name's declarations in the package, by name alone: a `let`, `global`, parameter or `for` variable, each once. */
function declarationsOf(programs) {
  const byName = new Map();
  const add = (name, kind, type) => {
    const list = byName.get(name) ?? [];
    if (!list.some((one) => one.kind === kind && one.type === type)) list.push({ kind, type });
    byName.set(name, list);
  };
  for (const program of programs)
    for (const { node } of nodes(program))
      if (node.kind === "letStatement") add(node.name.name, "let", typeOf(node.typeAnnotation));
      else if (node.kind === "globalStatement")
        add(node.name.name, "global", typeOf(node.typeAnnotation));
      else if (node.kind === "functionDeclaration")
        for (const parameter of node.parameters)
          add(parameter.name.name, "parameter", typeOf(parameter.typeAnnotation));
      else if (node.kind === "forStatement")
        for (const variable of [node.variable, node.valueVariable])
          if (variable !== null) add(variable.name, "for", null);
  const text = ({ kind, type }) => `${kind} ${type ?? ""}`;
  for (const list of byName.values()) list.sort((a, b) => (text(a) < text(b) ? -1 : 1));
  return byName;
}

/**
 * The gates' `use` over the files the analysis received (`{ path, program }`, in its order), the package's
 * `functions` (the row's) and the tree (`authorFunctions`, `builtins`, `boundParameterName`): a function from a gate
 * to its `use`, as `refusal-count.mjs`' header gives it.
 */
export function usesOf(tree, files, functions) {
  const programs = files.map((file) => file.program);
  const indexes = programs.map(indexOf);
  const fileOf = new Map(files.map(({ path }, file) => [path, file]));
  const declared = declarationsOf(programs);
  const visible = tree.authorFunctions(programs);
  // (each author function's file: `authorFunctions` gives a file's top-level declarations and the global ones)
  const homes = new Map();
  programs.forEach((program, file) => {
    for (const statement of program.statements)
      if (statement.kind === "functionDeclaration") homes.set(statement, file);
  });
  const parameterUses = new Map();

  const callee = (file, call) => {
    if (call.callee.kind === "identifier") {
      const name = call.callee.name;
      if (visible(file).has(name)) return `author function ${name}`;
      return tree.builtins.has(name) ? name : "(other name)";
    }
    return call.callee.kind === "propertyAccessExpression"
      ? `.${call.callee.property.name}`
      : call.callee.kind;
  };

  /** The `at` of each use of `parameter`'s name in `declaration`'s body, by name, not by scope, a store included. */
  const usesIn = (declaration, parameter) => {
    if (!parameterUses.has(parameter)) {
      const home = homes.get(declaration);
      const found = [];
      for (const { node } of nodes(declaration.body)) {
        if (node.kind !== "identifier" || node.name !== parameter.name.name) continue;
        const { parent, slot } = indexes[home].parents.get(node);
        if (!naming(parent, slot)) found.push(useAt(home, node, false).at);
      }
      parameterUses.set(parameter, found);
    }
    return parameterUses.get(parameter);
  };

  /** The use `node` stands at, and with `withParameter`, at an author function's argument, the parameter it fills. */
  function useAt(file, node, withParameter) {
    const { parents } = indexes[file];
    const parentOf = (one) => parents.get(one)?.parent;
    let here = node;
    let up = parentOf(here);
    while (up?.kind === "parenthesizedExpression") {
      here = up;
      up = parentOf(here);
    }
    if (up === null || up === undefined) return { at: "(top)" };
    switch (up.kind) {
      case "positionalArgument":
      case "namedArgument": {
        const call = parentOf(up);
        const position =
          up.kind === "namedArgument" ? `${up.name.name}:` : `#${call.arguments.indexOf(up) + 1}`;
        const at = `${call.kind === "callExpression" ? callee(file, call) : call.kind} argument ${position}`;
        const declaration =
          call.kind === "callExpression" && call.callee.kind === "identifier"
            ? visible(file).get(call.callee.name)
            : undefined;
        if (!withParameter || declaration === undefined) return { at };
        const bound = tree.boundParameterName(
          declaration.parameters,
          up,
          call.arguments.indexOf(up),
        );
        const parameter = declaration.parameters.find((one) => one.name.name === bound);
        return {
          at,
          parameter:
            parameter === undefined
              ? null
              : { type: typeOf(parameter.typeAnnotation), uses: usesIn(declaration, parameter) },
        };
      }
      case "callExpression":
        if (up.callee === here) return { at: "callee" };
        break;
      case "binaryExpression":
        return { at: `binary ${up.operator} ${up.left === here ? "left" : "right"}` };
      case "unaryExpression":
        return { at: `unary ${up.operator}` };
      case "propertyAccessExpression": {
        const call = parentOf(up);
        const method = call?.kind === "callExpression" && call.callee === up;
        return { at: `${method ? "method receiver" : "property read"} .${up.property.name}` };
      }
      case "indexExpression":
        return { at: up.object === here ? "index receiver" : "index" };
      case "letStatement":
      case "globalStatement":
        return {
          at: `${up.kind === "letStatement" ? "let" : "global"} initializer (${up.typeAnnotation === null ? "no type" : "typed"})`,
        };
      case "assignmentStatement": {
        if (up.target === here) return { at: `assignment target ${up.operator}` };
        let root = up.target;
        while (root.kind === "propertyAccessExpression" || root.kind === "indexExpression")
          root = root.object;
        const typed =
          root.kind === "identifier" &&
          (declared.get(root.name) ?? []).some((one) => one.type !== null);
        return {
          at: `assignment value ${up.operator} into ${up.target.kind === "identifier" ? "a variable" : "a part"} (${typed ? "typed root" : "untyped root"})`,
        };
      }
      case "returnStatement": {
        let owner = parentOf(up);
        while (owner !== null && owner !== undefined && owner.kind !== "functionDeclaration")
          owner = parentOf(owner);
        const result =
          owner === null || owner === undefined
            ? "no function"
            : owner.returnTypeAnnotation === null
              ? "untyped result"
              : "typed result";
        return { at: `return value (${result})` };
      }
      case "stringLiteral":
      case "stringInterpolation":
        return { at: "${…}" };
    }
    return { at: `${up.kind} .${parents.get(here).slot}` };
  }

  /** The declarations a read names: its root's, a name's by name or an author function's result. */
  const declarationsAt = (file, node) => {
    let root = node;
    while (
      ["propertyAccessExpression", "indexExpression", "parenthesizedExpression"].includes(root.kind)
    )
      root = root.kind === "parenthesizedExpression" ? root.expression : root.object;
    if (root.kind === "identifier") return declared.get(root.name) ?? [];
    if (root.kind === "callExpression" && root.callee.kind === "identifier") {
      const declaration = visible(file).get(root.callee.name);
      if (declaration !== undefined)
        return [{ kind: "result", type: typeOf(declaration.returnTypeAnnotation) }];
    }
    return undefined;
  };

  return (gate) => {
    const inner = innermostFunction(functions, gate.path, gate.start);
    const where = { function: inner === null ? null : inner.name };
    const file = fileOf.get(gate.path);
    const node = file === undefined ? undefined : indexes[file].at.get(`${gate.start}:${gate.end}`);
    if (node === undefined) return { at: NO_NODE, ...where };
    const declarations = declarationsAt(file, node);
    const { at, ...parameter } = useAt(file, node, true);
    return {
      node: node.kind,
      at,
      ...where,
      ...(declarations === undefined ? {} : { declared: declarations }),
      ...parameter,
    };
  };
}

/**
 * A use as `summary` and `compare` print it: an author function's name as `named` takes it, else `another function`;
 * a member's name and a named argument's, whatever it calls, as `(name)`, unless `withNames`.
 */
function shownAt(at, named, withNames) {
  if (withNames) return at;
  return at
    .replace(/ argument \S+:$/, " argument (name):")
    .replace(
      /^author function (\S+) /,
      (_, name) => `author function ${named(name) ? name : "another function"} `,
    )
    .replace(/^(method receiver|property read) \.\S+$/, "$1 .(name)")
    .replace(/^\.\S+ argument /, ".(name) argument ");
}

/** A type in a key: its union's bars without spaces, so that ` | ` parts the key's columns alone. */
/** A gate's `use` without a name of its package (`count --hash-names`), which `shownAt` prints as it prints the use's. */
export const namelessUse = (use) => {
  const nameless = (at) =>
    shownAt(at, () => false, false).replace("another function argument", "(name) argument");
  return {
    ...use,
    at: nameless(use.at),
    function: use.function === null ? null : "(name)",
    ...(use.parameter === undefined || use.parameter === null
      ? {}
      : { parameter: { ...use.parameter, uses: use.parameter.uses.map(nameless) } }),
  };
};

const typeText = (type) => (type === null ? "untyped" : type.replaceAll(" | ", "|"));

const declaredText = (declared) =>
  declared === undefined
    ? "-"
    : declared.length === 0
      ? "none"
      : declared.map(({ kind, type }) => `${kind} ${typeText(type)}`).join(", ");

const parameterText = (parameter) =>
  parameter === undefined
    ? "-"
    : parameter === null
      ? "none"
      : parameter.type === null
        ? "untyped"
        : `typed ${typeText(parameter.type)}`;

/**
 * The gates of `rows` by their `use`: per key (sentence and stage, `lift`, the function as `groupOf(row)` names it,
 * the use, the declarations and the parameter), its sites and packages; and the gates without a `use`.
 */
export function usesTally(rows, groupOf, named, withNames) {
  const tally = { without: 0, keys: new Map() };
  for (const row of rows) {
    const group = groupOf(row);
    for (const gate of Array.isArray(row.gates?.met) ? row.gates.met : []) {
      const use = gate.use;
      if (use === undefined) {
        tally.without += 1;
        continue;
      }
      const key = [
        `${gate.sentence} (${gate.stage})`,
        gate.lift,
        `in ${group(gate.path, gate.start)}`,
        shownAt(use.at, named, withNames),
        `declared ${declaredText(use.declared)}`,
        `parameter ${parameterText(use.parameter)}`,
      ].join(" | ");
      let entry = tally.keys.get(key);
      if (entry === undefined) tally.keys.set(key, (entry = { sites: 0, packages: new Set() }));
      entry.sites += 1;
      entry.packages.add(row.name);
    }
  }
  return tally;
}

/** Whether a row of `rows` holds a gate with a `use`. */
export const rowsWithUses = (rows) =>
  rows.some(
    (row) => Array.isArray(row.gates?.met) && row.gates.met.some((gate) => gate.use !== undefined),
  );

const COLUMNS = "sentence (stage) | lift | in function | use | declared | parameter";
const cells = (...counts) => counts.map((n) => String(n).padStart(6)).join(" | ");

/** `summary`'s part by use, and its JSON part. */
export function printUses(tally) {
  console.log(
    `\n## the gates by use (count --uses; gates without one: ${tally.without}): sites | packages | ${COLUMNS}`,
  );
  const ranked = [...tally.keys].sort((a, b) => b[1].sites - a[1].sites || (a[0] < b[0] ? -1 : 1));
  for (const [key, { sites, packages }] of ranked)
    console.log(`${cells(sites, packages.size)} | ${key}`);
  return {
    without: tally.without,
    keys: Object.fromEntries(
      ranked.map(([key, { sites, packages }]) => [key, { sites, packages: packages.size }]),
    ),
  };
}

/** `compare`'s part by use: both sides' counts of each key whose sites or packages differ. */
export function compareUses(base, head) {
  const keys = [...new Set([...base.keys.keys(), ...head.keys.keys()])].sort();
  const counts = keys.map((key) => {
    const [x, y] = [base.keys.get(key), head.keys.get(key)];
    return [key, [x?.sites ?? 0, y?.sites ?? 0, x?.packages.size ?? 0, y?.packages.size ?? 0]];
  });
  const differ = counts.filter(([, [a, b, c, d]]) => a !== b || c !== d);
  console.log(
    `\n## the gates by use (count --uses; gates without one: base ${base.without}, head ${head.without}; keys alike on both sides: ${keys.length - differ.length}): sites base | head | packages base | head | ${COLUMNS}`,
  );
  for (const [key, n] of differ) console.log(`${cells(...n)} | ${key}`);
}
