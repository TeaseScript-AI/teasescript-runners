// Which variables of a script have a type for each call (V30 §11), where the checker's one answer is the calls' sum.
import { rootName, visit } from "./syntax.mjs";

const FUNCTION = "functionDeclaration";
const textKey = (file, { start, end }) => `${file}:${start.offset}:${end.offset}`;

/**
 * `(file, statement, name)`: whether the variable `name`, as the statement means it, has a type for each call: one of its
 * own in a function that is called from several places, or from a function that is; or one that holds what such a call
 * gave, also through an argument, a default, a loop or another function. It is its declaration, not its name.
 */
export function perCall(programs) {
  const { functions, variable, functionOf, parentsOf } = declarations(programs);
  const called = (file, { kind, callee }) => {
    if (kind !== "callExpression" || callee.kind !== "identifier") return undefined;
    const named = functions.filter(({ name }) => name.name === callee.name);
    return named.find((each) => functionOf.get(each) === file) ?? named[0];
  };

  const calls = [];
  // (`to`: a variable, or a function for its result)
  const taking = [];
  for (const [file, program] of programs.entries())
    visit(program, (node, parents) => {
      const inside = parents.findLast(({ kind }) => kind === FUNCTION);
      const take = (from, to, around = parents) => {
        if (from && to) taking.push({ file, from, to, around: [...around, node] });
      };
      const to = called(file, node);
      if (to !== undefined) {
        calls.push({ to, inside });
        for (const [index, { name, value }] of node.arguments.entries()) {
          const parameter = name
            ? to.parameters.find((each) => each.name.name === name.name)
            : to.parameters[index];
          if (parameter) take(value, variable([to], parameter.name.name));
        }
      }
      if (node.kind === "functionParameter")
        take(node.defaultValue, variable(parents, node.name.name));
      if (node.kind === "letStatement")
        take(node.initializer, variable(parents, node.name.name, node.span.end.offset));
      if (node.kind === "assignmentStatement")
        take(node.value, variable(parents, rootName(node.target), node.span.start.offset));
      if (node.kind === "returnStatement") take(node.value, inside);
      if (node.kind === "forStatement")
        for (const each of [node.variable, node.valueVariable])
          if (each) take(node.iterable, variable([...parents, node], each.name));
    });

  const several = grown((add, has) => {
    for (const { to, inside } of calls)
      if (has(inside) || calls.filter((call) => call.to === to).length > 1) add(to);
  });
  const given = grown((add, has) => {
    for (const { file, from, to, around } of taking)
      visit(from, (node, parents) => {
        const call = called(file, node);
        if (call !== undefined && (several.has(call) || has(call))) add(to);
        if (node.kind === "identifier" && !isLabel(node, parents.at(-1)))
          if (has(variable([...around, ...parents], node.name, node.span.start.offset))) add(to);
      });
  });
  return (file, statement, name) => {
    const { span, kind } = statement;
    const declares = kind === "letStatement" && statement.name.name === name;
    const at = declares ? span.end.offset : span.start.offset;
    const found = variable(parentsOf.get(textKey(file, span)), name, at);
    return found !== undefined && (several.has(found.inside) || given.has(found));
  };
}

/** The script's functions, and each variable by its declaration. */
function declarations(programs) {
  const functions = [];
  const functionOf = new Map();
  const parentsOf = new Map();
  const globals = new Map();
  const scopes = new Map();
  const declare = (owner, { name }, parents, from) => {
    if (!scopes.has(owner)) scopes.set(owner, new Map());
    const inside = [...parents, owner].findLast(({ kind }) => kind === FUNCTION);
    scopes.get(owner).set(name, { inside, from });
  };
  for (const [file, program] of programs.entries())
    visit(program, (node, parents) => {
      const { kind, span } = node;
      if (kind === "globalStatement") globals.set(node.name.name, {});
      if (kind === FUNCTION) {
        functions.push(node);
        functionOf.set(node, file);
        for (const { name } of node.parameters) declare(node, name, parents, 0);
      }
      if (kind === "letStatement") {
        const block = parents.findLast(({ statements }) => Array.isArray(statements));
        declare(block, node.name, parents, span.end.offset);
      }
      if (kind === "forStatement")
        for (const each of [node.variable, node.valueVariable])
          if (each) declare(node, each, parents, node.body.span.start.offset);
      if (/^(let|assignment)Statement$/.test(kind)) parentsOf.set(textKey(file, span), parents);
    });
  /**
   * The declaration `name` means at the offset `at` under `parents`: the innermost one that stands before it, or that a
   * function's body reads from around the function. `undefined` for a name the host gives.
   */
  const variable = (parents, name, at = Infinity) => {
    let left = false;
    for (const owner of parents.toReversed()) {
      const found = scopes.get(owner)?.get(name);
      if (found !== undefined && (left || found.from <= at)) return found;
      left ||= owner.kind === FUNCTION;
    }
    return globals.get(name);
  };
  return { functions, functionOf, variable, parentsOf };
}

/** The set `step` fills, run until it adds nothing more. */
function grown(step) {
  const all = new Set();
  for (let size = -1; size < all.size;) {
    size = all.size;
    step(
      (each) => all.add(each),
      (each) => all.has(each),
    );
  }
  return all;
}

/** Whether an identifier names a field, a key or an argument, not a variable. */
const isLabel = (node, parent) =>
  parent !== undefined && (parent.property === node || parent.name === node);
