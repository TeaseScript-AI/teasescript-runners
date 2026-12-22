import ts from "typescript";
import { compact, kebab } from "./vue.mjs";

export const ANY_KEY = Symbol("any element");
export const PROPERTY_NAMES = Symbol("property names");
export const TEXT_FIELDS = Symbol("text fields");
const WRAPPERS = new Set([
  ts.SyntaxKind.ParenthesizedExpression,
  ts.SyntaxKind.AsExpression,
  ts.SyntaxKind.SatisfiesExpression,
  ts.SyntaxKind.NonNullExpression,
  ts.SyntaxKind.TypeAssertionExpression,
  ts.SyntaxKind.AwaitExpression,
]);

/** A `__playroomUnwrap` call the template's generated script makes, not the author. */
export function generatedUnwrap(program, node) {
  return (
    ts.isCallExpression(node) &&
    node.expression.getText() === "__playroomUnwrap" &&
    !program.location(node)
  );
}

export function propertyName(node) {
  if (
    node &&
    ts.isComputedPropertyName(node) &&
    (ts.isStringLiteralLike(node.expression) || ts.isNumericLiteral(node.expression))
  )
    return node.expression.text;
  if (
    node &&
    (ts.isIdentifier(node) ||
      ts.isPrivateIdentifier(node) ||
      ts.isStringLiteralLike(node) ||
      ts.isNumericLiteral(node))
  ) {
    return node.text;
  }
}

export function returning(body) {
  if (!body) return [];
  if (!ts.isBlock(body)) return [body];
  const values = [];
  function visit(node) {
    if (ts.isReturnStatement(node) && node.expression) values.push(node.expression);
    if (!ts.isFunctionLike(node)) ts.forEachChild(node, visit);
  }
  visit(body);
  return values;
}

function selection(key) {
  return ts.isStringLiteralLike(key) || ts.isNumericLiteral(key) ? key.text : ANY_KEY;
}

function pattern(node) {
  return (
    node.head.text +
    node.templateSpans
      .map((part) => `{{ ${compact(part.expression.getText())} }}${part.literal.text}`)
      .join("")
  );
}

export function vueImport(program, node) {
  const resolved = valueDeclaration(program, node);
  if (resolved?.getSourceFile().fileName === "/__playroom_vue.d.ts")
    return propertyName(resolved.name);
  const active = new Set();
  for (let value = node; value && !active.has(value);) {
    active.add(value);
    const imported = namedImport(program, value, "vue");
    if (imported) return imported;
    const declaration = program.checker.getSymbolAtLocation(value)?.valueDeclaration;
    value =
      declaration &&
      ts.isVariableDeclaration(declaration) &&
      declaration.parent.flags & ts.NodeFlags.Const
        ? declaration.initializer
        : undefined;
  }
}

export function valueDeclaration(program, expression) {
  const seen = new Set();
  for (let node = expression; node && !seen.has(node);) {
    seen.add(node);
    if (WRAPPERS.has(node.kind)) {
      node = node.expression;
      continue;
    }
    const raw = program.checker.getSymbolAtLocation(node);
    const symbol = raw?.flags & ts.SymbolFlags.Alias ? program.checker.getAliasedSymbol(raw) : raw;
    let declaration = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
    if (declaration && ts.isShorthandPropertyAssignment(declaration))
      declaration =
        program.checker.getShorthandAssignmentValueSymbol(declaration)?.valueDeclaration;
    if (
      !declaration ||
      !ts.isVariableDeclaration(declaration) ||
      !(declaration.parent.flags & ts.NodeFlags.Const) ||
      !declaration.initializer
    )
      return declaration;
    node = declaration.initializer;
    if (!(ts.isIdentifier(node) || ts.isPropertyAccessExpression(node) || WRAPPERS.has(node.kind)))
      return declaration;
  }
}

export function nativeDeclaration(node, name) {
  return (
    node?.getSourceFile().fileName.includes("/typescript/lib/lib.") &&
    propertyName(node.name) === name
  );
}

export function receiverIdentity(program, expression) {
  const members = [];
  let receiver = expression;
  while (ts.isPropertyAccessExpression(receiver)) {
    members.unshift(receiver.name.text);
    receiver = receiver.expression;
  }
  return [valueDeclaration(program, receiver), JSON.stringify(members)];
}

export function namedImport(program, node, module) {
  const raw = program.checker.getSymbolAtLocation(node);
  for (const declaration of raw?.declarations ?? []) {
    if (
      ts.isImportSpecifier(declaration) &&
      declaration.parent.parent.parent.moduleSpecifier.getText().slice(1, -1) === module
    ) {
      return (declaration.propertyName ?? declaration.name).text;
    }
  }
  if (ts.isPropertyAccessExpression(node)) {
    const namespace = program.checker.getSymbolAtLocation(node.expression)?.declarations?.[0];
    if (
      namespace &&
      ts.isNamespaceImport(namespace) &&
      namespace.parent.parent.moduleSpecifier.getText().slice(1, -1) === module
    )
      return node.name.text;
  }
}

export function traceText(
  program,
  node,
  keys,
  sink,
  {
    text: recordText,
    children,
    unknown: recordUnknown,
    props,
    isTextField,
    forwardCalls,
    callerParameters,
    absent: recordAbsent,
  },
) {
  const active = new Map();
  const activeReads = new Map();
  const activeIndexedWrites = new Map();
  const mounts = [];
  let operandDepth = 0;
  let incomplete = 0;
  let outcomes = 0;
  const text = (value, location, node) => {
    outcomes += 1;
    recordText(value, location, node, mounts);
  };
  const absent = (value, location) => {
    outcomes += 1;
    recordAbsent(location, value);
  };
  const unknown = (value, path, location, callback) => {
    outcomes += 1;
    if (!recordUnknown(value, path, location, mounts, operandDepth > 0, callback)) incomplete += 1;
  };
  function walk(value, path, bindings = new Map(), fallback = sink) {
    if (!value) return;
    while (WRAPPERS.has(value.kind)) value = value.expression;
    const location = program.location(value) ?? fallback;
    const previous = active.get(value);
    if (previous !== undefined && path.length >= previous) {
      if (previous === path.length && [...activeIndexedWrites.values()].includes(value))
        absent(value, location);
      else unknown(value, path, location);
      return;
    }
    active.set(value, path.length);
    const before = outcomes;
    try {
      evaluate(value, path, bindings, location);
      if (before === outcomes) unknown(value, path, location);
    } finally {
      if (previous === undefined) active.delete(value);
      else active.set(value, previous);
    }
  }

  function evaluate(value, path, bindings, location) {
    const next = (node, nextPath = path, nextBindings = bindings) =>
      walk(node, nextPath, nextBindings, location);
    function operand(node, selection = [], bindings = undefined) {
      operandDepth += 1;
      try {
        next(node, selection, bindings);
      } finally {
        operandDepth -= 1;
      }
    }
    function composition(nodes, valueText) {
      const before = incomplete;
      for (const node of nodes) operand(node);
      if (before === incomplete) text(valueText, location, value);
    }
    const resolveProps = () => {
      const before = outcomes;
      const resolved = props(value, path, (input, selection, mount) => {
        mounts.push(mount);
        try {
          if (input) next(input, selection);
          else unknown(value, selection, location);
        } finally {
          mounts.pop();
        }
      });
      if (resolved && before === outcomes) absent(value, location);
      return resolved;
    };
    const [key, ...rest] = path;
    if (children && !path.length && ts.isArrayLiteralExpression(value)) {
      if (!value.elements.length) absent(value, location);
      for (const item of value.elements) next(ts.isSpreadElement(item) ? item.expression : item);
      return;
    }
    if (key === "()") {
      if ((ts.isFunctionExpression(value) || ts.isArrowFunction(value)) && value.body) {
        for (const expression of returning(value.body)) next(expression, rest);
      } else {
        unknown(value, path, location);
      }
      return;
    }
    if (
      (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) &&
      ts.isPropertyAssignment(value.parent) &&
      ts.isObjectLiteralExpression(value.parent.parent) &&
      ts.isCallExpression(value.parent.parent.parent) &&
      value.parent.parent.parent.expression.getText() === "withDefaults"
    ) {
      for (const expression of returning(value.body)) next(expression);
      return;
    }
    if (
      value.kind === ts.SyntaxKind.NullKeyword ||
      (ts.isIdentifier(value) &&
        value.text === "undefined" &&
        !program.symbol(value)?.valueDeclaration)
    )
      return absent(value, location);
    if (
      path.length === 0 &&
      !ts.isCallExpression(value) &&
      !ts.isConditionalExpression(value) &&
      program.checker.getTypeAtLocation(value).flags &
        (ts.TypeFlags.NumberLike | ts.TypeFlags.BigIntLike)
    ) {
      const name = ts.isPropertyAccessExpression(value) ? value.name : value;
      const symbol = program.symbol(name);
      const declaration = symbol?.valueDeclaration;
      const initializer = declaration?.initializer;
      if (
        ts.isPropertyAccessExpression(value) &&
        name.text === "length" &&
        declaration?.getSourceFile().fileName.includes("/typescript/lib/lib.")
      ) {
        return text(`{{ ${compact(value.getText())} }}`, location, value);
      }
      if (
        !program.writes.has(symbol) &&
        !program.refWrites.has(symbol) &&
        ((!initializer && !bindings.has(declaration)) ||
          (initializer && ts.isNumericLiteral(initializer)))
      ) {
        return text(`{{ ${compact(value.getText())} }}`, location, value);
      }
    }

    if (ts.isConditionalExpression(value)) {
      next(value.whenTrue);
      next(value.whenFalse);
      return;
    }
    if (ts.isBinaryExpression(value)) {
      switch (value.operatorToken.kind) {
        case ts.SyntaxKind.QuestionQuestionToken:
        case ts.SyntaxKind.QuestionQuestionEqualsToken:
        case ts.SyntaxKind.BarBarToken:
          next(value.left);
          next(value.right);
          return;
        case ts.SyntaxKind.AmpersandAmpersandToken:
          next(value.right);
          return;
        case ts.SyntaxKind.PlusToken:
        case ts.SyntaxKind.PlusEqualsToken:
          if (
            path.length === 0 &&
            (program.checker.getTypeAtLocation(value).flags & ts.TypeFlags.StringLike ||
              [value.left, value.right].some(
                (item) => ts.isStringLiteralLike(item) || ts.isTemplateExpression(item),
              ))
          ) {
            const parts = [];
            function append(node) {
              if (ts.isStringLiteralLike(node)) parts.push(node.text);
              else if (
                ts.isBinaryExpression(node) &&
                node.operatorToken.kind === ts.SyntaxKind.PlusToken &&
                program.checker.getTypeAtLocation(node).flags & ts.TypeFlags.String
              ) {
                append(node.left);
                append(node.right);
              } else parts.push(`{{ ${compact(node.getText())} }}`);
            }
            append(value);
            composition([value.left, value.right], parts.join(""));
            return;
          }
          break;
      }
    }
    if (ts.isPropertyAccessExpression(value) || ts.isElementAccessExpression(value)) {
      const [receiver, suffix] = receiverIdentity(program, value.expression);
      for (const write of program.unresolvedWrites?.get(receiver)?.get(suffix) ?? []) {
        // An unknown key can hit this member. Its value must be checked even
        // when there is no declared property symbol to index the write under.
        if (activeIndexedWrites.has(write)) continue;
        const fallback = value.parent;
        const readsPriorValue =
          ts.isBinaryExpression(fallback) &&
          fallback.left === value &&
          [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(
            fallback.operatorToken.kind,
          );
        activeIndexedWrites.set(write, readsPriorValue ? fallback : undefined);
        try {
          next(write.right);
        } finally {
          activeIndexedWrites.delete(write);
        }
      }
      const element = ts.isElementAccessExpression(value);
      const members = !element ? [value.name.text] : keysOf(value.argumentExpression, bindings);
      if (!members.length) {
        unknown(value, path, location);
        return;
      }
      const owner =
        ts.isPropertyAccessExpression(value.expression) &&
        value.expression.expression.kind === ts.SyntaxKind.ThisKeyword;
      const symbol = ts.isPropertyAccessExpression(value) ? program.symbol(value.name) : undefined;
      if (!owner && value.expression.kind !== ts.SyntaxKind.ThisKeyword) {
        for (const member of members) {
          if (typeof member !== "string") continue;
          const field =
            symbol ?? program.checker.getTypeAtLocation(value.expression).getProperty(member);
          for (const write of program.writes.get(field) ?? []) next(write);
        }
      }
      if (owner || value.expression.kind === ts.SyntaxKind.ThisKeyword) {
        const declaration = symbol?.valueDeclaration;
        if (declaration && (declaration.initializer || program.writes.has(symbol))) {
          next(declaration.initializer);
          for (const write of program.writes.get(symbol) ?? []) next(write);
          return;
        }
      }
      for (const member of members) next(value.expression, [member, ...path]);
      return;
    }
    if (ts.isObjectLiteralExpression(value) && path.length) {
      const before = outcomes;
      for (const property of [...value.properties].reverse()) {
        if (ts.isSpreadAssignment(property)) {
          next(property.expression);
          if (typeof key === "string" && definiteKeys(program, property.expression).includes(key))
            break;
        } else {
          const names =
            property.name && ts.isComputedPropertyName(property.name)
              ? keyAlternatives(program, property.name.expression)
              : [propertyName(property.name)];
          if (!names.length || names.includes(undefined)) {
            unknown(property, path, location);
            continue;
          }
          if (key === PROPERTY_NAMES) {
            for (const name of names)
              text(name, program.location(property.name) ?? location, property.name);
            continue;
          }
          if (
            key !== ANY_KEY &&
            !names.includes(key) &&
            (key !== TEXT_FIELDS || !names.some(isTextField))
          )
            continue;
          if (ts.isPropertyAssignment(property)) next(property.initializer, rest);
          if (ts.isShorthandPropertyAssignment(property)) {
            const symbol = program.checker.getShorthandAssignmentValueSymbol(property);
            if (!readSymbol(symbol, property.name, rest, bindings, location))
              unknown(property.name, rest, location);
          }
          if (ts.isGetAccessorDeclaration(property)) {
            for (const result of returning(property.body)) next(result, rest);
          } else if (
            !ts.isPropertyAssignment(property) &&
            !ts.isShorthandPropertyAssignment(property)
          ) {
            unknown(property, rest, program.location(property) ?? location);
          }
          if (key !== ANY_KEY && key !== TEXT_FIELDS && names.length === 1) break;
        }
      }
      if (before === outcomes) absent(value, location);
      return;
    }
    if (path.length && (ts.isStringLiteralLike(value) || ts.isNumericLiteral(value)))
      return absent(value, location);
    if (key === "length" && ts.isArrayLiteralExpression(value)) {
      return text(`{{ ${compact(value.getText())}.length }}`, location, value);
    }
    if (ts.isArrayLiteralExpression(value) && path.length) {
      const before = outcomes;
      let index = typeof key === "string" && /^\d+$/u.test(key) ? Number(key) : undefined;
      let any = key === ANY_KEY;
      for (const item of value.elements) {
        if (ts.isSpreadElement(item)) {
          if (any) next(item.expression, [ANY_KEY, ...rest]);
          else if (index !== undefined) {
            const length = arrayLength(program, item.expression);
            if (length === undefined) {
              next(item.expression, [ANY_KEY, ...rest]);
              any = true;
            } else if (index < length) {
              next(item.expression, [String(index), ...rest]);
              break;
            } else index -= length;
          }
        } else if (any || index === 0) {
          if (ts.isOmittedExpression(item)) absent(item, program.location(item) ?? location);
          else next(item, rest);
          if (!any) break;
        } else if (index !== undefined) index -= 1;
      }
      if (before === outcomes) absent(value, location);
      return;
    }
    if (
      ts.isNewExpression(value) &&
      key === ANY_KEY &&
      nativeDeclaration(valueDeclaration(program, value.expression), "Map")
    ) {
      if (value.arguments?.[0]) next(value.arguments[0]);
      else absent(value, location);
      return;
    }
    if (
      ts.isNewExpression(value) &&
      key === "size" &&
      path.length === 1 &&
      ["Set", "Map"].some((name) =>
        nativeDeclaration(valueDeclaration(program, value.expression), name),
      )
    ) {
      return text(`{{ ${compact(value.getText())}.size }}`, location, value);
    }
    if (ts.isIdentifier(value)) {
      if (readSymbol(program.symbol(value), value, path, bindings, location)) return;
      const document = program.documents.get(value.getSourceFile().fileName.slice(1));
      if (document?.props && !program.symbol(value) && document.propNames.has(kebab(value.text))) {
        return next(document.props, [value.text, ...path]);
      }
      if (value.text === "$attrs" && !program.symbol(value) && resolveProps()) return;
    }
    if (ts.isCallExpression(value)) {
      const name = ts.isIdentifier(value.expression) && value.expression.text;
      const fromVue = vueImport(program, value.expression);
      if (children && ["h", "createVNode"].includes(fromVue)) return absent(value, location);
      if (name === "__playroomUnwrap" && !program.location(value)) return next(value.arguments[0]);
      if (name === "__playroomScopedSlot" && !program.location(value) && resolveProps()) return;
      if (
        (ts.isArrowFunction(value.expression) ||
          ts.isFunctionExpression(value.expression) ||
          ts.isParenthesizedExpression(value.expression)) &&
        ts.isFunctionLike(value.expression.expression ?? value.expression)
      ) {
        const fn = value.expression.expression ?? value.expression;
        const called = bindArguments(
          fn.parameters,
          value.arguments.map((value) => ({ value, path: [] })),
          bindings,
        );
        for (const result of returning(fn.body)) next(result, path, called);
        return;
      }
      const declaration = program.checker.getResolvedSignature(value)?.declaration;
      const standardLibrary = declaration
        ?.getSourceFile()
        .fileName.includes("/typescript/lib/lib.");
      const operation = propertyName(declaration?.name);
      const container = propertyName(declaration?.parent?.name);
      const targetDeclaration = valueDeclaration(program, value.expression);
      const objectMethod =
        declaration &&
        ts.isInterfaceDeclaration(declaration.parent) &&
        declaration.parent.name.text === "ObjectConstructor";
      if (objectMethod && nativeDeclaration(declaration, "freeze")) return next(value.arguments[0]);
      if (
        objectMethod &&
        nativeDeclaration(declaration, "keys") &&
        key === ANY_KEY &&
        path.length === 1
      ) {
        return next(value.arguments[0], [PROPERTY_NAMES]);
      }
      if (
        standardLibrary &&
        container === "JSON" &&
        operation === "stringify" &&
        !path.length &&
        value.arguments[0]
      ) {
        composition([value.arguments[0]], `{{ ${compact(value.getText())} }}`);
        return;
      }
      const declaredIn = declaration && program.location(declaration);
      if (standardLibrary && container === "PromiseConstructor" && operation === "reject")
        return absent(value, location);
      if (standardLibrary && container === "PromiseConstructor" && operation === "resolve")
        return value.arguments[0] ? next(value.arguments[0]) : absent(value, location);
      if (
        !path.length &&
        ((standardLibrary &&
          container === "Math" &&
          ["max", "min", "abs", "round", "floor", "ceil", "trunc"].includes(operation)) ||
          (standardLibrary &&
            container === "NumberConstructor" &&
            ["parseInt", "parseFloat"].includes(operation)) ||
          ["Number", "BigInt", "parseInt", "parseFloat"].some((name) =>
            nativeDeclaration(targetDeclaration, name),
          ))
      ) {
        return text(`{{ ${compact(value.getText())} }}`, location, value);
      }
      if (declaredIn && forwardCalls[declaredIn.file]?.includes(propertyName(declaration.name))) {
        return next(value.arguments[0]);
      }
      if (
        declaration?.getSourceFile().fileName === "/__playroom_vue.d.ts" &&
        propertyName(declaration.name) === "run" &&
        propertyName(declaration.parent.name) === "EffectScope"
      ) {
        const callback = value.arguments[0];
        if (callback && (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) {
          for (const expression of returning(callback.body)) next(expression);
          return;
        }
      }
      if (
        name === "defineModel" &&
        !path.length &&
        value.typeArguments?.[0]?.kind === ts.SyntaxKind.NumberKeyword
      ) {
        return text(`{{ ${compact(value.getText())} }}`, location, value);
      }
      if (
        ["useForwardProps", "useForwardPropsEmits"].includes(
          namedImport(program, value.expression, "reka-ui"),
        ) ||
        namedImport(program, value.expression, "@vueuse/core") === "reactiveOmit"
      ) {
        return next(value.arguments[0]);
      }
      if (name === "defineProps" || name === "withDefaults") {
        if (name === "withDefaults") next(value.arguments[1]);
        if (resolveProps()) return;
        if (name === "withDefaults") return next(value.arguments[0]);
      }
      if (
        ts.isPropertyAccessExpression(value.expression) &&
        value.expression.name.text === "catch" &&
        declaration?.getSourceFile().fileName.includes("/typescript/lib/lib.")
      ) {
        const receiver = value.expression.expression;
        const callback = value.arguments[0];
        next(receiver);
        if (callback && (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) {
          for (const result of returning(callback.body)) next(result);
        } else unknown(value, path, location);
        return;
      }
      if (["computed", "ref", "shallowRef", "reactive", "readonly"].includes(fromVue)) {
        const argument = value.arguments[0];
        const refPath =
          key === "value" && !["reactive", "readonly"].includes(fromVue) ? rest : path;
        if (
          argument &&
          fromVue === "computed" &&
          (ts.isArrowFunction(argument) || ts.isFunctionExpression(argument))
        ) {
          for (const expression of returning(argument.body)) next(expression, refPath);
          return;
        }
        if (fromVue !== "computed")
          return argument ? next(argument, refPath) : absent(value, location);
      }
      if (ts.isPropertyAccessExpression(value.expression)) {
        const method = value.expression.name.text;
        const receiver = value.expression.expression;
        const receiverType = program.checker.getTypeAtLocation(receiver);
        const arrayType = program.checker.getNonNullableType(receiverType);
        const array =
          program.checker.isArrayType(arrayType) ||
          program.checker.isTupleType(arrayType) ||
          arrayType.flags & ts.TypeFlags.Any;
        if (standardLibrary && !path.length && ["charCodeAt", "codePointAt"].includes(method))
          return text(`{{ ${compact(value.getText())} }}`, location, value);
        if (standardLibrary && method === "flatMap" && key === "length" && rest.length === 0)
          return text(`{{ ${compact(value.getText())}.length }}`, location, value);
        if (
          standardLibrary &&
          array &&
          !path.length &&
          ["reduce", "reduceRight"].includes(method)
        ) {
          const [callback, initial] = value.arguments;
          if (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) {
            const first = initial
              ? { value: initial, path: [] }
              : { value: receiver, path: [ANY_KEY] };
            const reduced = bindArguments(
              callback.parameters,
              [first, { value: receiver, path: [ANY_KEY] }],
              bindings,
            );
            operand(first.value, first.path);
            for (const result of returning(callback.body)) operand(result, [], reduced);
            return;
          }
        }
        if (
          standardLibrary &&
          array &&
          ["filter", "slice", "sort", "toSorted", "reverse", "toReversed"].includes(method) &&
          path.length > 0
        )
          return next(receiver);
        if (standardLibrary && array && method === "pop") {
          const symbol = program.symbol(receiver);
          const seed = symbol?.valueDeclaration?.initializer;
          if (seed && ts.isArrayLiteralExpression(seed)) {
            const writes = [...seed.elements, ...(program.appended.get(symbol) ?? [])];
            for (const item of writes) {
              const produced = authoredField(program, item, path);
              if (produced) next(produced, []);
            }
          }
          unknown(value, path, location);
          return;
        }
        if (standardLibrary && array && method === "at" && value.arguments[0]) {
          const index = value.arguments[0];
          return next(receiver, [
            ts.isPrefixUnaryExpression(index) ? ANY_KEY : selection(index),
            ...path,
          ]);
        }
        if (standardLibrary && array && method === "find")
          return next(receiver, [ANY_KEY, ...path]);
        if (standardLibrary && array && method === "join" && !path.length) {
          const before = incomplete;
          operand(receiver, [ANY_KEY]);
          operand(value.arguments[0]);
          if (before === incomplete) text(`{{ ${compact(value.getText())} }}`, location, value);
          return;
        }
        if (standardLibrary && array && method === "map" && key === "length")
          return next(receiver, path);
        if (
          standardLibrary &&
          array &&
          method === "map" &&
          (key === ANY_KEY || (typeof key === "string" && /^\d+$/u.test(key))) &&
          value.arguments[0]
        ) {
          const selector = value.arguments[0];
          const callback =
            ts.isArrowFunction(selector) || ts.isFunctionExpression(selector)
              ? selector
              : program.symbol(selector)?.valueDeclaration;
          if (callback && ts.isFunctionLike(callback) && callback.body) {
            const mapped = bindArguments(
              callback.parameters,
              [{ value: receiver, path: [key] }],
              bindings,
            );
            for (const result of returning(callback.body)) next(result, rest, mapped);
            return;
          }
        }
        const nativeString =
          standardLibrary && ["String", "Number", "BigInt", "Date", "Object"].includes(container);
        if (
          standardLibrary &&
          method === "split" &&
          (key === ANY_KEY || (typeof key === "string" && /^\d+$/u.test(key))) &&
          rest.length === 0
        )
          return next(receiver, []);
        if (
          standardLibrary &&
          method === "matchAll" &&
          key === ANY_KEY &&
          rest[0] === "0" &&
          rest.length === 1
        )
          return next(receiver, []);
        if (
          standardLibrary &&
          method === "toISOString" &&
          !path.length &&
          ts.isNewExpression(receiver) &&
          nativeDeclaration(valueDeclaration(program, receiver.expression), "Date")
        ) {
          composition(receiver.arguments ?? [], `{{ ${compact(value.getText())} }}`);
          return;
        }
        if (
          nativeString &&
          !path.length &&
          [
            "trim",
            "trimStart",
            "trimEnd",
            "slice",
            "toUpperCase",
            "toLowerCase",
            "charAt",
            "padStart",
            "padEnd",
            "replace",
            "replaceAll",
          ].includes(method)
        ) {
          const before = incomplete;
          operand(receiver);
          if (["padStart", "padEnd", "replace", "replaceAll"].includes(method)) {
            const replacement = value.arguments[1];
            if (
              replacement &&
              (ts.isArrowFunction(replacement) || ts.isFunctionExpression(replacement))
            ) {
              const arguments_ = [{ value: receiver, path: [] }];
              const called = bindArguments(replacement.parameters, arguments_, bindings);
              for (const result of returning(replacement.body)) operand(result, [], called);
            } else operand(replacement);
          }
          if (before === incomplete) text(`{{ ${compact(value.getText())} }}`, location, value);
          return;
        }
        if (
          nativeString &&
          !path.length &&
          ["toFixed", "toPrecision", "toISOString", "toString"].includes(method)
        ) {
          composition([receiver, ...value.arguments], `{{ ${compact(value.getText())} }}`);
          return;
        }
      }
      if (!path.length && nativeDeclaration(targetDeclaration, "String")) {
        composition(value.arguments, `{{ ${compact(value.getText())} }}`);
        return;
      }
      if (ts.isElementAccessExpression(value.expression)) {
        const member = keysOf(value.expression.argumentExpression, bindings);
        const target = value.expression.expression;
        let object =
          ts.isIdentifier(target) && program.symbol(target)?.valueDeclaration?.initializer;
        while (object && WRAPPERS.has(object.kind)) object = object.expression;
        if (member.length && object) {
          for (const key of member) {
            const property = program.checker.getTypeAtLocation(object).getProperty(String(key));
            const fn = property?.valueDeclaration?.initializer;
            if (!fn?.body) unknown(value, path, location);
            else {
              const called = bindArguments(
                fn.parameters,
                value.arguments.map((value) => ({ value, path: [] })),
                bindings,
              );
              for (const result of returning(fn.body)) next(result, path, called);
            }
          }
          return;
        }
      }
      if (declaration?.body && declaredIn) {
        const called = bindArguments(
          declaration.parameters,
          value.arguments.map((value) => ({ value, path: [] })),
          bindings,
        );
        for (const result of returning(declaration.body)) next(result, path, called);
        return;
      }
      const target =
        ts.isIdentifier(value.expression) && program.symbol(value.expression)?.valueDeclaration;
      if ((target && ts.isParameter(target)) || ts.isPropertyAccessExpression(value.expression)) {
        const callback = boundFunction(value.expression, bindings);
        if (callback) {
          const called = bindArguments(
            callback.fn.parameters,
            value.arguments.map((value) => ({ value, path: [], bindings })),
            callback.bindings,
          );
          for (const result of returning(callback.fn.body)) next(result, path, called);
          return;
        }
        const receiver = ts.isPropertyAccessExpression(value.expression)
          ? valueDeclaration(program, value.expression.expression)
          : target;
        const input = bindings.get(receiver);
        if (input?.value) {
          unknown(value, path, location, input);
          return;
        }
      }
      if (
        target &&
        ts.isVariableDeclaration(target) &&
        target.initializer &&
        ts.isCallExpression(target.initializer)
      ) {
        const factory = program.checker.getResolvedSignature(target.initializer)?.declaration;
        if (factory?.body && program.location(factory)) {
          const returns = returning(factory.body);
          if (
            returns.length &&
            returns.every((fn) => ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))
          ) {
            const captured = bindArguments(
              factory.parameters,
              target.initializer.arguments.map((value) => ({ value, path: [] })),
              bindings,
            );
            for (const fn of returns) {
              const called = bindArguments(
                fn.parameters,
                value.arguments.map((value) => ({ value, path: [] })),
                captured,
              );
              for (const result of returning(fn.body)) next(result, path, called);
            }
            return;
          }
        }
      }
    }
    if (path.length === 0) {
      if (ts.isStringLiteralLike(value)) return text(value.text, location, value);
      if (ts.isTemplateExpression(value)) {
        if (
          value.head.text === "" &&
          value.templateSpans.length === 1 &&
          value.templateSpans[0].literal.text === ""
        )
          return next(value.templateSpans[0].expression);
        for (const fragment of [value.head, ...value.templateSpans.map((part) => part.literal)])
          text(fragment.text, program.location(fragment) ?? location, fragment);
        composition(
          value.templateSpans.map((part) => part.expression),
          pattern(value),
        );
        return;
      }
      const type = program.checker.getTypeAtLocation(value);
      if (
        ts.isNumericLiteral(value) ||
        (!ts.isCallExpression(value) &&
          (type.flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.BigIntLike)) !== 0)
      ) {
        return text(`{{ ${compact(value.getText())} }}`, location, value);
      }
      if (
        [
          ts.SyntaxKind.TrueKeyword,
          ts.SyntaxKind.FalseKeyword,
          ts.SyntaxKind.VoidExpression,
        ].includes(value.kind)
      )
        return absent(value, location);
    }
    unknown(value, path, location);
  }

  function readSymbol(symbol, value, path, bindings, location) {
    const declaration = symbol?.valueDeclaration;
    if (!declaration) return false;
    if (ts.isBindingElement(declaration)) {
      const parent = declaration.parent.parent;
      const key = ts.isArrayBindingPattern(declaration.parent)
        ? String(declaration.parent.elements.indexOf(declaration))
        : propertyName(declaration.propertyName ?? declaration.name);
      const selection = [key ?? ANY_KEY, ...path];
      walk(declaration.initializer, path, bindings, location);
      if (ts.isParameter(parent)) {
        return readParameter(parent, selection, bindings, location);
      }
      if (parent.initializer) {
        walk(parent.initializer, selection, bindings, location);
        return true;
      }
      if (ts.isVariableDeclaration(parent) && ts.isForOfStatement(parent.parent.parent)) {
        walk(parent.parent.parent.expression, [ANY_KEY, ...selection], bindings, location);
        return true;
      }
      return false;
    }
    if (ts.isParameter(declaration)) return readParameter(declaration, path, bindings, location);
    if (!ts.isVariableDeclaration(declaration)) return false;
    const loop = declaration.parent.parent;
    if (ts.isForOfStatement(loop)) {
      walk(loop.expression, [ANY_KEY, ...path], bindings, location);
      return true;
    }
    const writes = program.writes.get(symbol) ?? [];
    if (path[0] === ANY_KEY) {
      for (const item of program.appended.get(symbol) ?? []) {
        if (ts.isSpreadElement(item)) walk(item.expression, path, bindings, location);
        else walk(item, path.slice(1), bindings, location);
      }
    }
    const refWrites = program.refWrites.get(symbol) ?? [];
    if (!declaration.initializer && writes.length === 0 && refWrites.length === 0) return false;
    const selection = activeReads.get(symbol);
    if (
      selection?.some(
        (part) => part.length === path.length && part.every((key, index) => key === path[index]),
      )
    ) {
      unknown(declaration.name, path, program.location(declaration.name) ?? location);
      return true;
    }
    if (!selection) activeReads.set(symbol, [path]);
    else selection.push(path);
    try {
      walk(declaration.initializer, path, bindings, location);
      for (const write of writes) walk(write, path, bindings, location);
      for (const write of refWrites) {
        walk(write, path[0] === "value" ? path.slice(1) : path, bindings, location);
      }
    } finally {
      if (!selection) activeReads.delete(symbol);
      else selection.pop();
    }
    return true;
  }

  function readParameter(parameter, path, bindings, location) {
    const input = bindings.get(parameter);
    if (input) {
      if (parameter.initializer && !input.path.length) {
        const value = input.value;
        const type = program.checker.getTypeAtLocation(value);
        if (
          (type.isUnion() ? type.types : [type]).some(
            (part) =>
              part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Any | ts.TypeFlags.Unknown),
          )
        )
          walk(parameter.initializer, path, bindings, location);
      }
      walk(input.value, [...input.path, ...path], input.bindings, location);
      return true;
    }
    if (parameter.initializer) {
      walk(parameter.initializer, path, bindings, location);
      return true;
    }
    const fn = parameter.parent;
    const index = fn.parameters.indexOf(parameter);
    const callers =
      callerParameters &&
      !fn.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
        ? (program.callers.get(fn) ?? [])
        : [];
    if (callers.length) {
      for (const call of callers) walk(call.arguments?.[index], path, bindings, location);
      return true;
    }
    return false;
  }

  function keysOf(node, bindings) {
    const declaration = ts.isIdentifier(node) && program.symbol(node)?.valueDeclaration;
    const bound = declaration && bindings.get(declaration);
    if (bound && !bound.path.length) return keysOf(bound.value, bound.bindings);
    return keyAlternatives(program, node);
  }

  function boundFunction(node, context, seen = new Set()) {
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
      const owner = program.symbol(node.expression)?.valueDeclaration;
      const input = context.get(owner);
      const object = input?.value ?? owner?.initializer;
      if (object && ts.isObjectLiteralExpression(object) && !input?.path.length) {
        const field = object.properties.find((part) => propertyName(part.name) === node.name.text);
        if (field && ts.isPropertyAssignment(field))
          return boundFunction(field.initializer, input?.bindings ?? context, seen);
        if (field && ts.isMethodDeclaration(field) && field.body)
          return { fn: field, bindings: input?.bindings ?? context };
      }
    }
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node))
      return { fn: node, bindings: context };
    const declaration = ts.isIdentifier(node) && program.symbol(node)?.valueDeclaration;
    if (!declaration || seen.has(declaration)) return;
    seen.add(declaration);
    if (ts.isFunctionDeclaration(declaration) && declaration.body)
      return { fn: declaration, bindings: context };
    const input = context.get(declaration);
    if (input?.value && !input.path.length) return boundFunction(input.value, input.bindings, seen);
  }

  walk(node, keys);
}

export function keyAlternatives(program, node, active = new Set(), bound = new Map()) {
  if (!node || active.has(node)) return [];
  const nested = new Set(active).add(node);
  const keysFor = (value) => keyAlternatives(program, value, nested, bound);
  if (WRAPPERS.has(node.kind)) return keysFor(node.expression);
  if (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node)) return [node.text];
  const type = program.checker.getTypeAtLocation(node);
  if (type.flags & ts.TypeFlags.Number && !ts.isConditionalExpression(node)) return [ANY_KEY];
  if (ts.isConditionalExpression(node)) {
    const yes = keysFor(node.whenTrue);
    const no = keysFor(node.whenFalse);
    return yes.length && no.length ? [...new Set([...yes, ...no])] : [];
  }
  if (generatedUnwrap(program, node)) {
    const keys = keysFor(node.arguments[0]);
    if (keys.length) return keys;
    const declaration = program.symbol(node.arguments[0])?.valueDeclaration;
    if (
      declaration?.initializer &&
      (ts.isAsExpression(declaration.initializer) ||
        ts.isTypeAssertionExpression(declaration.initializer))
    )
      return [];
  }
  if (ts.isCallExpression(node) && program.location(node)) {
    const fn = program.checker.getResolvedSignature(node)?.declaration;
    if (!fn?.body || !program.location(fn)) return [];
    const parameters = new Map(bound);
    for (const [index, parameter] of fn.parameters.entries())
      parameters.set(parameter, keysFor(node.arguments[index] ?? parameter.initializer));
    const alternatives = returning(fn.body).map((value) =>
      keyAlternatives(program, value, nested, parameters),
    );
    return alternatives.length && alternatives.every((keys) => keys.length)
      ? [...new Set(alternatives.flat())]
      : [];
  }
  if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) {
    const symbol = program.symbol(ts.isIdentifier(node) ? node : node.name);
    const declaration = symbol?.valueDeclaration;
    if (bound.has(declaration)) return bound.get(declaration);
    if (
      declaration?.initializer &&
      (ts.isVariableDeclaration(declaration) || ts.isPropertyAssignment(declaration))
    ) {
      const inputs = [declaration.initializer, ...(program.writes?.get(symbol) ?? [])];
      const alternatives = inputs.map(keysFor);
      if (alternatives.every((keys) => keys.length)) return [...new Set(alternatives.flat())];
      return [];
    }
  }
  const alternatives = type.isUnion() ? type.types : [type];
  if (alternatives.every((item) => item.isStringLiteral() || item.isNumberLiteral()))
    return [...new Set(alternatives.map((item) => String(item.value)))];
  return type.flags & ts.TypeFlags.NumberLike ? [ANY_KEY] : [];
}

export function definiteKeys(program, node, active = new Set()) {
  if (!node || active.has(node)) return [];
  active.add(node);
  let keys = [];
  if (WRAPPERS.has(node.kind)) {
    keys = definiteKeys(program, node.expression, active);
  } else if (ts.isObjectLiteralExpression(node)) {
    for (const property of node.properties) {
      if (ts.isSpreadAssignment(property)) {
        keys.push(...definiteKeys(program, property.expression, active));
      } else if (property.name && ts.isComputedPropertyName(property.name)) {
        const names = keyAlternatives(program, property.name.expression);
        if (names.length === 1 && typeof names[0] === "string") keys.push(names[0]);
      } else {
        const name = propertyName(property.name);
        if (name !== undefined) keys.push(name);
      }
    }
  } else if (ts.isConditionalExpression(node)) {
    const yes = definiteKeys(program, node.whenTrue, active);
    const no = definiteKeys(program, node.whenFalse, active);
    keys = yes.filter((key) => no.includes(key));
  } else if (generatedUnwrap(program, node)) {
    keys = definiteKeys(program, node.arguments[0], active);
  } else if (ts.isIdentifier(node)) {
    const symbol = program.symbol(node);
    const declaration = symbol?.valueDeclaration;
    if (
      declaration &&
      ts.isVariableDeclaration(declaration) &&
      !program.writes.has(symbol) &&
      declaration.parent.flags & ts.NodeFlags.Const
    ) {
      keys = definiteKeys(program, declaration.initializer, active);
    }
  }
  active.delete(node);
  return keys;
}

function bindArguments(parameters, arguments_, bindings) {
  const next = new Map(bindings);
  for (const [index, parameter] of parameters.entries()) {
    const argument = arguments_[index];
    if (argument) next.set(parameter, { bindings, ...argument });
  }
  return next;
}

function arrayLength(program, value, seen = new Set()) {
  if (!value) return;
  while (WRAPPERS.has(value.kind)) value = value.expression;
  if (seen.has(value)) return;
  const nested = new Set(seen).add(value);
  if (ts.isArrayLiteralExpression(value)) {
    let length = 0;
    for (const element of value.elements) {
      const increment = ts.isSpreadElement(element)
        ? arrayLength(program, element.expression, nested)
        : 1;
      if (increment === undefined) return;
      length += increment;
    }
    return length;
  }
  if (ts.isIdentifier(value)) {
    const symbol = program.symbol(value);
    const declaration = symbol?.valueDeclaration;
    if (
      declaration &&
      ts.isVariableDeclaration(declaration) &&
      declaration.parent.flags & ts.NodeFlags.Const &&
      !program.writes.has(symbol) &&
      !program.appended.has(symbol)
    )
      return arrayLength(program, declaration.initializer, nested);
  }
}

function authoredField(program, value, path, seen = new Set(), bindings = new Map()) {
  while (WRAPPERS.has(value.kind)) value = value.expression;
  if (seen.has(value)) return;
  seen.add(value);
  if (ts.isIdentifier(value)) {
    const declaration = program.symbol(value)?.valueDeclaration;
    const bound = bindings.get(declaration);
    if (bound) return authoredField(program, bound, path, seen, bindings);
    if (
      declaration &&
      ts.isVariableDeclaration(declaration) &&
      declaration.parent.flags & ts.NodeFlags.Const &&
      declaration.initializer
    )
      return authoredField(program, declaration.initializer, path, seen, bindings);
  }
  if (path.length) {
    const [key, ...rest] = path;
    if (!ts.isObjectLiteralExpression(value) || typeof key !== "string") return;
    const property = value.properties.findLast(
      (field) => ts.isSpreadAssignment(field) || propertyName(field.name) === key,
    );
    if (!property) return;
    if (ts.isPropertyAssignment(property))
      return authoredField(program, property.initializer, rest, seen, bindings);
    if (ts.isShorthandPropertyAssignment(property)) {
      const declaration =
        program.checker.getShorthandAssignmentValueSymbol(property)?.valueDeclaration;
      if (declaration?.initializer)
        return authoredField(program, declaration.initializer, rest, seen, bindings);
    }
    return;
  }
  if (
    ts.isStringLiteralLike(value) ||
    ts.isTemplateExpression(value) ||
    ts.isConditionalExpression(value) ||
    ts.isBinaryExpression(value)
  )
    return value;
  if (ts.isCallExpression(value)) {
    const fn = program.checker.getResolvedSignature(value)?.declaration;
    if (fn?.body && program.location(fn)) {
      const called = new Map(bindings);
      for (const [index, parameter] of fn.parameters.entries())
        called.set(parameter, value.arguments[index] ?? parameter.initializer);
      if (
        returning(fn.body).some((result) =>
          authoredField(program, result, [], new Set(seen), called),
        )
      )
        return value;
    }
  }
}
