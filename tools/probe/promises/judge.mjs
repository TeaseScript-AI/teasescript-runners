// long-comment -- contract: the pair this module holds, its verdicts, what it takes as given and what it does not see
// Whether each promise a published warning makes has its check in the plan, and each check was told to the creator
// (V30 §13: "the check moves to the runtime … and the compiler gives a warning that names the place").
//
// It reads only what a compile publishes, the diagnostics and the maps of checks by syntax node, beside the parsed
// files, and asks no function that made either, so it can disagree with all of them. A find is one of:
//
//   P ok, P LOST         a sentence that promises a check, with its check or without one
//   P WIDER              the checks at the part the sentence names let through a kind it keeps out
//   P STRICTER           they stop a kind the sentence takes
//   P WRONG CALL         the right kinds taken together, but exchanged between direct literal calls
//   P OTHER PART         no check reaches the part the sentence names
//                        (of a write through a constant: its check names another constant or path)
//   C ok, C UNTOLD       a check, told by a warning that names its place and its kinds, there or at its value's call, or
//                        one that needs no telling (a typed load's own reading, code that never runs, a value that
//                        cannot fail it by the published types, an add that no earlier add of its list differs from),
//                        and one nobody was told of
//   C OTHER PART         a part check whose path leads to another place than its own words name
//   ?                    a sentence or a place it cannot read: its words changed, so teach `sentences.mjs` the new ones
//
// Given, not tested: an operation (`+`, `repeat`, a shown value, a member read) tests its own operands when it runs.
// Reported, though the promise is kept: a store into a handle's property (`t.remaining = v`), `P LOST` because the plan
// has no check there; the run tests the value itself (r4-529).
// Not seen:
// - an outside value with neither a warning nor a check;
// - an untold add's comparison (r4-559) whose value differs from an earlier one's only inside an object no literal at
//   the add writes out, or only in a list's or dict's elements; one where a callback or a `goto` lets an add later in
//   the text, or the same add again, run first; and one beside an outside value that a type test makes look like the
//   kind it tests;
// - a promise kept at a value's later uses, `has no written type; it is checked where it is used` (#7944, #7978, #7012):
//   which use owes the check is the type checker's own question, not asked a second time here.

import { isDeepStrictEqual } from "node:util";

import { placeIn, promiseOf } from "./sentences.mjs";
import { bare, cellsAt, holdsNothing, isLiteral, syntaxOf } from "./syntax.mjs";
import { kindsAt, kindsNamed, passes, pathText, typeOfText, typesIn, within } from "./types.mjs";

const NONE = new Map();
const COMPARES = new Set(["==", "!=", "<", "<=", ">", ">=", "and", "or"]);

/** The kinds a check lets through as a sentence of `form` states them: a fallback's leaves out the `null` it may take. */
const statedKinds = (form, kinds) =>
  form === "fallback" && kinds.size > 1
    ? new Set([...kinds].filter((kind) => kind !== "null"))
    : kinds;
/** What a promise can name across all the calls that need a check. */
const chosenType = ({ byCall }) => ({
  kind: "union",
  members: byCall.flatMap(({ check }) =>
    check === null ? [] : check.type.kind === "union" ? check.type.members : [check.type],
  ),
});

/** Holds one compiled script against the invariant: a list of `{ verdict, group, line, why }`. */
export function judge({ result, request, checked, facts }) {
  const core = checked.coreChecks ?? {};
  const maps = {
    whole: checked.runtimeChecks,
    cell: core.cellChecks ?? NONE,
    part: core.partChecks ?? NONE,
    add: core.addChecks ?? NONE,
    chosen: core.calls?.checks ?? NONE,
    fallback: core.fallbackChecks ?? NONE,
    expected: core.expected ?? NONE,
  };

  let types;
  const typeText = (node) => {
    types ??= new Map(
      facts().values.map(({ site, kind, type }) => [
        `${site.file}:${site.start}:${site.end}:${kind}`,
        type,
      ]),
    );
    const { start, end } = node.span;
    return types.get(`${fileOf.get(node)}:${start.offset}:${end.offset}:${node.kind}`) ?? "unknown";
  };
  const syntax = syntaxOf(request, typeText);
  const { parent, fileOf, textOf, named, calledBy, functionAround, placeOf, wayOf } = syntax;
  // V30 §11 gives a direct literal call's parameter its own kind. No inference of computed arguments here.
  const literalCalls = (value) => {
    const store = parent.get(value);
    if (
      store?.kind !== "assignmentStatement" ||
      store.value !== value ||
      store.target.kind !== "identifier"
    )
      return [];
    const parameter = named(store.target);
    if (parameter?.kind !== "functionParameter" || parameter.typeAnnotation !== null) return [];
    return syntax.givenTo(parameter).map((argument) => {
      const call = parent.get(parent.get(argument));
      const literal = bare(argument);
      const kind = {
        stringLiteral: "string",
        booleanLiteral: "boolean",
        numberLiteral: literal.numericType,
      }[literal.kind];
      return { call, kind };
    });
  };
  const published = result.diagnostics
    .filter(({ span }) => span)
    .map((diagnostic) => ({
      ...diagnostic,
      promise: promiseOf(diagnostic),
      file: Math.max(
        0,
        request.files.findIndex(({ path }) => path === (diagnostic.path ?? "main.tease")),
      ),
      start: diagnostic.span.start.offset,
      end: diagnostic.span.end.offset,
    }));
  // The trial's short warning gives no kinds. Direct literal calls supply an independent comparison.
  for (const row of published) {
    if (!row.promise?.target) continue;
    const [value] = syntax.nodesAt(row.file, row.start, row.end);
    const calls = literalCalls(value);
    if (calls.length > 0 && calls.every(({ kind }) => kind !== undefined))
      row.promise = {
        form: "store",
        chosen: true,
        into: row.promise.target,
        allowed: new Set(calls.map(({ kind }) => kind)),
      };
  }

  const finds = [];
  const note = (verdict, group, node, why = "") =>
    finds.push({ verdict, group, line: node.span.start.line + 1, why });

  /** Whether a value stands in a `get`'s default that a literal list's own element makes needless. */
  const unusedDefault = (node) => {
    for (let at = node, above = parent.get(at); above != null; at = above, above = parent.get(at)) {
      if (above.kind !== "namedArgument" || above.name.name !== "default") continue;
      const call = parent.get(above);
      const list = bare(call?.callee?.object);
      const index = bare(call?.arguments?.[0]?.value);
      if (
        call?.callee?.property?.name === "get" &&
        list?.kind === "listLiteral" &&
        index?.kind === "numberLiteral" &&
        Number(index.value ?? index.raw) < list.elements.length
      )
        return true;
    }
    return false;
  };
  const neverRuns = (node) => {
    const { start, end } = node.span;
    if (
      published.some(
        (each) =>
          each.code === "TSV065" &&
          each.file === fileOf.get(node) &&
          each.start <= start.offset &&
          each.end >= end.offset,
      ) ||
      unusedDefault(node)
    )
      return true;
    for (let at = node; at != null; at = parent.get(at))
      if (checked.unreachable.has(at)) return true;
    return false;
  };

  /**
   * The checks that stand on a value's way and inside it, each with the type it tests and `at`, the place it tests it
   * at; `null` for one that stands at no place a sentence names.
   */
  const checksOn = (value, way) => {
    const found = [];
    const take = (map, node, at) => {
      const check = maps[map].get(node);
      if (check === undefined) return;
      if (map === "part")
        for (const { type, path } of check)
          found.push({ map, type, at: at && { ...at, path: at.path + pathText(path) } });
      else if (map === "chosen") found.push({ map, type: chosenType(check), at });
      else if (map === "expected") found.push({ map, type: check, at });
      // (an add's comparison with the earlier items, `first`, tests more than its type says)
      else
        found.push({
          map,
          type: check.type ?? null,
          at: check.type === undefined ? null : at,
          compares: check.first,
        });
    };
    // (a fallback's check tests the value it stands in for, not each value on its way)
    for (const node of way.chain)
      for (const each of new Set([node, bare(node)])) {
        for (const map of ["whole", "part", "add"]) take(map, each, placeOf(each));
        take("fallback", each, null);
        for (const map of ["cell", "expected", "chosen"]) take(map, each, wayOf(each).at);
      }
    const inside = [bare(value)];
    for (let node = inside.pop(); node !== undefined; node = inside.pop()) {
      const { at } = wayOf(node);
      if (node !== bare(value)) {
        take("cell", node, at);
        take("chosen", node, at);
        take("expected", node, at);
      }
      if (node.kind === "loadExpression") take("whole", node, at);
      if (node.kind === "callExpression") take("fallback", node, null);
      if (isLiteral(node))
        for (const each of node.elements ?? node.entries ?? node.properties)
          inside.push(
            bare(node.kind === "listLiteral" || node.kind === "setLiteral" ? each : each.value),
          );
      if (node.kind === "binaryExpression" && node.operator === "otherwise") {
        take("fallback", node, null);
        inside.push(bare(node.left), bare(node.right));
      }
    }
    return found;
  };

  /** Whether a value cannot fail a check of `type`, by the published types and the other checks. */
  const fits = (value, type, isCell = false, seen = new Set()) => {
    const node = bare(value);
    if (type == null) return true;
    if ((!isCell && maps.cell.has(node)) || maps.expected.has(node)) return true;
    const goals = type.kind === "union" ? type.members : [type];
    const goal = (kind) => goals.find((each) => each.kind === kind);
    const all = (values, element) =>
      element == null || values.every((each) => fits(each, element, false, seen));
    switch (node.kind) {
      case "nullLiteral":
        return goal("null") !== undefined;
      case "listLiteral":
      case "setLiteral":
      case "dictLiteral": {
        const own = goal(node.kind.slice(0, -"Literal".length));
        return (
          own !== undefined &&
          all(node.elements ?? node.entries.map((entry) => entry.value), own.element)
        );
      }
      case "objectLiteral":
        return (
          goal("object")?.properties.every(({ name, type: of }) =>
            all(
              node.properties.filter((each) => each.name.name === name).map((each) => each.value),
              of,
            ),
          ) ?? false
        );
      case "loadExpression":
        if (maps.whole.has(node)) return true;
        break;
      case "binaryExpression":
        if (COMPARES.has(node.operator)) return goal("boolean") !== undefined;
        if (node.operator === "otherwise")
          return (
            maps.fallback.has(node) ||
            (fits(
              node.left,
              { kind: "union", members: [...goals, { kind: "null" }] },
              false,
              seen,
            ) &&
              fits(node.right, type, false, seen))
          );
        if (
          node.operator === "+" &&
          goals.every(({ kind }) => kind === "list" || kind === "string") &&
          all([node.left, node.right], type)
        )
          return true;
        break;
      case "callExpression": {
        // (a parse with a default is read as the default's type, V30 §13)
        const given =
          node.callee.name === "fromJson"
            ? node.arguments.find((each) => each.name?.name === "default")?.value
            : undefined;
        if (given !== undefined && !holdsNothing(given) && fits(given, type, false, seen))
          return true;
        const called = calledBy(node);
        if (called === undefined || seen.has(called)) break;
        seen.add(called);
        const returned = syntax.returnsOf(called);
        if (
          returned.length > 0 &&
          returned.every(
            (each) =>
              maps.whole.has(each) || (each.value !== null && fits(each.value, type, false, seen)),
          )
        )
          return true;
        break;
      }
      case "indexExpression":
      case "propertyAccessExpression": {
        // (a read straight out of a literal: every value that may stand there)
        let path = "";
        let from = node;
        while (from.kind === "indexExpression" || from.kind === "propertyAccessExpression") {
          path = (from.kind === "indexExpression" ? "[]" : `.${from.property.name}`) + path;
          from = bare(from.object);
        }
        const values = isLiteral(from) ? cellsAt(from, path) : [];
        if (values.length > 0 && all(values, type)) return true;
        break;
      }
      case "identifier": {
        const of = named(node);
        if (of === undefined) break;
        if (seen.has(of)) return true; // (round a recursion: its other sources decide)
        const stores = syntax.storesInto(of);
        if (of.kind === "functionParameter" && of.typeAnnotation === null && stores.length === 0) {
          seen.add(of);
          const given = syntax.givenTo(of);
          if (given.length > 0 && all(given, type)) return true;
        } else if (of.kind === "letStatement" && stores.length === 1) {
          seen.add(of);
          if (maps.whole.has(of) || fits(of.initializer, type, false, seen)) return true;
        }
        break;
      }
    }
    return passes(typeOfText(typeText(node)), type);
  };

  /**
   * Whether a warning speaks of a check of `type`: one that names a place names the check's own, `at`, or a part of it,
   * with the kinds the check lets through there; one that names none, or a check without a place, by its kinds alone.
   */
  const speaksOf = ({ form, into, allowed }, type, at) => {
    if (!["store", "fallback", "value", "uses"].includes(form)) return false;
    if (allowed == null) return true;
    const same = (kinds) => within(kinds, allowed) && within(allowed, kinds);
    if (into === undefined || at === null)
      return typesIn(type).some((kinds) => same(statedKinds(form, kinds)));
    if (into.root !== at.root) return false;
    const kinds = kindsAt(type, at.path, into.path);
    return kinds !== null && same(kinds);
  };
  /** The warnings that stand at a node, in it or around it. */
  const warningsAt = (node) =>
    published.filter(
      ({ promise, file, start, end }) =>
        promise !== null &&
        file === fileOf.get(node) &&
        start <= node.span.end.offset &&
        end >= node.span.start.offset,
    );
  const warnedAt = (node, type, at = null) =>
    warningsAt(node).some(({ promise }) => speaksOf(promise, type, at));
  /** Whether a warning of `form` stands at a value itself, not at a part of it. */
  const warnedOf = (value, form) =>
    published.some(
      ({ promise, file, start, end }) =>
        promise?.form === form &&
        file === fileOf.get(value) &&
        syntax.nodesAt(file, start, end).some((node) => bare(node) === bare(value)),
    );

  /** The store that writes a property of the value at `node`, or whose whole target it is. */
  const storeOfHolder = (node) => {
    let [at, above] = [node, parent.get(node)];
    const goOn = () => ([at, above] = [above, parent.get(above)]);
    while (above?.kind === "parenthesizedExpression" || above?.operator === "otherwise") goOn();
    if (above?.kind === "propertyAccessExpression" && at === above.object) goOn();
    return above?.kind === "assignmentStatement" &&
      above.target === at &&
      at.kind === "propertyAccessExpression"
      ? above
      : undefined;
  };

  // P: each promise
  /** The write whose target is the value at `node`, or that calls a method which changes it. */
  const writerOf = (node) => {
    let [at, above] = [node, parent.get(node)];
    const goOn = () => ([at, above] = [above, parent.get(above)]);
    while (above?.kind === "parenthesizedExpression") goOn();
    if (above?.kind === "assignmentStatement" && above.target === at) return above;
    if (above?.kind !== "propertyAccessExpression" || above.object !== at) return undefined;
    goOn();
    while (above?.kind === "parenthesizedExpression") goOn();
    return above?.kind === "callExpression" && above.callee === at ? above : undefined;
  };

  const judgePromise = (promise, value, message) => {
    const sentence = message.replace(/'[^']*'/g, "'…'").slice(0, 90);
    if (neverRuns(value)) return note("P ok", `${promise.form}: code that never runs`, value);
    if (promise.form === "unread") return note("?", "a sentence in new words", value, sentence);
    if (promise.form === "constant") {
      const check = core.constantWrites?.get(writerOf(value));
      if (check === undefined)
        return note("P LOST", "constant write: no check at the write", value, sentence);
      return isDeepStrictEqual(check, promise.write)
        ? note("P ok", "constant write", value)
        : note(
            "P OTHER PART",
            "constant write: its check names another constant or path",
            value,
            `${check.path} | ${sentence}`,
          );
    }
    const way =
      value.kind.endsWith("Statement") && value.value !== undefined
        ? {
            chain: [value.value, value],
            end: value,
            how: value.kind === "saveStatement" ? "save" : "store",
          }
        : wayOf(value);
    if (promise.form === "member") {
      const store = storeOfHolder(value);
      if (store === undefined) return note("P ok", "operation", value);
      return core.requireExisting?.has(store)
        ? note("P ok", "property store", value)
        : note(
            "P LOST",
            "property store: the store does not require the property",
            value,
            sentence,
          );
    }
    if (promise.form === "add")
      return maps.add.has(way.end)
        ? note("P ok", "add comparison", value)
        : note("P LOST", "add: no comparison with the earlier items", value, sentence);
    const isStore = promise.form === "store" || promise.form === "fallback";
    if (!isStore && !["store", "default", "load default", "save"].includes(way.how)) {
      if (
        promise.form === "index" &&
        way.how === "built-in get" &&
        !core.indexChecks?.has(way.end) &&
        kindsNamed(typeOfText(typeText(bare(way.end.callee.object)))).includes("list")
      )
        return note("P LOST", "a list get's index: no check", value, sentence);
      return note("P ok", "operation", value);
    }
    if (promise.form === "operation" || promise.form === "index")
      return note("P ok", "operation", value);

    let kept = checksOn(value, way);
    // (a value sent through a function on its way to the place the sentence names)
    for (
      let call = parent.get(way.end);
      kept.length === 0 &&
      ["positionalArgument", "namedArgument"].includes(way.end.kind) &&
      call?.kind === "callExpression";
    ) {
      const on = wayOf(call);
      kept = checksOn(call, on).map((each) => ({ ...each, map: `${each.map} past a call` }));
      call = parent.get(on.end);
    }
    // (a store's sentence at a value that an operation takes on its way to the store)
    let past = "";
    for (
      let node = way.end;
      isStore &&
      node != null &&
      !["store", "compound", "target"].includes(way.how) &&
      !/Statement$|Declaration$/.test(node.kind);
    ) {
      const on = wayOf(node);
      kept = [...kept, ...checksOn(node, on)];
      past = ", past an operation";
      if (["store", "compound"].includes(on.how) || on.end === node) break;
      node = on.end;
    }
    if (way.how === "save" && kept.length === 0)
      return checked.storageTypes.length > 0
        ? note("P ok", "a save: its keys' types", value)
        : note("P LOST", "a save: no key has a type", value, sentence);
    const isDefault = way.how === "default" || way.how === "load default";
    if (isDefault && kept.length === 0)
      return note("P LOST", `${way.how}: no check`, value, sentence);
    if (kept.length === 0) {
      const form = promise.cell ? "cell" : promise.chosen ? "chosen" : promise.form;
      const target = way.end.kind === "assignmentStatement" ? ` (${way.end.target.kind})` : "";
      return note(
        "P LOST",
        `${form}: no check at ${way.end.kind}${target}, the value ${bare(value).kind}`,
        value,
        sentence,
      );
    }
    const { into, allowed } = promise;
    // (each check at the place the sentence names, by the kinds it lets through there, `null` where it does not look
    // there; a value passes where each of them lets it)
    const there = kept
      .filter(({ at }) => at !== null && at.root === into?.root)
      .map(({ type, at }) => kindsAt(type, at.path, into.path));
    const looking = there.filter((kinds) => kinds !== null);
    const wider = (kinds) =>
      note(
        "P WIDER",
        `${promise.form}: the check lets through what the sentence keeps out`,
        value,
        `${sentence} | ${[...kinds].join("|")}`,
      );
    const stricter = (stopped, where) =>
      note(
        "P STRICTER",
        `${promise.form}: the check stops what the sentence takes (${stopped.sort().join(", ")})`,
        value,
        where,
      );
    if (looking.length > 0) {
      const through = new Set(
        looking
          .flatMap((kinds) => [...kinds])
          .filter((kind) => looking.every((kinds) => within([kind], kinds))),
      );
      if (!within(through, allowed)) return wider(through);
      const stopped = [...allowed].filter((kind) => !within([kind], through));
      if (stopped.length > 0) return stricter(stopped, into.root + into.path);
    } else if (into !== undefined && there.length > 0)
      return note(
        "P OTHER PART",
        "store: no check reaches the part the sentence names",
        value,
        `${into.root}${into.path} | checked: ${kept.flatMap(({ at }) => (at === null ? [] : at.root + at.path)).join(", ")}`,
      );
    else if (into !== undefined && !kept.some(({ compares }) => compares))
      return note("?", "a check at a place this judge does not name", value, sentence);
    // (a sentence that names no place: its kinds are those of one level of its own check, a fallback's beside its `null`)
    else if (into === undefined && allowed != null && !kept.some(({ compares }) => compares)) {
      const own = kept.filter(({ map }) => map.startsWith(promise.cell ? "cell" : promise.form));
      const levels = (own.length > 0 ? own : kept)
        .flatMap(({ type }) => (type === null ? [] : typesIn(type)))
        .map((kinds) => statedKinds(promise.form, kinds));
      const fitting = levels.filter((kinds) => within(kinds, allowed));
      if (fitting.length === 0) return wider(levels.flatMap((kinds) => [...kinds]));
      const stopped = (kinds) => [...allowed].filter((kind) => !within([kind], kinds));
      if (fitting.every((kinds) => stopped(kinds).length > 0))
        return stricter(stopped(fitting[0]), sentence);
    }
    if (isDefault) return note("P ok", "a default's check", value);
    const by = [...new Set(kept.map(({ map }) => map))].sort().join("+");
    return note("P ok", `${promise.form}${past}: ${by}`, value);
  };
  for (const { promise, file, start, end, message, code, span } of published) {
    if (promise === null || promise.form === "uses") continue;
    const here = syntax.nodesAt(file, start, end);
    const value =
      here.find(
        ({ kind }) =>
          !["positionalArgument", "expressionStatement", "stringInterpolation"].includes(kind),
      ) ?? here[0];
    if (value !== undefined) judgePromise(promise, value, message);
    else
      finds.push({
        verdict: "?",
        group: `no syntax at a ${promise.form} promise`,
        line: span.start.line + 1,
        why: `${code}: ${message.slice(0, 90)}`,
      });
  }

  // C: each check
  /** The parameters a value reads, through its function's own variables too. */
  const parametersIn = (value) => {
    const found = [];
    const pending = [value];
    const seen = new Set();
    for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
      if (node === null || typeof node !== "object" || seen.has(node)) continue;
      seen.add(node);
      if (node.kind === "identifier" && parent.has(node)) {
        const of = named(node);
        if (of?.kind === "functionParameter") found.push(of);
        else if (of?.kind === "letStatement" && functionAround(of) !== null)
          pending.push(of.initializer);
      }
      for (const [name, each] of Object.entries(node))
        if (name !== "span" && typeof each === "object") pending.push(each);
    }
    return found;
  };
  /** A value's form, a call's with what it calls. */
  const formOf = (value) => {
    const { kind, callee } = bare(value);
    if (kind !== "callExpression") return kind;
    const called = calledBy(bare(value));
    if (called === undefined) return `${kind} ${callee.property?.name ?? "built-in"}`;
    const returned = syntax.returnsOf(called).map((each) => bare(each.value ?? each).kind);
    return `${kind} of the script (returns ${[...new Set(returned)].sort().join(", ")})`;
  };
  /** The outermost literal that a cell stands in. */
  const literalOf = (cell) => {
    let found = null;
    for (
      let at = parent.get(cell);
      at != null &&
      (isLiteral(at) ||
        ["parenthesizedExpression", "objectProperty", "dictEntry"].includes(at.kind));
      at = parent.get(at)
    )
      if (isLiteral(at)) found = at;
    return found;
  };
  /**
   * Judges the check at `node` of `value`: `type` is what it tests at `at`, `whole` the same as a type of the value.
   */
  const judgeCheck = (value, node, what, type, at, whole = type) => {
    const ok = (why) => note("C ok", `${what}: ${why}`, node);
    if (neverRuns(node) || (value != null && neverRuns(value))) return ok("code that never runs");
    if (value != null && fits(value, whole, what === "cell")) return ok("cannot fail");
    if (warnedAt(value ?? node, type, at)) return ok("told at its place");
    const from = value == null ? [] : parametersIn(value);
    if (from.some((parameter) => syntax.givenTo(parameter).some((given) => warnedAt(given, type))))
      return ok("told at a call");
    // (a name in several cells of one literal is told at the first: the ruling on #4551)
    if (
      what === "cell" &&
      bare(value).kind === "identifier" &&
      [...maps.cell].some(
        ([cell, check]) =>
          cell !== value &&
          literalOf(cell) === literalOf(value) &&
          textOf(cell) === textOf(value) &&
          JSON.stringify(check.type) === JSON.stringify(type) &&
          warnedAt(cell, type, wayOf(cell).at),
      )
    )
      return ok("told at an earlier cell of the value");
    return note(
      "C UNTOLD",
      `${what}${from.length > 0 ? ", of a parameter" : ""}, the value ${value == null ? "?" : formOf(value)}`,
      node,
      value == null ? "" : `type ${typeText(bare(value)).slice(0, 60)}`,
    );
  };
  const defaultOf = (call) =>
    call.arguments.find((each) => each.kind === "namedArgument" && each.name.name === "default")
      ?.value;
  const storedBy = (store) => {
    switch (store.kind) {
      case "letStatement":
        return store.initializer;
      case "globalStatement":
        return store.initial;
      case "functionParameter":
        return store.defaultValue;
      case "callExpression":
        return store.callee.property?.name === "get" ? defaultOf(store) : store.arguments[0]?.value;
      default:
        return store.value;
    }
  };
  const anyOf = (kinds, element) => ({
    kind: "union",
    members: kinds.map((kind) => ({ kind, element })),
  });
  const judgeStore = (store, what, type) => {
    const isBatch = store.kind === "callExpression" && store.callee.property?.name === "addAll";
    const whole = isBatch ? anyOf(["list", "set"], type) : type;
    judgeCheck(storedBy(store), store, what, type, placeOf(store), whole);
  };
  for (const [store, { type }] of maps.whole) {
    const compound = store.kind === "assignmentStatement" && store.operator !== "=";
    if (store.kind === "loadExpression") note("C ok", "a typed load's own reading", store);
    else judgeStore(store, `whole @${store.kind}${compound ? " compound" : ""}`, type);
  }
  for (const [cell, { type }] of maps.cell) judgeCheck(cell, cell, "cell", type, wayOf(cell).at);
  for (const [store, parts] of maps.part)
    for (const { path, type, place } of parts) {
      const { root, path: above } = placeOf(store) ?? { root: "?", path: "" };
      const at = { root, path: above + pathText(path) };
      const to = placeIn(place);
      if (to?.root !== at.root || to.path !== at.path) {
        note(
          "C OTHER PART",
          "part: its path leads to another place than its words name",
          store,
          `${at.root}${at.path} | ${place}`,
        );
        continue;
      }
      const whole = path.reduceRight(
        (inner, step) =>
          "property" in step
            ? { kind: "object", properties: [{ name: step.property, type: inner }] }
            : anyOf(["list", "set", "dict"], inner),
        type,
      );
      judgeCheck(storedBy(store), store, `part @${store.kind}`, type, at, whole);
    }
  for (const [owner, { type }] of maps.fallback) {
    // (a list or an object written out is never missing)
    if (owner.kind === "binaryExpression" && isLiteral(bare(owner.left))) {
      note("C ok", "fallback: never taken", owner);
      continue;
    }
    judgeCheck(
      owner.kind === "binaryExpression" ? owner.right : defaultOf(owner),
      owner,
      "fallback",
      type,
      null,
    );
  }
  const judgeTold = (what, node, told) =>
    neverRuns(node) || told ? note("C ok", `${what}: told`, node) : note("C UNTOLD", what, node);
  for (const store of core.requireExisting ?? [])
    judgeTold(
      "property store",
      store,
      published.some(
        ({ promise, file, start, end }) =>
          promise?.form === "member" &&
          file === fileOf.get(store) &&
          syntax.nodesAt(file, start, end).some((node) => storeOfHolder(node) === store),
      ),
    );
  for (const call of core.indexChecks ?? []) {
    const index = call.arguments[0].value;
    judgeTold("get index", call, fits(index, { kind: "integer" }) || warnedOf(index, "index"));
  }
  for (const [write, check] of core.constantWrites ?? [])
    judgeTold(
      "constant write",
      write,
      published.some(
        ({ promise, file, start, end }) =>
          promise?.form === "constant" &&
          file === fileOf.get(write) &&
          isDeepStrictEqual(promise.write, check) &&
          syntax.nodesAt(file, start, end).some((node) => writerOf(node) === write),
      ),
    );
  for (const [value, check] of maps.chosen) {
    const { at } = wayOf(value);
    const told = warnedAt(value, chosenType(check), at);
    judgeTold("chosen check", value, told);
    // A union alone misses a swap.
    if (!told || neverRuns(value)) continue;
    for (const { call, kind } of literalCalls(value)) {
      if (call?.kind !== "callExpression") continue;
      const number = core.calls.numbers.get(call);
      if (Array.isArray(number)) continue;
      const group = check.byCall.find((row) => row.numbers.includes(number));
      if (group === undefined) {
        note("P LOST", "no check group for a call", value);
        break;
      }
      if (kind && group.check !== null && !passes({ kind }, group.check.type)) {
        note(
          "P WRONG CALL",
          "chosen check: another call's kind",
          value,
          `call on line ${call.span.start.line + 1}`,
        );
        break;
      }
    }
  }
  /**
   * The kinds an add's value, or each of its batch, may hold at each path that its literals write out; a parameter
   * without a written type holds what its calls give it.
   */
  const heldBy = (call) => {
    const held = new Map();
    const followed = new Set();
    const value = bare(call.arguments[0].value);
    const isBatch = call.callee.property.name === "addAll";
    const pending =
      isBatch && isLiteral(value)
        ? value.elements.map((each) => [bare(each), ""])
        : [[value, "", isBatch]];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      const [node, path, ofElements = false] = next;
      const of = node.kind === "identifier" ? named(node) : undefined;
      if (
        of?.kind === "functionParameter" &&
        of.typeAnnotation === null &&
        syntax.storesInto(of).length === 0 &&
        syntax.givenTo(of).length > 0
      ) {
        const seen = `${fileOf.get(of)}:${of.span.start.offset}${path}`;
        if (!followed.has(seen))
          for (const each of syntax.givenTo(of)) pending.push([bare(each), path, ofElements]);
        followed.add(seen);
        continue;
      }
      const type = typeOfText(typeText(node));
      const kinds = held.get(path) ?? new Set();
      held.set(path, kinds);
      const read = ofElements ? (type.element ?? { kind: "unknown" }) : type;
      for (const { kind } of read.kind === "union" ? read.members : [read])
        if (kind !== "null") kinds.add(kind === "integer" ? "number" : kind);
      if (node.kind === "objectLiteral")
        for (const each of node.properties)
          pending.push([bare(each.value), `${path}.${each.name.name}`]);
    }
    return held;
  };
  /** Whether two adds may hold values of another kind at a path both have (r4-559: `null` settles nothing). */
  const mayDiffer = (one, other) => {
    const there = heldBy(other);
    return [...heldBy(one)].some(([path, kinds]) => {
      const others = there.get(path) ?? new Set();
      const all = new Set([...kinds, ...others]);
      return kinds.size > 0 && others.size > 0 && (all.size > 1 || all.has("unknown"));
    });
  };
  /** Whether `other` may add to the list that `binding` holds before `call` does; by the text, and round a loop. */
  const mayComeBefore = (other, call, binding) => {
    const around = functionAround(call);
    if (around !== functionAround(other) || around !== functionAround(binding)) return true;
    if (other === call && call.callee.property.name === "addAll") return true;
    if (other.span.start.offset < call.span.start.offset) return true;
    for (let at = parent.get(call); at != null && at !== around; at = parent.get(at))
      if (
        ["repeatStatement", "forStatement", "whileStatement"].includes(at.kind) &&
        at.span.start.offset > binding.span.start.offset &&
        fileOf.get(at) === fileOf.get(other) &&
        at.span.end.offset >= other.span.end.offset
      )
        return true;
    return false;
  };
  for (const [call, { type }] of maps.add) {
    if (type !== undefined) judgeStore(call, "add", type);
    const root = bare(call.callee.object);
    const of = root.kind === "identifier" ? named(root) : undefined;
    const adds =
      of === undefined
        ? []
        : syntax
            .storesInto(of)
            .filter(({ store, path }) => path === "[]" && store.kind === "callExpression");
    // (an add whose earlier items cannot be of another kind owes no warning, #6090)
    judgeTold(
      "add comparison",
      call,
      warnedOf(call.arguments[0].value, "add") ||
        (of !== undefined &&
          !adds.some(
            ({ store }) =>
              !neverRuns(store) && mayComeBefore(store, call, of) && mayDiffer(call, store),
          )),
    );
  }
  return finds;
}
