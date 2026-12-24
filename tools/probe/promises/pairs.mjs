// A source's finds: the judge's over its compile, and the two hand-overs of its checks, to the lowering and to the game.

import { isDeepStrictEqual } from "node:util";

import { judge } from "./judge.mjs";

/** The maps of checks whose entries name their place (`TypeCheckPlan.place`). */
const PLACED = new Set(["cellChecks", "fallbackChecks", "partChecks", "addChecks"]);
/** The other tables that stop a game or give a parse its type: the keys that hold an entry in the game, and its value. */
const PLACELESS = {
  requireExisting: { keys: ["requireExisting"], value: () => true },
  indexChecks: { keys: ["indexCheck"], value: () => true },
  constantWrites: { keys: ["constantWrite"], value: (write) => write },
  expected: { keys: ["expected", "repair"], value: (type) => type },
};

/** Whether a find is a break: a promise, a check or a hand-over without its other side. */
export const broken = ({ verdict }) => !verdict.endsWith("ok");

/** Reads a source's finds with a built tree's own `compiler.js`, core `backend.js` and `generate.js` exports. */
export function pairReader({
  compileProjectWithBackend,
  CORE_BACKEND,
  CandidateOutsideSlice,
  generateJavaScript,
}) {
  /** One compile whose checks each carry a place of their own, and count who asks for them. */
  function compile(files, options) {
    let request;
    let outcome;
    const marks = [];
    const unasked = [];
    let places = 0;
    /** `entries`, a map or a set of checks, noting which `keys` the lowering asks for. */
    const watch = (label, entries, keys) => {
      const asked = new Set();
      for (const name of ["get", "has"]) {
        const read = entries[name]?.bind(entries);
        if (read !== undefined) entries[name] = (key) => (asked.add(key), read(key));
      }
      unasked.push(() => keys.filter((key) => !asked.has(key)).map((key) => ({ label, key })));
      return entries;
    };
    const placed = (label, map) => {
      const made = new Map();
      for (const [key, value] of map) {
        const place = `${label}#${(places += 1)}#`;
        const checks = [value].flat();
        if (key.kind !== "loadExpression" && checks.length > 0)
          marks.push({ label, key, place, checks });
        made.set(
          key,
          Array.isArray(value) ? value.map((each) => ({ ...each, place })) : { ...value, place },
        );
      }
      return watch(label, made, [...map.keys()]);
    };
    const handedOver = (label, entries) => {
      if (entries === undefined) return undefined;
      if (label === "calls") {
        const { kinds, numbers, checks } = entries;
        const made = new Map();
        for (const [key, { byCall }] of checks) {
          const place = `calls#${(places += 1)}#`;
          const groups = byCall.map(({ numbers, check }) => ({
            numbers,
            check: check === null ? null : { ...check, place },
          }));
          if (groups.some(({ check }) => check !== null)) marks.push({ label, key, place, groups });
          made.set(key, { byCall: groups });
        }
        return {
          kinds: watch("function kinds", new Map(kinds), [...kinds.keys()]),
          numbers: watch("call numbers", new Map(numbers), [...numbers.keys()]),
          checks: watch(label, made, [...checks.keys()]),
        };
      }
      if (PLACED.has(label)) return placed(label, entries);
      const copy = entries instanceof Map ? new Map(entries) : new Set(entries);
      if (label in PLACELESS)
        for (const [key, type] of entries.entries())
          marks.push({ label, key, value: PLACELESS[label].value(type) });
      return watch(label, copy, [...entries.keys()]);
    };
    const analyze = (asked) => {
      request = asked;
      marks.length = 0;
      unasked.length = 0;
      outcome = CORE_BACKEND.analyze(asked);
      const { checked } = outcome;
      const core = checked.coreChecks;
      return {
        ...outcome,
        facts: () => outcome.facts(),
        checked: {
          ...checked,
          runtimeChecks: placed("store", checked.runtimeChecks),
          coreChecks:
            core &&
            Object.fromEntries(
              Object.entries(core).map(([label, entries]) => [label, handedOver(label, entries)]),
            ),
        },
      };
    };
    const result = compileProjectWithBackend(files, options, { name: CORE_BACKEND.name, analyze });
    return {
      result,
      request,
      checked: outcome?.checked,
      facts: () => outcome.facts(),
      marks,
      unasked: () => unasked.flatMap((read) => read()),
    };
  }

  /** `compile`, with each name the compiler does not know declared a host global where the source names none. */
  function compiled({ files, source, globals, builtins = [] }) {
    const project = files ?? [{ path: "main.tease", source }];
    const options = { globals: globals ?? [], builtins };
    const made = compile(project, options);
    if (globals !== undefined) return made;
    const unknown = made.result.diagnostics
      .filter(({ code }) => code === "TSV002")
      .map(({ path, span }) =>
        project
          .find((file) => file.path === (path ?? "main.tease"))
          .source.slice(span.start.offset, span.end.offset),
      );
    return unknown.length === 0
      ? made
      : compile(project, { ...options, globals: [...new Set(unknown)] });
  }

  /** What one source gives: `null` where it gives no plan, else its finds, `{ verdict, group, line, why }`. */
  return function pairsOf(source) {
    let made;
    try {
      made = compiled(source);
    } catch (error) {
      // (the route's refusal, which the product's own compile gives as TSC014)
      if (error instanceof CandidateOutsideSlice) return null;
      throw error;
    }
    if (made.result.plan === null || made.checked === undefined) return null;
    const finds = judge(made);
    const found = (verdict, { label, key }) =>
      finds.push({
        verdict,
        group: `${label} @${key.kind}`,
        line: key.span.start.line + 1,
        why: "",
      });
    for (const each of made.unasked()) found("UNASKED", each);
    let game;
    try {
      game = generateJavaScript(made.result.plan).module;
    } catch (error) {
      finds.push({ verdict: "NO GAME", group: error.name, line: 1, why: error.message });
      return finds;
    }
    const held = heldIn(game);
    for (const mark of made.marks) {
      if (mark.place === undefined) {
        if (!held.takes(PLACELESS[mark.label].keys, mark.value))
          found(held.isRead ? "NOT IN THE GAME" : "UNREAD IN THE GAME", mark);
        continue;
      }
      const there = held.at(mark.place);
      if (!game.includes(mark.place)) found("NOT IN THE GAME", mark);
      else if (there.length === 0) found("UNREAD IN THE GAME", mark);
      else if (mark.groups !== undefined) {
        const uses = held.byCall(mark.place);
        if (uses.length === 0) found("UNREAD IN THE GAME", mark);
        else if (!uses.every((groups) => isDeepStrictEqual(groups, mark.groups)))
          found("OTHER IN THE GAME", mark);
      } else if (
        !mark.checks.every((plan) => there.some((run) => sameCheck(plan, run))) ||
        !there.every((run) => mark.checks.some((plan) => sameCheck(plan, run)))
      )
        found("OTHER IN THE GAME", mark);
    }
    return finds;
  };
}

/** What a generated module holds of the checks, read from its pool of constants and the code that names them. */
function heldIn(game) {
  const written = /^const K = JSON\.parse\((".*")\);$/m.exec(game);
  const pool = written === null ? [] : JSON.parse(JSON.parse(written[1]));
  const uses = game.matchAll(/(?:\brt\.(\w+)\()?\bK\[(\d+)\]/g).toArray();
  const byPlace = new Map();
  const byKey = [];
  pool.forEach((constant, index) => {
    const used = uses.filter(([, , at]) => Number(at) === index).length;
    const pending = [constant];
    for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
      if (at === null || typeof at !== "object") continue;
      if (typeof at.place === "string")
        byPlace.set(at.place, [...(byPlace.get(at.place) ?? []), at]);
      for (const [key, value] of Object.entries(at)) byKey.push({ key, value, left: used });
      pending.push(...Object.values(at));
    }
  });
  return {
    isRead: written !== null,
    /** The checks of a place. */
    at: (place) => byPlace.get(place) ?? [],
    /** Takes one use of `value` under one of `keys` out of the game; whether there was one left. */
    takes: (keys, value) => {
      const there = byKey.find(
        (each) => each.left > 0 && keys.includes(each.key) && isDeepStrictEqual(each.value, value),
      );
      if (there !== undefined) there.left -= 1;
      return there !== undefined;
    },
    /** A pool entry alone does not run. Compare every emitted use including the groups that skip the check. */
    byCall: (place) =>
      uses.flatMap(([, call, at]) => {
        const groups = pool[at]?.byCall;
        return call === "checkByCall" && groups?.some(({ check }) => check?.place === place)
          ? [groups]
          : [];
      }),
  };
}

/** Whether the game's check looks where the plan's does, and for its type. */
const sameCheck = (plan, run) =>
  ["path", "type"].every(
    (key) =>
      plan[key] === undefined || isDeepStrictEqual(run[key], JSON.parse(JSON.stringify(plan[key]))),
  );
