import ts from "typescript";
import { returning, propertyName, nativeDeclaration, valueDeclaration } from "./trace.mjs";

function nameOf(node) {
  const parent = node.parent;
  const assigned =
    (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
    (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent));
  return propertyName(node.name ?? (assigned ? parent.name : undefined));
}

export function declarationName(node) {
  const names = [];
  for (let parent = node; parent; parent = parent.parent) {
    if (
      parent === node ||
      ts.isFunctionLike(parent) ||
      ts.isVariableDeclaration(parent) ||
      ts.isClassLike(parent) ||
      ts.isPropertyAssignment(parent)
    ) {
      const name = nameOf(parent);
      if (name && names[0] !== name) names.unshift(name);
    }
  }
  return names.join(".");
}

function constructorClass(program, expression) {
  const seen = new Set();
  for (let node = expression; node && !seen.has(node);) {
    seen.add(node);
    const declaration = program.symbol(node)?.valueDeclaration;
    if (declaration && ts.isClassLike(declaration)) return declaration;
    node =
      declaration &&
      ts.isVariableDeclaration(declaration) &&
      declaration.parent.flags & ts.NodeFlags.Const
        ? declaration.initializer
        : undefined;
  }
}

function classMatches(program, expression, anchor) {
  const visited = new Set();
  for (let current = constructorClass(program, expression); current;) {
    if (current === anchor) return true;
    if (visited.has(current)) break;
    if (current.members.some(ts.isConstructorDeclaration)) break;
    visited.add(current);
    const base = current.heritageClauses?.find(
      (clause) => clause.token === ts.SyntaxKind.ExtendsKeyword,
    )?.types[0];
    current = base && constructorClass(program, base.expression);
  }
  return false;
}

export function producerSites(program, table, absentHistoricalSource, problem) {
  const byFile = new Map();
  const identities = [];
  const files = new Map(Array.from(program.documents.values(), (doc) => [doc.file, doc]));
  for (const [file, declarations] of Object.entries(table.calls ?? {})) {
    const ruleDoc = files.get(file);
    for (const [target, rules] of Object.entries(declarations)) {
      for (const rule of rules) {
        const [anchorFile, anchorName] = rule.declaration?.split("#") ?? [];
        const anchorDoc = files.get(anchorFile);
        const anchors = [];
        function find(node) {
          if (
            node.name &&
            !ts.isShorthandPropertyAssignment(node) &&
            declarationName(node) === anchorName &&
            program.symbol(node.name)?.declarations?.includes(node)
          )
            anchors.push(node);
          ts.forEachChild(node, find);
        }
        if (anchorDoc) find(anchorDoc.tree);
        if (!ruleDoc || anchors.length !== 1) {
          if (!ruleDoc && absentHistoricalSource(file)) continue;
          problem(
            file,
            1,
            `${rule.declaration ?? target}.${rule.result ? "result" : `argument[${rule.argument}]`}`,
          );
          continue;
        }
        for (const call of ruleDoc.calls) {
          if (valueDeclaration(program, call.expression) !== anchors[0]) continue;
          record({ ...rule, symbol: target }, rule.result ? call : call.arguments[rule.argument]);
        }
      }
    }
  }
  function record(rule, node) {
    if (!node) return;
    const location = program.location(node);
    if (!location) return;
    if (!byFile.has(location.file)) byFile.set(location.file, []);
    byFile.get(location.file).push({ rule, node });
  }
  for (const rule of table.producers ?? []) {
    const { file, symbol, kind, argument = 0 } = rule;
    const key = `${file}#${symbol}`;
    const anchors = [];
    function find(node) {
      const candidate =
        kind === "constructor"
          ? ts.isClassLike(node)
          : kind === "value"
            ? ts.isVariableDeclaration(node)
            : ts.isFunctionLike(node) && !!node.body && !!nameOf(node);
      if (candidate && declarationName(node) === symbol && program.location(node))
        anchors.push(node);
      ts.forEachChild(node, find);
    }
    const doc = files.get(file);
    if (doc) find(doc.tree);
    if (anchors.length !== 1) {
      if (!anchors.length && absentHistoricalSource(file)) continue;
      problem(
        file,
        1,
        `${key}.${kind === "argument" || kind === "constructor" || kind === "throw" ? `argument[${argument}]` : rule.fields ? JSON.stringify(rule.fields) : kind}`,
      );
      continue;
    }
    const [anchor] = anchors;
    identities.push({
      declaration: key,
      kind,
      position: rule.fields ?? argument,
      component: rule.component,
      destination: rule.destination,
    });
    if (kind === "value") record(rule, anchor.initializer);
    else if (kind === "result") {
      for (const value of returning(anchor.body)) record(rule, value);
    } else if (kind === "argument") {
      for (const node of program.callers.get(anchor) ?? []) {
        if (node.arguments?.[argument]) record(rule, node.arguments[argument]);
      }
    } else if (kind === "throw") {
      for (const node of doc.constructors) {
        if (node.getStart() < anchor.getStart() || node.end > anchor.end) continue;
        const declaration = valueDeclaration(program, node.expression);
        const isNativeError = nativeDeclaration(declaration, "Error");
        const identity =
          declaration && `${program.location(declaration)?.file}#${declarationName(declaration)}`;
        if ((isNativeError || rule.constructors?.includes(identity)) && node.arguments?.[argument])
          record(rule, node.arguments[argument]);
      }
    } else if (kind === "constructor") {
      for (const doc of files.values()) {
        for (const node of doc.constructors) {
          if (classMatches(program, node.expression, anchor) && node.arguments?.[argument])
            record(rule, node.arguments[argument]);
        }
        for (const call of doc.calls) {
          if (call.expression.kind !== ts.SyntaxKind.SuperKeyword) continue;
          let enclosing = call.parent;
          while (enclosing && !ts.isConstructorDeclaration(enclosing)) enclosing = enclosing.parent;
          const base = enclosing?.parent.heritageClauses?.find(
            (clause) => clause.token === ts.SyntaxKind.ExtendsKeyword,
          )?.types[0];
          if (base && classMatches(program, base.expression, anchor) && call.arguments[argument])
            record(rule, call.arguments[argument]);
        }
      }
    }
  }
  return { byFile, identities };
}
