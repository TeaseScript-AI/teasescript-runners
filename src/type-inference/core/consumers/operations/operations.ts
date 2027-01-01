import { dictMethod } from "../../../../dict-operations.js";
import { lazyDefaultOperation } from "../../../../lazy-defaults.js";
import type { ValueKind } from "../../../../values/value-kinds.js";
import type { SourceSite } from "../../../graph.js";
import { isExternal, isOpaque } from "../../admission.js";
import { joinParts, joinSteps } from "../../budget.js";
import type { Consumers } from "../../consumers.js";
import { choiceAskOf, defaultOf, termAt, typeTags } from "../../contract.js";
import { operatorOf } from "../../contract.js";
import { withoutEmpty } from "../../exact-path.js";
import type { FlowNode } from "../../flow-graph.js";
import { inItsOrder, makeItem, spelledBy, type Item, type ItemTag } from "../../items.js";
import { builtinResult, conversionCategory } from "../../method-categories.js";
import { OPERATOR_ROWS, operatorRow, takesOnSide, type Operator } from "../../operator-table.js";
import type { CoreConstraint as Constraint, ValueConstraint } from "../../program.js";
import type { DiagnosticRule, RequiredKind } from "../../result.js";
import { choiceValues } from "../../checks/interactions.js";
import { error } from "../reports/diagnostics.js";
import { typedCallWritten } from "../../contract/value-kinds.js";
import { isSpeakerText } from "../../contract/terms.js";
import { keyDeclaration, storageKeyIndex } from "../../storage/key-index.js";
import { jsonArgument, methodArguments, methodElements, methodOptions } from "./signatures.js";
import { domainFamily, fallbackFits } from "./fallbacks.js";
import { fallbackSource } from "./fallback-source.js";
import { BOOLEAN, hasMethod, operandDomain, SHOWN, TEXT } from "../kinds.js";
import { keyLabel, kindsOf, ownSpan, quietKinds, shownLabel } from "../names.js";
import { consume, indexUse, integerOnly } from "./operands.js";
import { projection, selection } from "./projections.js";
import { provedKinds } from "./proved-kinds.js";
import { methodReceiver } from "./receivers.js";
import { shownList } from "./shown-lists.js";
import { obligation, shownProperty, warning } from "../reports/warnings.js";

/** The operation and projection consumers, in the walk's first stage. */
export function operations(walk: Consumers): void {
  const { program } = walk.pass;
  const { contract } = walk.pass;
  // (the storage keys' index, before a load's default meets its key's declaration; the check result reads it)
  storageKeyIndex(program);
  const finals = walk.order(
    program.constraints.filter(
      (c) =>
        c.kind === "operation" ||
        c.kind === "project" ||
        c.kind === "get" ||
        c.kind === "fallback" ||
        c.kind === "load",
    ),
  );
  walk.enter(0);
  for (const c of finals) {
    // (a compound assignment's operation is its statement's, which has no expression of its own)
    const node = program.exprAt(c.site) ?? compoundNode(walk, c);
    if (node === null) continue;
    walk.reading = node;
    if (c.kind === "get") {
      // as any method's receiver
      methodReceiver(walk, c.site, node, c.receiver, "get");
      if (c.key !== null) indexUse(walk, c.receiver, c.key, node, c.site, "the index of get", true);
      fallbackFits(
        walk,
        c,
        node,
        (rest) => withoutEmpty(walk.valueItems(c.receiver, node, joinSteps(["element"], rest))),
        c.fallback,
        false,
        (rest, unknown) => domainFamily(walk, c.receiver, joinSteps(["element"], rest), unknown),
        fallbackSource(walk, c, program.syntaxAt(c.site), c.site.file),
      );
      continue;
    }
    if (c.kind === "fallback") {
      fallbackFits(
        walk,
        c,
        node,
        (rest) => withoutEmpty(walk.valueItems(c.left, node, rest)),
        c.right,
        false,
        (rest, unknown) => domainFamily(walk, c.left, rest, unknown),
        fallbackSource(walk, c, program.syntaxAt(c.site), c.site.file),
      );
      continue;
    }
    const parses =
      c.kind === "operation" &&
      c.contract.family === "conversion" &&
      conversionCategory(c.contract.name)?.kind === "parses";
    if (c.kind === "load" || parses) {
      // a typed load's or parse's default against the expected type (V30 §12): a load's against its key's declared
      // type, its own receiver's or another load's (ADR 0021 rule 6.2); one by a computed key, which reads data of
      // unknown type, against the written type of the place it lands in (rule 7.3)
      const written =
        typedCallWritten(contract, c) ??
        (c.kind !== "load"
          ? null
          : c.key === null
            ? contract.landsIn(c.result, [])
            : keyDeclaration(program, c));
      const fallback = c.kind === "load" ? c.fallback : defaultOf(c);
      if (written !== null && fallback !== null && fallback !== undefined)
        fallbackFits(
          walk,
          c,
          node,
          (rest) => {
            const term = termAt(written, rest);
            if (term === null) return [];
            // (one item per kind the written type spells, with its spelling, #1398)
            const { spelling } = spelledBy(typeTags(term));
            return spelling.map((tag) => makeItem(tag, null, { spelling }));
          },
          fallback,
          true,
        );
      if (c.kind === "load") continue;
    }
    if (c.kind === "operation" && c.contract.family === "conversion") {
      const category = conversionCategory(c.contract.name);
      const fallback = defaultOf(c);
      if (category?.kind === "converts" && fallback !== undefined)
        fallbackFits(
          walk,
          c,
          node,
          (rest) => (rest.length === 0 ? [makeItem(category.result)] : []),
          fallback,
        );
    }
    if (
      c.kind === "operation" &&
      c.contract.family === "builtin" &&
      lazyDefaultOperation(c.contract.name, false) !== null
    ) {
      // the default `fileFromBase64`, `decryptText` and `decryptFile` select (ADR 0021 7.2) against their result
      const fallback = defaultOf(c);
      const result = builtinResult(c.contract.name);
      if (fallback !== undefined && result !== undefined)
        fallbackFits(
          walk,
          c,
          node,
          (rest) => (rest.length === 0 ? [makeItem(result)] : []),
          fallback,
        );
    }
    if (c.kind === "operation") {
      operation(walk, c, node);
      continue;
    }
    if (c.kind === "project") projection(walk, c, node);
  }
}

/**
 * The node of a compound assignment's operation (`x += y`, the collector's `compound` value): its statement's, where the
 * binary form's operation is its expression's, so both forms meet one operand consumer; `null` for any other.
 */
function compoundNode(walk: Consumers, c: Constraint): FlowNode | null {
  if (!compound(walk, c)) return null;
  return walk.pass.program.flow.statementAt(c.site) ?? null;
}

/** Whether an operation is a compound assignment's (`x += y`, the collector's `compound` value). */
function compound(walk: Consumers, c: Constraint): boolean {
  if (c.kind !== "operation") return false;
  const place = walk.pass.program.ownPlaces[c.result]?.kind;
  return place?.kind === "value" && place.node === "compound";
}

function operation(
  walk: Consumers,
  c: Extract<ValueConstraint, { kind: "operation" }>,
  node: FlowNode,
): void {
  const { family, name } = c.contract;
  // TSV029: what a choice's buttons return (TSV044's mixed answer is its own last stage, `mixedChoices`)
  const ask = choiceAskOf(c);
  if (ask !== null) choiceValues(walk, c, ask, node);
  if (c.receiver !== null && family !== "operator") {
    if (
      (name === "removeAt" || name === "take" || name === "takeLast") &&
      c.arguments.length > 0 &&
      kindsOf(walk, c.receiver, node).some(
        (item) => item.tag === "unknown" || hasMethod(item.tag, name),
      )
    )
      integerOnly(
        walk,
        c.arguments[0]!,
        node,
        c.site,
        name === "removeAt" ? "removeAt" : `the count of ${name}`,
        name,
      );
    if (c.arguments.length > 0 && dictMethod(name)?.parameters[0]?.name === "key") {
      const kinds = kindsOf(walk, c.receiver, node);
      if (kinds.some((item) => item.tag === "dict"))
        consume(walk, c.arguments[0], node, c.site, {
          need: TEXT,
          against: ["string"],
          what: `a dict key at ${name}`,
          rule: { rule: "key" },
          soft: kinds.some((item) => item.tag !== "dict" && item.tag !== "null"),
        });
    }
    if (name === "removeFirst" || name === "removeLast")
      selection(walk, c.receiver, node, c.site, `.${name}()`);
    methodReceiver(
      walk,
      c.site,
      node,
      c.receiver,
      name,
      family === "method"
        ? { positional: c.arguments.length, named: c.named.map((argument) => argument.name) }
        : undefined,
    );
    if (family === "method") {
      methodArguments(walk, c, node);
      methodOptions(walk, c, node);
      methodElements(walk, c, node);
    }
    return;
  }
  // V30 §12: `round`'s `decimals:` is a whole-number use, as a list method's count
  if (family === "numeric" && name === "round" && "named" in c) {
    const decimals = c.named.find((argument) => argument.name === "decimals");
    if (decimals !== undefined)
      integerOnly(walk, decimals.value, node, c.site, "the decimals of round", "round");
  }
  if (family === "logic") {
    for (const argument of c.arguments)
      consume(walk, argument, node, c.site, {
        need: BOOLEAN,
        against: ["boolean"],
        what: name,
        rule: { rule: "boolean", operator: name },
      });
    return;
  }
  if (family === "interpolation") {
    const value = c.arguments[0];
    if (value === undefined) return;
    const binding = walk.pass.program.occurrenceOf.get(value);
    if (binding !== undefined && isSpeakerText(walk.pass.program.place(binding).kind)) return;
    const kinds = kindsOf(walk, value, node);
    // (an object's first property, which its sentence shows instead)
    const property = kinds.some((item) => item.tag === "object")
      ? shownProperty(walk, value)
      : null;
    // (a set's elements' and a dict's values' kinds, which a fix may join only where `${...}` shows each, #1268; an
    // empty one joins to empty text)
    // (two reads joined, a composition in its one order, #1398)
    const elements = kinds.some((item) => item.tag === "set" || item.tag === "dict")
      ? [
          ...new Set(
            inItsOrder([
              ...walk.run(walk.pass.values.valueItems(value, node, ["element"])),
              ...walk.run(walk.pass.values.valueItems(value, node, ["entry"])),
            ])
              .map((item) => item.tag)
              .filter((tag) => tag !== "empty"),
          ),
        ]
      : [];
    consume(walk, value, node, c.site, {
      need: new Set([...SHOWN, "list"]),
      against: [...SHOWN, "list"],
      what: "${...}",
      rule: { rule: "shown", element: false, property, elements },
    });
    shownList(walk, value, node, c.site);
    return;
  }
  if (family === "conversion") jsonArgument(walk, c, node);
  const operator = operatorOf(c);
  if (operator !== null) operatorUse(walk, c, operator, node);
}

/** An operator's operands against the rows of the runtime's operator table. */
function operatorUse(
  walk: Consumers,
  c: Extract<ValueConstraint, { kind: "operation" }>,
  operator: Operator,
  node: FlowNode,
): void {
  const { program } = walk.pass;
  const rows = OPERATOR_ROWS.filter((row) => row.operator === operator);
  // (a row the runtime takes by value fits too: that check is of a value, and V30 §13 warns of one only where the maker
  // can write something that lets the compiler check it now; a known value that fails errs, `knownDurationErrors`)
  const fits = (kinds: readonly ItemTag[]): boolean => operatorRow(operator, kinds) !== undefined;
  const quiet = c.arguments.map((argument) => quietKinds(walk, argument));
  if (quiet.every((kinds) => kinds !== null)) {
    let combinations: ItemTag[][] = [[]];
    for (const kinds of quiet)
      combinations = combinations.flatMap((done) => kinds!.map((kind) => [...done, kind]));
    if (combinations.every(fits)) {
      walk.skip(...c.arguments);
      return;
    }
  }
  const operands = c.arguments.map((argument) => withoutEmpty(walk.valueItems(argument, node, [])));
  const matches = (row: (typeof rows)[number], index: number, tag: ItemTag): boolean =>
    row.operands[index] === tag;
  const domain = (index: number): RequiredKind[] => operandDomain(rows, operands, index);
  const operandSite = (index: number): SourceSite => ownSpan(walk, c.arguments[index]!, c.site);
  const rule = (
    index: number | null,
    pair: readonly ItemTag[] = [],
    elements?: readonly ItemTag[],
  ): Extract<DiagnosticRule, { rule: "operator" }> => ({
    rule: "operator",
    operator: c.contract.name,
    operand: index !== null,
    domain:
      index === null
        ? []
        : domain(index).filter(
            (kind): kind is ValueKind => kind !== "unknown" && kind !== "non-null",
          ),
    operands: c.arguments.map((_, index) => operandSite(index)),
    pair,
    ...(elements === undefined ? {} : { elements }),
  });
  // an operand's items its domain takes; none for the operation
  const taken = (index: number | null): Item[] => {
    if (index === null) return [];
    const kinds = domain(index);
    return operands[index]!.filter((item) => kinds.some((kind) => kind === item.tag));
  };
  const operandText = (index: number): string => program.textAt(operandSite(index));
  operands.forEach((items, index) =>
    walk.boundariesAt(
      items,
      obligation("copy-type", operandSite(index), operandText(index), ["unknown"], ""),
    ),
  );
  let combinations: Item[][] = [[]];
  for (const items of operands)
    combinations = combinations.flatMap((done) =>
      items.filter((item) => item.tag !== "unknown").map((item) => [...done, item]),
    );
  const fitted = combinations.map((items) => fits(items.map((item) => item.tag)));
  const opaque = operands.flat().find((item) => isOpaque(item) || isExternal(item));
  // (definite operands of which no combination has a row)
  const known =
    combinations.length > 0 &&
    fitted.every((found) => !found) &&
    opaque === undefined &&
    operands.flat().every((item) => item.cert === "def");
  // #4455: an operand whose proved kinds no row takes on its side fails whatever the others hold (V30 §13): one error,
  // today's, at the whole operation (a compound assignment's at its value). Beside operands all of definite kinds the
  // pair check below answers, or a warning whose fixes, as today's, name those operands.
  const definite = (items: readonly Item[]): boolean =>
    items.length > 0 && items.every((item) => item.cert === "def" && item.tag !== "unknown");
  const proved = known
    ? -1
    : operands.findIndex((items, index) => {
        if (operands.every((other, at) => at === index || definite(other))) return false;
        const kinds = provedKinds(walk, c.arguments[index]!, items, node);
        return (
          kinds !== null && kinds.every((kind) => takesOnSide(operator, index, kind) === false)
        );
      });
  if (proved !== -1) {
    // (the operand's first kind, which the sentence names; the others' are not definite)
    const pair = operands.map((items, index) =>
      index === proved ? items[0]!.tag : ("unknown" as const),
    );
    const assignment = compound(walk, c);
    error(
      walk,
      "operator",
      assignment ? operandSite(c.arguments.length - 1) : c.site,
      { ...rule(null, pair), proved: { assignment } },
      pair,
    );
    return;
  }
  if (known) {
    const offending = operands.flatMap((items, index) =>
      items.every((item) => takesOnSide(operator, index, item.tag) === false) ? [index] : [],
    );
    // (`+` beside a list: the list's elements' type, which a fix's list must hold)
    const list =
      operator === "+"
        ? operands.findIndex((items) => items.every((item) => item.tag === "list"))
        : -1;
    const elements =
      list < 0
        ? undefined
        : withoutEmpty(
            walk.run(walk.pass.contract.contractOfValueAt(c.arguments[list]!, ["element"])),
          ).map((item) => item.tag);
    if (offending.length === 0)
      error(
        walk,
        "operator",
        c.site,
        rule(
          null,
          operands.map((items) => items[0]!.tag),
          elements,
        ),
        operands.map((items) => items[0]!.tag),
      );
    else
      for (const index of offending) {
        const beside = operands[1 - index];
        error(
          walk,
          "operator",
          operandSite(index),
          {
            ...rule(index, [], elements),
            ...(beside === undefined || compound(walk, c)
              ? {}
              : { beside: beside.map((item) => item.tag) }),
          },
          operands[index]!.map((item) => item.tag),
        );
      }
    return;
  }
  const owe = (
    item: Item,
    site: SourceSite,
    target: string,
    against: readonly RequiredKind[],
    index: number | null,
    pair: readonly ItemTag[] = [],
  ): boolean =>
    warning(
      walk,
      "operator",
      site,
      item,
      obligation(
        "operand",
        site,
        target,
        against,
        `check the operand of ${c.contract.name} when it runs`,
      ),
      rule(index, pair),
      taken(index),
    );
  const fitsBeside = (index: number, tag: ItemTag): boolean =>
    rows.some(
      (row) =>
        matches(row, index, tag) &&
        operands.every(
          (items, other) =>
            other === index ||
            items.some((item) => item.tag === "unknown" || matches(row, other, item.tag)),
        ),
    );
  // (each offending operand with the kinds of the combination it offends in, which its sentence names)
  const offending = new Map<string, [number, Item, readonly ItemTag[]]>();
  const offend = (index: number, item: Item, pair: readonly ItemTag[] = []): void => {
    const key = joinParts(index, item.fan === undefined ? item.tag : `fan ${item.fan}`);
    if (!offending.has(key)) offending.set(key, [index, item, pair]);
  };
  // (the operation's offending item, what it owes, and its combination's kinds, which its fixes name)
  let operation: [Item, readonly RequiredKind[], readonly ItemTag[]] | null = null;
  for (const [at, items] of combinations.entries()) {
    if (fitted[at] === true || items.some((item) => item.tag === "null")) continue;
    let places = items
      .map((_, index) => index)
      .filter((index) => takesOnSide(operator, index, items[index]!.tag) === false);
    if (places.length === 0)
      places = items
        .map((_, index) => index)
        .filter((index) => !fitsBeside(index, items[index]!.tag));
    if (places.length === 1)
      offend(
        places[0]!,
        items[places[0]!]!,
        items.map((item) => item.tag),
      );
    else
      operation ??= [
        items.find((item) => item.cert === "pos") ?? items[0]!,
        domain(0),
        items.map((item) => item.tag),
      ];
  }
  operands.forEach((items, index) => {
    const unknown = items.find((item) => isOpaque(item) || isExternal(item));
    if (unknown !== undefined) offend(index, unknown);
  });
  for (const [index, item, pair] of offending.values())
    owe(item, operandSite(index), operandText(index), domain(index), index, pair);
  if (operation !== null) {
    const [item, against, pair] = operation;
    owe(item, c.site, program.textAt(c.site), against, null, pair);
  }
  operands.forEach((items, index) => {
    const nullItem = items.find((item) => item.tag === "null");
    if (nullItem === undefined) return;
    const label = shownLabel(walk, keyLabel(walk, c.arguments[index]!))();
    warning(
      walk,
      "operator",
      operandSite(index),
      nullItem,
      obligation(
        "null-check",
        operandSite(index),
        label,
        domain(index),
        `check that ${label} is not null before ${c.contract.name}`,
      ),
      rule(index),
      taken(index),
    );
  });
}
