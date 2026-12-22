import ts from "typescript";
import { generatedUnwrap, keyAlternatives, namedImport, propertyName } from "./trace.mjs";
import { kebab } from "./vue.mjs";

export const VUE_CONTROL_PROPS = new Set(["class", "style", "key", "ref", "is"]);

export function possibleKeys(program, node, active = new Set()) {
  if (!node || active.has(node)) return;
  active.add(node);
  let keys;
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    keys = possibleKeys(program, node.expression, active);
  } else if (ts.isConditionalExpression(node)) {
    const yes = possibleKeys(program, node.whenTrue, active);
    const no = possibleKeys(program, node.whenFalse, active);
    if (yes && no) keys = [...yes, ...no];
  } else if (ts.isObjectLiteralExpression(node)) {
    keys = [];
    for (const property of node.properties) {
      const members = ts.isSpreadAssignment(property)
        ? possibleKeys(program, property.expression, active)
        : property.name && ts.isComputedPropertyName(property.name)
          ? keyAlternatives(program, property.name.expression)
          : [propertyName(property.name)];
      if (!members || !members.every((key) => typeof key === "string")) {
        keys = undefined;
        break;
      }
      keys.push(...members);
    }
  } else if (ts.isIdentifier(node)) {
    const symbol = program.symbol(node);
    const declaration = symbol?.valueDeclaration;
    const writes = [
      ...(declaration?.initializer ? [declaration.initializer] : []),
      ...(program.writes.get(symbol) ?? []),
    ];
    if (writes.length) {
      const inputs = writes.map((input) => possibleKeys(program, input, active));
      if (inputs.every(Boolean)) keys = inputs.flat();
    }
    if (node.text === "$attrs" && !declaration) {
      const file = program.location(node)?.file;
      const inputs = program.inputs.get(file);
      if (inputs) {
        const values = inputs.map((input) => inputKeys(program, input, active));
        const owner = program.documents.get(node.getSourceFile().fileName.slice(1));
        if (values.every(Boolean))
          keys = values.flat().filter((key) => !owner.propNames?.has(kebab(key)));
      }
    }
  } else if (ts.isCallExpression(node)) {
    const name = node.expression.getText();
    const reka = namedImport(program, node.expression, "reka-ui");
    const omit = namedImport(program, node.expression, "@vueuse/core") === "reactiveOmit";
    if (
      ["useForwardProps", "useForwardPropsEmits"].includes(reka) ||
      omit ||
      name === "__playroomUnwrap"
    ) {
      keys = possibleKeys(program, node.arguments[0], active);
      if (keys && omit) {
        const omitted = node.arguments
          .slice(1)
          .map((value) => (ts.isStringLiteralLike(value) ? value.text : undefined));
        keys = omitted.includes(undefined)
          ? undefined
          : keys.filter((key) => !omitted.includes(key));
      }
    } else if (name === "defineProps" || name === "withDefaults") {
      const inputs = program.inputs.get(program.location(node)?.file) ?? [];
      const actual = inputs.map((input) => inputKeys(program, input, active));
      const defaults =
        name === "withDefaults" ? possibleKeys(program, node.arguments[1], active) : [];
      if (defaults && actual.every(Boolean)) keys = [...defaults, ...actual.flat()];
    }
  }
  active.delete(node);
  return keys && [...new Set(keys)];
}

export function inputKeys(program, input, active) {
  if (input.argument) {
    const keys = keyAlternatives(program, input.document.expressions.get(input.argument.start));
    return keys.length && keys.every((key) => typeof key === "string") ? keys : undefined;
  }
  return input.name
    ? [input.name]
    : possibleKeys(
        program,
        input.value ?? input.document.expressions.get(input.part.start),
        active,
      );
}

export function classifyProp(table, target, key) {
  const name = kebab(key);
  if (VUE_CONTROL_PROPS.has(name) || name.startsWith("data-") || /^on[A-Z]/u.test(key))
    return "control";
  if (table.attributes.includes(name)) return "text";
  const roles = table.propRoles?.[target] ?? {};
  return (
    Object.keys(roles).find((role) => roles[role].includes(name)) ??
    (!table.propRoles && table.props.includes(name) ? "text" : undefined)
  );
}

export function knownNonText(program, node, active = new Set()) {
  for (
    ;
    node &&
    (ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isSatisfiesExpression(node) ||
      ts.isNonNullExpression(node));
    node = node.expression
  ) {}
  if (!node) return false;
  if (generatedUnwrap(program, node)) {
    return knownNonText(program, node.arguments[0], active);
  }
  if (
    ts.isObjectLiteralExpression(node) ||
    ts.isArrayLiteralExpression(node) ||
    ts.isFunctionLike(node)
  )
    return true;
  const symbol = program.symbol(ts.isPropertyAccessExpression(node) ? node.name : node);
  const declaration = symbol?.valueDeclaration;
  const writes = [
    ...(declaration?.initializer ? [declaration.initializer] : []),
    ...(program.writes.get(symbol) ?? []),
  ];
  if (writes.length) {
    if (active.has(symbol)) return false;
    active.add(symbol);
    const known = writes.every((value) => knownNonText(program, value, active));
    active.delete(symbol);
    return known;
  }
  const type = program.checker.getTypeAtLocation(node);
  const variants = type.isUnion() ? type.types : [type];
  return variants.every(
    (item) =>
      !!(
        item.flags &
        (ts.TypeFlags.BooleanLike |
          ts.TypeFlags.NumberLike |
          ts.TypeFlags.Null |
          ts.TypeFlags.Undefined |
          ts.TypeFlags.BigIntLike |
          ts.TypeFlags.Object)
      ),
  );
}

export function domMember(program, expression) {
  return program
    .symbol(expression)
    ?.declarations?.some((declaration) =>
      declaration.getSourceFile().fileName.endsWith("/lib.dom.d.ts"),
    );
}

export function domReceiver(program, expression) {
  return program.checker
    .getTypeAtLocation(expression)
    .getProperties()
    .some(
      (member) =>
        ["ownerDocument", "documentElement", "textContent"].includes(member.name) &&
        member.declarations?.some((declaration) =>
          declaration.getSourceFile().fileName.endsWith("/lib.dom.d.ts"),
        ),
    );
}

export function domProperty(program, receiver, name) {
  return program.checker
    .getTypeAtLocation(receiver)
    .getProperty(name)
    ?.declarations?.some((declaration) =>
      declaration.getSourceFile().fileName.endsWith("/lib.dom.d.ts"),
    );
}

export function domTag(program, receiver) {
  const symbol = program.checker.getTypeAtLocation(receiver).getSymbol();
  if (
    !symbol?.declarations?.some((part) => part.getSourceFile().fileName.endsWith("/lib.dom.d.ts"))
  )
    return;
  return {
    HTMLInputElement: "input",
    HTMLOptionElement: "option",
    HTMLOptGroupElement: "optgroup",
    HTMLTrackElement: "track",
  }[symbol.name];
}

export function domInputType(program, receiver, site) {
  const document = program.documents.get(site.getSourceFile().fileName.slice(1));
  const owner = ts.isIdentifier(receiver) && program.symbol(receiver)?.valueDeclaration;
  if (!owner || !document) return;
  let use = site;
  while (use.parent && !ts.isBlock(use.parent) && !ts.isSourceFile(use.parent)) use = use.parent;
  const types = document.assignments.filter(
    ({ left }) =>
      ts.isPropertyAccessExpression(left) &&
      left.name.text === "type" &&
      program.symbol(left.expression)?.valueDeclaration === owner,
  );
  if (
    types.length !== 1 ||
    types[0].parent.parent !== use.parent ||
    types[0].getStart() >= use.getStart()
  )
    return;
  const values = keyAlternatives(program, types[0].right);
  if (values.length === 1 && typeof values[0] === "string") return values[0];
}

export function renderInputType(program, props) {
  if (!ts.isObjectLiteralExpression(props)) return;
  const selected = props.properties.findLast(
    (property) => ts.isSpreadAssignment(property) || propertyName(property.name) === "type",
  );
  if (!selected || !ts.isPropertyAssignment(selected)) return;
  const values = keyAlternatives(program, selected.initializer);
  if (values.length === 1 && typeof values[0] === "string") return values[0];
}

export function renderTargets(program, document, node, active = new Set()) {
  if (!node || active.has(node)) return [];
  const nested = new Set(active).add(node);
  if (generatedUnwrap(program, node)) {
    return renderTargets(program, document, node.arguments[0], nested);
  }
  if (ts.isParenthesizedExpression(node))
    return renderTargets(program, document, node.expression, nested);
  if (ts.isConditionalExpression(node)) {
    return [node.whenTrue, node.whenFalse].flatMap((branch) => {
      const targets = renderTargets(program, document, branch, nested);
      return targets.length ? targets : [{ unresolved: branch.getText() }];
    });
  }
  const tag = node.getText();
  const component = document.imports.get(tag);
  if (component) return [{ tag, component }];
  const declared = program.symbol(node)?.declarations?.[0];
  const declaredIn = declared && program.location(declared);
  if (
    declaredIn?.file.endsWith(".vue") &&
    program.documents.get(`${declaredIn.file}.ts`)?.tree === declared.getSourceFile() &&
    ts.isExportAssignment(declared)
  )
    return [{ tag, component: declaredIn.file }];
  if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression)) {
    const object = program.symbol(node.expression)?.valueDeclaration?.initializer;
    const literal =
      object &&
      (ts.isAsExpression(object) || ts.isSatisfiesExpression(object) ? object.expression : object);
    if (literal && ts.isObjectLiteralExpression(literal)) {
      const keys = keyAlternatives(program, node.argumentExpression);
      if (keys.length && keys.every((key) => typeof key === "string")) {
        const targets = keys.map((key) =>
          literal.properties.find((member) => propertyName(member.name) === key),
        );
        if (
          targets.every(
            (member) =>
              member &&
              (ts.isPropertyAssignment(member) || ts.isShorthandPropertyAssignment(member)),
          )
        ) {
          const candidates = targets.map((member) =>
            renderTargets(
              program,
              document,
              ts.isPropertyAssignment(member) ? member.initializer : member.name,
              nested,
            ),
          );
          if (candidates.every((candidate) => candidate.length)) return candidates.flat();
        }
      }
    }
  }
  if (document.externalComponents.has(tag.split(".")[0])) return [{ tag }];
  if (declared?.body) return [{ tag }];
  if (
    ts.isIdentifier(node) &&
    declared &&
    ts.isVariableDeclaration(declared) &&
    declared.initializer &&
    declared.parent.flags & ts.NodeFlags.Const
  ) {
    return renderTargets(program, document, declared.initializer, nested);
  }
  const keys = keyAlternatives(program, node);
  return keys.every((key) => typeof key === "string")
    ? keys.map((tag) => ({ tag, native: true }))
    : [];
}
