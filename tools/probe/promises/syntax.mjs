// The parsed files of one compile, as the judge walks them: parents, names, the places stores write and the way a value
// goes to what takes it.

import { placeIn } from "./sentences.mjs";

/** An expression without the parentheses around it. */
export const bare = (node) => {
  while (node?.kind === "parenthesizedExpression") node = node.expression;
  return node;
};
const LITERALS = new Set(["listLiteral", "setLiteral", "objectLiteral", "dictLiteral"]);
const ADDS = ["add", "addAll"];
const BLOCKS = new Set([
  "ifStatement",
  "switchCase",
  "repeatStatement",
  "forStatement",
  "whileStatement",
  "functionDeclaration",
  "switchStatement",
  "program",
]);

/** The values that stand at `path` inside the literal `value`. */
export function cellsAt(value, path) {
  let at = [bare(value)];
  for (const step of path.match(/\[\]|\.\w+/g) ?? [])
    at = at
      .flatMap((node) =>
        step === "[]"
          ? (node.elements ?? node.entries?.map((entry) => entry.value) ?? [])
          : (node.properties ?? [])
              .filter((property) => `.${property.name.name}` === step)
              .map((property) => property.value),
      )
      .map(bare);
  return at;
}

/** Whether a value is `null` or an empty literal, which decides no type. */
export const holdsNothing = (value) => {
  const node = bare(value);
  if (node.kind === "nullLiteral") return true;
  return LITERALS.has(node.kind) && (node.elements ?? node.entries ?? node.properties).length === 0;
};
export const isLiteral = (node) => LITERALS.has(node.kind);

/** `request`'s syntax; `typeText` gives a value's published type. */
export function syntaxOf(request, typeText) {
  const parent = new Map();
  const fileOf = new Map();
  const spans = new Map();
  const functions = new Map();
  const globals = new Map();
  const lets = new Map();
  const nodes = [];
  const push = (map, key, value) => {
    const held = map.get(key);
    if (held === undefined) map.set(key, [value]);
    else held.push(value);
  };
  for (const [file, { program }] of request.files.entries()) {
    const pending = [[program, null]];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      const [value, above] = next;
      if (value === null || typeof value !== "object") continue;
      if (Array.isArray(value)) {
        for (const each of value) pending.push([each, above]);
        continue;
      }
      const isNode = typeof value.kind === "string" && value.span?.start?.offset !== undefined;
      if (isNode) {
        if (parent.has(value)) continue;
        parent.set(value, above);
        fileOf.set(value, file);
        nodes.push(value);
        push(spans, `${file}:${value.span.start.offset}:${value.span.end.offset}`, value);
        if (value.kind === "functionDeclaration") functions.set(value.name.name, value);
        if (value.kind === "globalStatement") globals.set(value.name.name, value);
        if (value.kind === "letStatement") push(lets, value.name.name, value);
      }
      for (const [name, each] of Object.entries(value))
        if (name !== "span" && !name.endsWith("Span") && typeof each === "object")
          pending.push([each, isNode ? value : above]);
    }
  }

  const textOf = (node) =>
    request.files[fileOf.get(node)].source.slice(node.span.start.offset, node.span.end.offset);
  /** The nodes that stand from `start` to `end` in a file. */
  const nodesAt = (file, start, end) => spans.get(`${file}:${start}:${end}`) ?? [];

  const blockOf = (node) => {
    let above = parent.get(node);
    while (
      above != null &&
      !BLOCKS.has(above.kind) &&
      !/block|handler|timer|button/i.test(above.kind)
    )
      above = parent.get(above);
    return above;
  };
  /** What an identifier names: a parameter, a `let`, a loop, a global or a function; `undefined`: a host global. */
  const named = (identifier) => {
    const { name } = identifier;
    const above = new Set([null, undefined]);
    for (
      let node = parent.get(identifier), under = identifier;
      node != null;
      under = node, node = parent.get(node)
    ) {
      above.add(node);
      if (node.kind === "functionDeclaration") {
        const parameter = node.parameters.find((each) => each.name.name === name);
        if (parameter !== undefined && parameter !== under) return parameter;
      }
      if (
        node.kind === "forStatement" &&
        (node.variable.name === name || node.valueVariable?.name === name) &&
        under !== node.iterable
      )
        return node;
    }
    const inReach = (lets.get(name) ?? [])
      .filter((each) => fileOf.get(each) === fileOf.get(identifier) && above.has(blockOf(each)))
      .sort((a, b) => b.span.start.offset - a.span.start.offset);
    return (
      inReach.find((each) => each.span.start.offset <= identifier.span.start.offset) ??
      inReach[0] ??
      globals.get(name) ??
      functions.get(name)
    );
  };

  /** The function of the script a call runs. */
  const calledBy = (call) =>
    call?.callee?.kind === "identifier" ? functions.get(call.callee.name) : undefined;
  const functionAround = (node) => {
    let above = parent.get(node);
    while (above != null && above.kind !== "functionDeclaration") above = parent.get(above);
    return above ?? null;
  };

  /** The parameter an argument of a call of the script fills. */
  const parameterOf = (argument) => {
    const call = parent.get(argument);
    const called = calledBy(call);
    return argument.kind === "namedArgument"
      ? called?.parameters.find((each) => each.name.name === argument.name.name)
      : called?.parameters[call.arguments.indexOf(argument)];
  };

  /**
   * The place a store writes as a sentence names it, `{ root, path, name }`: its variable, with `name` that variable's
   * own node, a call's parameter, a function's result, `f()`, or another value's by its text; `null` for another place.
   */
  const placeOf = (store) => {
    if (["letStatement", "globalStatement", "functionParameter"].includes(store.kind))
      return { root: store.name.name, path: "", name: store.name };
    if (store.kind === "returnStatement")
      return { root: `${functionAround(store)?.name.name}()`, path: "" };
    if (store.kind === "positionalArgument" || store.kind === "namedArgument") {
      const parameter = parameterOf(store);
      return parameter === undefined ? null : { root: parameter.name.name, path: "" };
    }
    const adds = store.kind === "callExpression";
    if (adds ? !ADDS.includes(store.callee.property?.name) : store.kind !== "assignmentStatement")
      return null;
    let target = adds ? bare(store.callee.object) : store.target;
    let path = adds ? "[]" : "";
    while (target.kind !== "identifier" && target.object) {
      path = (target.kind === "indexExpression" ? "[]" : `.${target.property.name}`) + path;
      target = bare(target.object);
    }
    if (target.kind === "identifier") return { root: target.name, path, name: target };
    const place = placeIn(`'${textOf(adds ? store.callee.object : store.target)}'`);
    return place && { root: place.root, path: place.path + (adds ? "[]" : "") };
  };

  // each binding's stores, each function's calls and its returns
  const stores = new Map();
  const calls = new Map();
  const returns = new Map();
  for (const node of nodes) {
    if (node.kind === "letStatement") push(stores, node, { store: node, path: "" });
    else if (node.kind === "globalStatement") push(stores, node, { store: node, path: "" });
    else if (node.kind === "returnStatement") {
      const around = functionAround(node);
      if (around !== null) push(returns, around, node);
    } else if (node.kind === "assignmentStatement" || node.kind === "callExpression") {
      const called = node.kind === "callExpression" ? calledBy(node) : undefined;
      if (called !== undefined) push(calls, called, node);
      const at = placeOf(node);
      const binding = at?.name === undefined ? undefined : named(at.name);
      if (binding !== undefined) push(stores, binding, { store: node, path: at.path });
    }
  }
  const storesInto = (binding) => stores.get(binding) ?? [];
  const returnsOf = (called) => returns.get(called) ?? [];
  /** The values the script's calls and its own default give a parameter. */
  const givenTo = (parameter) => {
    const called = parent.get(parameter);
    const at = called.parameters.indexOf(parameter);
    const given = parameter.defaultValue ? [parameter.defaultValue] : [];
    for (const call of calls.get(called) ?? []) {
      const argument =
        call.arguments.find(
          (each) => each.kind === "namedArgument" && each.name.name === parameter.name.name,
        ) ?? (call.arguments[at]?.kind === "positionalArgument" ? call.arguments[at] : undefined);
      if (argument !== undefined) given.push(argument.value);
    }
    return given;
  };

  /**
   * The way from a value up to what takes it: the nodes passed, the store or the operation at its `end`, and `at`, the
   * place the value itself takes in that store, `null` where `placeOf` names none.
   */
  const wayOf = (value) => {
    const chain = [value];
    let inside = "";
    for (let node = value, above = parent.get(node); ; node = above, above = parent.get(node)) {
      const ends = (how, end = above) => {
        const place = ["store", "compound"].includes(how) ? placeOf(end) : null;
        // (an `addAll` stores its value's elements: the value itself stands where the list does)
        const from =
          end.kind === "callExpression" && end.callee.property?.name === "addAll"
            ? place?.path.slice(0, -"[]".length)
            : place?.path;
        return { chain, end, how, at: place && { root: place.root, path: from + inside } };
      };
      if (above == null) return ends("statement", node);
      switch (above.kind) {
        case "binaryExpression":
          if (
            above.operator !== "otherwise" &&
            !(
              above.operator === "+" &&
              (bare(node).kind === "listLiteral" || /^\(*list/.test(typeText(node)))
            )
          )
            return ends(`operator ${above.operator}`);
          chain.push(above);
          continue;
        case "parenthesizedExpression":
        case "dictLiteral":
        case "objectLiteral":
          chain.push(above);
          continue;
        case "listLiteral":
        case "setLiteral":
          chain.push(above);
          inside = `[]${inside}`;
          continue;
        case "objectProperty":
          chain.push(above);
          inside = `.${above.name.name}${inside}`;
          continue;
        case "dictEntry":
          if (node === above.key) return ends("dict key");
          chain.push(above);
          inside = `[]${inside}`;
          continue;
        case "letStatement":
        case "globalStatement":
        case "returnStatement":
        case "functionParameter":
          chain.push(above);
          return ends("store");
        case "assignmentStatement":
          if (node !== above.value) return ends("target");
          chain.push(above);
          return ends(above.operator === "=" ? "store" : "compound");
        case "positionalArgument":
        case "namedArgument": {
          chain.push(above);
          const call = parent.get(above);
          if (call?.kind !== "callExpression") return ends(`command ${call?.kind}`, call ?? above);
          if (calledBy(call) !== undefined) return ends("store");
          const method = call.callee.kind === "propertyAccessExpression";
          const name = method ? call.callee.property.name : call.callee.name;
          if (method && ADDS.includes(name)) {
            chain.push(call);
            return ends("store", call);
          }
          if (above.kind === "namedArgument" && above.name.name === "default") {
            chain.push(call);
            return ends("default", call);
          }
          return ends(`built-in ${name}`, call);
        }
        case "loadExpression":
          if (node !== above.defaultValue) return ends("storage key");
          chain.push(above);
          return ends("load default");
        case "saveStatement":
          return ends(node === above.value ? "save" : "storage key");
        case "propertyAccessExpression":
        case "indexExpression":
          return ends(node === above.object ? "member" : "index");
        case "typeTestExpression":
          return ends("type test");
        case "stringInterpolation":
          return ends("shown");
        case "speakerProperty":
        case "speakerSetterStatement":
          return ends("speaker property");
        default:
          return ends(`command ${above.kind}`);
      }
    }
  };

  return {
    parent,
    fileOf,
    textOf,
    nodesAt,
    named,
    calledBy,
    functionAround,
    placeOf,
    storesInto,
    returnsOf,
    givenTo,
    wayOf,
  };
}
