// A list, set or dict of records read by field (#5087; ADR 0021 rules 2.6 and 6.5, V30 §13 and §25):
// each element is repaired from the default's first element or value, at each collection level, an element of another
// kind takes it whole, and where the default has none that can supply a needed repair the whole default is given. The
// warnings name what the default supplied, after the default ran, at the call or the load.

import assert from "node:assert/strict";
import test from "node:test";

import type { InstructionPlan } from "../../../src/plan/model.js";
import {
  type GeneratedEvent,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { emittedBuild, emittedSession } from "../../helpers/type-core/emitted-build.js";
import {
  at,
  candidatePlan,
  object,
  pngDataUrl,
  stored,
  STORED,
  throughFileStore,
} from "../../helpers/type-core/type-core-discharge-runtime-setup.js";

const R = '{amount: 3, keep: "old"}';

/**
 * A warning as `CODE@start:end what`: the path the default supplied, `omitted <path>` for a field its record omits,
 * `abandoned <path>`, or `whole`; with `after N wait` where it came after the play's Nth wait.
 */
function warningText(event: GeneratedEvent, waits = 0): string[] {
  if (event.kind !== "developerWarning") return [];
  const path = /(?:reads|loaded with) '([^']+)'/.exec(event.message)?.[1];
  const what =
    path === undefined
      ? "whole"
      : event.message.includes("nothing to take it from")
        ? `abandoned ${path}`
        : event.message.includes("Its default has no")
          ? `omitted ${path}`
          : path;
  const after = waits === 0 ? "" : ` after ${waits} wait`;
  return [`${event.code}@${event.span.start.offset}:${event.span.end.offset} ${what}${after}`];
}

/**
 * `plan` played to its end with `hostValue` and the stored `k`, plainly and, where it waits, restored at each wait: what
 * it says and warns (`warningText`, each after the waits before it), and `k`'s stored value at the end. Both agree.
 */
function played(
  plan: InstructionPlan,
  hostValue: SerializableRuntimeValue,
  k?: SerializableRuntimeValue,
): { said: string[]; warnings: string[]; kept: SerializableRuntimeValue | undefined } {
  const build = emittedBuild(plan);
  const scriptStorage = k === undefined ? [] : [{ key: "k", value: k }];
  const play = (restores: boolean) => {
    let session = emittedSession(plan, "release", { globals: { hostValue }, scriptStorage });
    const events = [...session.run().events];
    const warnings = events.flatMap((event) => warningText(event));
    let waits = 0;
    while (session.view().status === "waiting") {
      if (restores) session = restoreGeneratedSession(build, session.exportSave());
      const action = session.view().foregroundAction;
      assert.ok(action?.kind === "delay", JSON.stringify(action));
      waits += 1;
      const later = [...session.observeTime(action.deadlineMs).events, ...session.run().events];
      events.push(...later);
      warnings.push(...later.flatMap((event) => warningText(event, waits)));
    }
    assert.equal(session.view().status, "halted", JSON.stringify(session.view().failure));
    return {
      said: events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
      warnings,
      kept: session.inspectState().state.scriptStorage.find((entry) => entry.key === "k")?.value,
      waits,
    };
  };
  const { waits, ...plain } = play(false);
  if (waits > 0) {
    const { waits: _, ...restored } = play(true);
    assert.deepEqual(restored, plain, "restored at each wait");
  }
  return plain;
}

test("fromJson reads each record of a list or dict by field, the default's first element or value its template, on both lowerings", () => {
  // [setup, default, JSON, what the script says, the warnings' paths]
  const rows: readonly (readonly [string, string, string, string, readonly string[]])[] = [
    // #5087's script: the wrong field from the template, its sibling kept
    [
      `let fallback: object[] = [${R}]\n`,
      "fallback",
      '[{"amount":"new","keep":"kept"}]',
      '[{"amount":3,"keep":"kept"}]',
      ["[0].amount"],
    ],
    // a missing field beside a wrong one, each named
    ["", `[${R}]`, '[{"amount":"new"}]', '[{"amount":3,"keep":"old"}]', ["[0].amount", "[0].keep"]],
    // the template is the first element, also past the default's end and where the default has one at that index
    [
      "",
      `[${R}, {amount: 9, keep: "nine"}]`,
      '[{"amount":1,"keep":"a"},{"amount":"x","keep":"b"},{"amount":"y","keep":"c"}]',
      '[{"amount":1,"keep":"a"},{"amount":3,"keep":"b"},{"amount":3,"keep":"c"}]',
      ["[1].amount", "[2].amount"],
    ],
    // a dict: a field of the wrong type from its first value, also for a key the default has or lacks; keys and their
    // order kept (a missing one is unproved under a dict place: the whole default, ruling 88022)
    [
      "",
      `dict {a: ${R}, b: {amount: 9, keep: "nine"}}`,
      '{"b":{"amount":"x","keep":"k"},"c":{"amount":"y","keep":"c"},"a":{"amount":5,"keep":"five"}}',
      '{"b":{"amount":3,"keep":"k"},"c":{"amount":3,"keep":"c"},"a":{"amount":5,"keep":"five"}}',
      ['["b"].amount', '["c"].amount'],
    ],
    ["", `dict {a: ${R}}`, '{"b":{"keep":"k"}}', '{"a":{"amount":3,"keep":"old"}}', ["whole"]],
    // an element of another kind takes the template whole; its neighbours stay
    [
      "",
      `[${R}]`,
      '[{"amount":1,"keep":"a"},"x"]',
      '[{"amount":1,"keep":"a"},{"amount":3,"keep":"old"}]',
      ["[1]"],
    ],
    // at each collection level, inside an object too
    [
      "",
      `[[${R}]]`,
      '[[{"amount":"x","keep":"k"}]]',
      '[[{"amount":3,"keep":"k"}]]',
      ["[0][0].amount"],
    ],
    [
      "",
      `{items: [${R}]}`,
      '{"items":[{"amount":"new","keep":"kept"}]}',
      '{"items":[{"amount":3,"keep":"kept"}]}',
      ["items[0].amount"],
    ],
    // optional types: a permitted null stays null
    [
      `let fallback: object?[] = [${R}]\n`,
      "fallback",
      '[{"amount":"x","keep":"k"},null]',
      '[{"amount":3,"keep":"k"},null]',
      ["[0].amount"],
    ],
    [
      `let fallback: object[]? = [${R}]\n`,
      "fallback",
      '[{"amount":"x","keep":"k"}]',
      '[{"amount":3,"keep":"k"}]',
      ["[0].amount"],
    ],
    // a default with no element when it runs: the whole default, one warning
    [
      "",
      `fromJson("[]", default: [${R}], files: false)`,
      '[{"amount":"x","keep":"k"}]',
      "[]",
      ["abandoned [0].amount"],
    ],
    // (an element of another kind needs the template the empty default lacks)
    ["", `fromJson("[]", default: [${R}], files: false)`, '["x"]', "[]", ["abandoned [0]"]],
    // a nullable object field read by its fields, as an object's (ADR 0021 rule 2.6)
    [
      'let t: object? = {pic: "", n: 0}\nlet fallback = [{inner: t, keep: "old"}]\n',
      "fallback",
      '[{"inner":{"pic":"retained","n":false},"keep":"input"}]',
      '[{"inner":{"pic":"retained","n":0},"keep":"input"}]',
      ["[0].inner.n"],
    ],
    // JSON of another kind: the whole default, warned when it is read
    ["", `[${R}]`, '{"amount":1}', '[{"amount":3,"keep":"old"}]', ["whole"]],
    ["", `[${R}]`, '[{"amount":1,"keep":"a"}]', '[{"amount":1,"keep":"a"}]', []],
  ];
  // every row inline; the first also through the file store, which lowers the default after it
  for (const [index, [setup, fallback, json, said, paths]] of rows.entries())
    for (const files of index === 0 ? ["", ", files: false"] : [", files: false"]) {
      const call = `fromJson(hostValue, default: ${fallback}${files})`;
      const source = `${setup}let v = toJson(${call}, files: false)\nsay v\nexit\n`;
      const where = at(source, call);
      assert.deepEqual(
        played(candidatePlan(source), json),
        { said: [said], warnings: paths.map((path) => `TSW020@${where} ${path}`), kept: undefined },
        source,
      );
    }
});

test("a default that runs instructions repairs after it ran, warning once at the call, restored at its wait", () => {
  const source = `function template(n) {\n  wait 1 s\n  return [{amount: n, keep: "old"}]\n}\nlet v = toJson(fromJson(hostValue, default: template(3), files: false), files: false)\nsay v\nexit\n`;
  const where = at(source, "fromJson(hostValue, default: template(3), files: false)");
  assert.deepEqual(played(candidatePlan(source), '[{"amount":"x","keep":"k"},"y"]'), {
    said: ['[{"amount":3,"keep":"k"},{"amount":3,"keep":"old"}]'],
    warnings: [`TSW020@${where} [0].amount after 1 wait`, `TSW020@${where} [1] after 1 wait`],
    kept: undefined,
  });
});

test("the file store keeps the files of kept fields only, and those of a reading its default cannot repair", () => {
  const fallback = '[{pic: "", pics: ["x"], n: 0}]';
  const nested = `let t: object[]? = ${fallback}\nif hostValue != "" {\n  t = null\n}\nlet d = [{items: t, keep: "old"}]\n`;
  for (const [setup, json, defaultValue, said, warnings] of [
    // `pic` kept and stored; `pics` holds a number, so the template's, and its picture is never stored
    [
      "",
      `[{"pic": "${pngDataUrl(1)}", "pics": ["${pngDataUrl(2)}", 7], "n": 5}]`,
      fallback,
      `[{"pic":"${STORED}","pics":["x"],"n":5}]`,
      ["[0].pics"],
    ],
    // no template when the default runs: the whole default, the file stored before it stays (#5087 comment 71574)
    [
      "",
      `[{"pic": "${pngDataUrl(1)}", "pics": [], "n": false}]`,
      `fromJson("[]", default: ${fallback}, files: false)`,
      "[]",
      ["abandoned [0].n"],
    ],
    // a nested list whose default is no list: the whole default, never a success that drops a stored file's part
    [
      nested,
      `[{"items": [{"pic": "${pngDataUrl(1)}", "pics": [], "n": false}], "keep": "input"}]`,
      "d",
      '[{"items":null,"keep":"old"}]',
      ["abandoned [0].items[0].n"],
    ],
  ] as const) {
    const call = `fromJson(hostValue, default: ${defaultValue})`;
    const source = `${setup}let v = toJson(${call}, files: false)\nsay v\nexit\n`;
    const plan = candidatePlan(source);
    for (const saves of [false, true]) {
      const run = throughFileStore(plan, json, { kind: "stored", references: [STORED] }, saves);
      assert.equal(run.stored, 1, source);
      assert.deepEqual(run.said, [said], source);
      assert.deepEqual(
        run.events.flatMap((event) => warningText(event)),
        warnings.map((path) => `TSW020@${at(source, call)} ${path}`),
        source,
      );
    }
  }
});

test("load reads a stored list, set or dict of records by the same rule, the stored value kept, with either default", () => {
  const amount = (n: unknown, keep: string) => stored({ amount: n, keep });
  const long = "k".repeat(1100);
  // [the default's type and value, the stored value, what the script says, the warnings' paths]
  const rows: readonly (readonly [
    string,
    string,
    SerializableRuntimeValue,
    string,
    readonly string[],
  ])[] = [
    [
      "list",
      `[${R}]`,
      stored([{ amount: "x", keep: "k" }, "y"]),
      '[{"amount":3,"keep":"k"},{"amount":3,"keep":"old"}]',
      ["[0].amount", "[1]"],
    ],
    // a set keeps its insertion order without duplicates once repaired
    [
      "set",
      `set[${R}]`,
      { kind: "set", items: [amount("x", "k"), amount(3, "k"), amount(4, "four")] },
      '[{"amount":3,"keep":"k"},{"amount":4,"keep":"four"}]',
      ["[0].amount"],
    ],
    [
      "dict",
      `dict {a: ${R}}`,
      { kind: "dict", entries: [{ key: "b", value: object({ amount: "x", keep: "k" }) }] },
      '{"b":{"amount":3,"keep":"k"}}',
      ['["b"].amount'],
    ],
    // (a key longer than a message's preview is clipped in the path, as a type check's is)
    [
      "long key",
      `dict {a: ${R}}`,
      { kind: "dict", entries: [{ key: long, value: object({ amount: "x", keep: "k" }) }] },
      `{${JSON.stringify(long)}:{"amount":3,"keep":"k"}}`,
      [`[${JSON.stringify(`${long.slice(0, 1024)}…`)}].amount`],
    ],
    [
      "empty",
      `fromJson("[]", default: [${R}], files: false)`,
      stored([{ other: 1 }]),
      "[]",
      ["abandoned [0].amount"],
    ],
    [
      // (ADR 0021 rule 1.4: a field only maybe present, which a missing one stays; one of the wrong type is supplied)
      "a field the template omits",
      '[{amount: 3, note: "t"}, {amount: 4, keep: "b"}]',
      stored([
        { amount: "x", note: 5 },
        { amount: 1, keep: 9 },
      ]),
      '[{"amount":3,"note":"t"},{"amount":1,"keep":9}]',
      ["[0].amount", "[0].note", "omitted [1].keep"],
    ],
    // (`n`, which every `inner` here has, is required where `inner` is present, though `inner` may be absent)
    [
      "below an optional field",
      "[{inner: {n: 3}, amount: 3}, {amount: 4}]",
      stored([{ inner: {}, amount: 5 }]),
      '[{"inner":{"n":3},"amount":5}]',
      ["[0].inner.n"],
    ],
    // (`n`, which the inner load's default always has, is required)
    [
      "a default a load gives",
      'load("d", default: [{n: 3}])',
      stored([{ other: 1 }]),
      '[{"other":1,"n":3}]',
      ["[0].n"],
    ],
  ];
  for (const [name, fallback, value, said, paths] of rows)
    // (the list row also with a default that waits, restored at its wait)
    for (const instructions of name === "list" ? [false, true] : [false]) {
      const defaultValue = instructions ? "template(0)" : fallback;
      const setup = instructions
        ? `function template(n) {\n  wait 1 s\n  return ${fallback}\n}\n`
        : "";
      const load = `load("k", default: ${defaultValue})`;
      const source = `${setup}let v = toJson(${load}, files: false)\nsay v\nexit\n`;
      assert.deepEqual(
        played(candidatePlan(source), null, value),
        {
          said: [said],
          warnings: paths.map(
            (path) => `TSW016@${at(source, load)} ${path}${instructions ? " after 1 wait" : ""}`,
          ),
          kept: value,
        },
        `${name}${instructions ? ", a default that runs instructions" : ""}`,
      );
    }
});

test("a record read by field whose default is no record when it runs takes the whole default", () => {
  const load = 'load("k", default: d)';
  const source = `let d = {a: 1}\nif hostValue == 1 {\n  d = null\n}\nlet v = toJson(${load}, files: false)\nsay v\nexit\n`;
  const kept = object({ b: 2 });
  assert.deepEqual(played(candidatePlan(source), 1, kept), {
    said: ["null"],
    warnings: [`TSW016@${at(source, load)} abandoned a`],
    kept,
  });
  assert.deepEqual(played(candidatePlan(source), 2, kept), {
    said: ['{"b":2,"a":1}'],
    warnings: [`TSW016@${at(source, load)} a`],
    kept,
  });
});

test("a stored element lacking a field its default's records may lack, or one the core cannot tell of, fits: the default does not run (ADR 0021 rule 1.4)", () => {
  // (`keep` one record lacks; a waiting function's result, whose records the core does not prove, `unproved`)
  for (const [setup, fallback, value] of [
    ["", '[{amount: 3}, {amount: 4, keep: "b"}]', { amount: 5 }],
    [
      'function template {\n  say "default"\n  wait 1 s\n  return [{amount: 3, keep: "b"}]\n}\n',
      "template()",
      { keep: "k" },
    ],
  ] as const) {
    const source = `${setup}let v = toJson(load("k", default: ${fallback}), files: false)\nsay v\nexit\n`;
    const kept = stored([value]);
    assert.deepEqual(played(candidatePlan(source), null, kept), {
      said: [JSON.stringify([value])],
      warnings: [],
      kept,
    });
  }
});

test("a default replaced before the load marks only what its current records lack: a stale record lacking a field is no witness (#5087)", () => {
  const STALE = '[{id: "template", items: [{id: "old"}]}, {id: "no-parent"}]';
  const kept = stored([{ id: "stored outer", items: [{ id: "stored" }] }]);
  // [the current records, what the script says, the warnings' paths]
  const rows: readonly (readonly [string, string, readonly string[]])[] = [
    // (`n` every current inner record has: required, supplied from the template)
    [
      '[{id: "template", items: [{id: "template", n: 7}]}, {id: "no-parent"}]',
      '[{"id":"stored outer","items":[{"id":"stored","n":7}]}]',
      ["[0].items[0].n"],
    ],
    // (a current inner record lacks `n`: it may be absent, and the stored value fits)
    [
      '[{id: "template", items: [{id: "template", n: 7}, {id: "other"}]}, {id: "no-parent"}]',
      '[{"id":"stored outer","items":[{"id":"stored"}]}]',
      [],
    ],
    // (required, but the first template has no `items` to supply it from: the whole default)
    [
      '[{id: "no-parent"}, {id: "template", items: [{id: "template", n: 7}]}]',
      '[{"id":"no-parent"},{"id":"template","items":[{"id":"template","n":7}]}]',
      ["abandoned [0].items[0].n"],
    ],
  ];
  for (const [current, said, paths] of rows) {
    const load = 'load("k", default: d)';
    const source = `let d = ${STALE}\nd = ${current}\nlet v = toJson(${load}, files: false)\nsay v\nexit\n`;
    assert.deepEqual(
      played(candidatePlan(source), null, kept),
      { said: [said], warnings: paths.map((path) => `TSW016@${at(source, load)} ${path}`), kept },
      current,
    );
  }
});

test("a property the core cannot prove reads as the base read it: a root record is supplied it, a JSON element misfits (#5087, #6033)", () => {
  // (a function's result: `n` and `m` unproved, so the root reader asks for both; `t(false)` supplies `m` after its
  // wait and omits `n`, which stays missing without a warning; the stored `keep` is kept)
  const load = 'load("k", default: t(false))';
  const setup =
    'function t(b) {\n  say "default"\n  wait 1 s\n  if b {\n    return {n: 1}\n  }\n  return {m: 2}\n}\n';
  const source = `${setup}let v = toJson(${load}, files: false)\nsay v\nexit\n`;
  const kept = stored({ keep: "k" });
  assert.deepEqual(played(candidatePlan(source), null, kept), {
    said: ["default", '{"keep":"k","m":2}'],
    warnings: [`TSW016@${at(source, load)} m after 1 wait`],
    kept,
  });
  // (a JSON element lacking an unproved field gives the whole default)
  const parse = "fromJson(hostValue, default: d, files: false)";
  const json = `let d = [{n: 1}]\nif hostValue == "x" {\n  d = [{n: 2}]\n}\nlet v = toJson(${parse}, files: false)\nsay v\nexit\n`;
  assert.deepEqual(played(candidatePlan(json), '[{"m":5}]'), {
    said: ['[{"n":1}]'],
    warnings: [`TSW020@${at(json, parse)} whole`],
    kept: undefined,
  });
});

test("a dict place in a default proves no presence under it: a stored element missing a field reads as the base read it (#5087, #6033, ruling 88022)", () => {
  const kept: SerializableRuntimeValue = {
    kind: "dict",
    entries: [{ key: "x", value: object({ id: "stored" }) }],
  };
  const source =
    'let v = toJson(load("k", default: dict {a: {id: "template", n: 7}}), files: false)\nsay v\nexit\n';
  assert.deepEqual(played(candidatePlan(source), null, kept), {
    said: ['{"x":{"id":"stored"}}'],
    warnings: [],
    kept,
  });
});
