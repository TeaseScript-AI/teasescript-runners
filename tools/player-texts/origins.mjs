import { createHash } from "node:crypto";
import { basename } from "node:path";
import ts from "typescript";
import { branchConditions } from "./audience.mjs";
import { declarationName } from "./producers.mjs";
import { valueDeclaration } from "./trace.mjs";
import { compact } from "./vue.mjs";

export function siteId(...parts) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 20);
}

const paths = new WeakMap();
const sources = new WeakMap();
export function syntaxPath(node) {
  if (!node?.parent) return [];
  if (!paths.has(node)) {
    const siblings = node.parent
      .getChildren()
      .flatMap((child) =>
        child.kind === ts.SyntaxKind.SyntaxList ? child.getChildren() : [child],
      );
    const name = declarationName(node);
    if (
      ts.isSourceFile(node.parent) &&
      name &&
      siblings.filter((sibling) => declarationName(sibling) === name).length === 1
    ) {
      paths.set(node, [[node.kind, name]]);
      return paths.get(node);
    }
    let index = 0;
    for (const sibling of siblings) {
      if (sibling === node) break;
      if (sibling.kind === node.kind) index += 1;
    }
    paths.set(node, [...syntaxPath(node.parent), [node.kind, index]]);
  }
  return paths.get(node);
}

function declarationId(declaration) {
  if (!declaration) return null;
  const file = declaration.getSourceFile().fileName;
  const source = file.includes("/typescript/lib/") ? `typescript/${basename(file)}` : file;
  return [source, declarationName(declaration), syntaxPath(declaration)];
}

export function sourceIdentity(program, location, node, keys, callbackInput) {
  if (!sources.has(node)) sources.set(node, sourceSite(program, location, node));
  const identity = {
    ...sources.get(node),
    fields: keys.map((key) => (typeof key === "symbol" ? "[]" : key)),
  };
  if (!callbackInput) return identity;
  const input = callbackInput.value;
  const callback = {
    declaration: declarationId(valueDeclaration(program, input)),
    name: compact(input.getText()),
    origin: program.location(input),
  };
  return {
    ...identity,
    callback,
    site: siteId(identity.site, callback.declaration, callback.name, callbackInput.path),
  };
}

function sourceSite(program, location, node) {
  let handler;
  let operations = [];
  for (let ancestor = node; ancestor && !ts.isFunctionLike(ancestor); ancestor = ancestor.parent) {
    if (ts.isCatchClause(ancestor)) {
      handler = {
        operations: caughtOperations(ancestor.parent.tryBlock),
        guards: branchConditions(node).filter(
          (guard) => !branchConditions(ancestor).includes(guard),
        ),
      };
      operations = operationEdges(program, ancestor.parent.tryBlock);
      break;
    }
  }
  const receiver = ts.isCallExpression(node) || ts.isNewExpression(node) ? node.expression : node;
  const referenced = [];
  for (let part = receiver; part;) {
    referenced.push(declarationId(valueDeclaration(program, part)));
    part =
      ts.isPropertyAccessExpression(part) || ts.isElementAccessExpression(part)
        ? part.expression
        : undefined;
  }
  return {
    file: location.file,
    owner: declarationName(node),
    expression: compact(node.getText()),
    site: siteId(syntaxPath(node), referenced, operations),
    ...(handler ? { handler, operations } : {}),
  };
}

function operationEdges(program, block) {
  const operations = new Map();
  const visited = new Set();
  function record(node) {
    if (visited.has(node)) return;
    visited.add(node);
    if (
      ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isNonNullExpression(node)
    )
      return record(node.expression);
    const called = ts.isCallExpression(node) || ts.isNewExpression(node);
    const target = called ? node.expression : node;
    const declaration = valueDeclaration(program, target);
    const signature = called && program.checker.getResolvedSignature(node)?.declaration;
    const selection = called && node.arguments?.[0];
    const operation = {
      declaration: declarationId(declaration ?? (signature || undefined)),
      name: compact(target.getText()),
      ...(selection && ts.isStringLiteralLike(selection) ? { argument: selection.text } : {}),
    };
    operations.set(JSON.stringify(operation), operation);
    if (!called && declaration && ts.isParameter(declaration)) {
      const fn = declaration.parent;
      const index = fn.parameters.indexOf(declaration);
      for (const call of program.callers.get(fn) ?? []) {
        const argument = call.arguments[index];
        if (argument) record(argument);
      }
    } else if (!called && declaration && ts.isVariableDeclaration(declaration)) {
      if (declaration.initializer) record(declaration.initializer);
    }
  }
  function visit(node) {
    if (ts.isFunctionLike(node) || ts.isCatchClause(node)) return;
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) record(node);
    if (ts.isAwaitExpression(node)) record(node.expression);
    ts.forEachChild(node, visit);
  }
  visit(block);
  return [...operations.values()];
}

function caughtOperations(block) {
  const operations = new Set();
  function visit(node) {
    if (ts.isFunctionLike(node) || ts.isCatchClause(node)) return;
    if (ts.isCallExpression(node) || ts.isNewExpression(node))
      operations.add(compact(node.expression.getText()));
    ts.forEachChild(node, visit);
  }
  visit(block);
  return [...operations];
}

export function originIndex(table) {
  const index = new Map();
  const boundaries = new Set();
  const boundary = ({ file, owner, expression, handler }) => [
    file,
    owner,
    expression,
    handler ?? null,
  ];
  for (const [kind, declarations] of [
    ["external", table.external],
    ["opaque", table.opaque],
    ["excluded", table.excluded],
  ]) {
    for (const {
      file,
      owner,
      expression,
      handler,
      fields,
      projections,
      description,
      issue,
      destinations,
    } of declarations ?? []) {
      const edge = boundary({ file, owner, expression, handler });
      for (const selection of projections ?? [{ fields: fields ?? [], destinations }]) {
        if (
          !file ||
          typeof owner !== "string" ||
          !expression ||
          !description ||
          selection.fields.some((field) => typeof field !== "string" || field === "*") ||
          (kind === "opaque" && (!issue || !selection.destinations?.length))
        )
          throw new Error(`Invalid text origin ${file}#${owner}.${expression}`);
        const key = JSON.stringify([...edge, selection.fields]);
        if (index.has(key)) throw new Error(`Duplicate text origin ${file}#${owner}.${expression}`);
        index.set(key, { kind, description, issue, destinations: selection.destinations });
        if (kind === "opaque") boundaries.add(JSON.stringify(edge));
      }
    }
  }
  const reached = new Set();
  const resolve = (identity, destination, receivingSite) => {
    const edge = boundary(identity);
    const rule = index.get(JSON.stringify([...edge, identity.fields]));
    if (rule && (!rule.destinations || rule.destinations.includes(destination))) {
      const fields = JSON.stringify(identity.fields);
      if (table.originSites?.[identity.site]?.[fields]?.includes(receivingSite)) {
        reached.add(JSON.stringify([identity.site, fields, receivingSite]));
        return rule;
      }
      // (a declared field whose source or receiving site an edit moved: the entry that pins it again; the
      // entries it replaces are those of its fields the whole run did not reach, `unreached`)
      return {
        kind: "unclassified",
        registered: rule.kind,
        pin: { site: identity.site, fields, receivingSite },
      };
    }
    if (boundaries.has(JSON.stringify(edge))) return { kind: "unclassified" };
  };
  /** The originSites entries of `fields` that no resolve reached, as [site, fields, receiving site]: read after a run. */
  resolve.unreached = (fields) =>
    Object.entries(table.originSites ?? {}).flatMap(([site, byFields]) =>
      (byFields[fields] ?? [])
        .filter((receiving) => !reached.has(JSON.stringify([site, fields, receiving])))
        .map((receiving) => [site, fields, receiving]),
    );
  return resolve;
}
