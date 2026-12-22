// The kinds a `say` shows on the candidate route (V30 §16, #4723): a say of each kind's value through a parameter that
// also takes text (a timer or media through one of its written type) plans as today's checker does in every held mode,
// and runs to its text where its entry states one. A say's literal of each kind that has one, and its typed ingress of
// each kind a host can give, are swept by `type-core-declared-positions`.

import assert from "node:assert/strict";
import test from "node:test";

import { compileProject, compileProjectWithBackend } from "../../../src/compiler.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import type { SyntaxKind } from "../../../src/type-inference/core/slice-syntax.js";
import type { ValueKind } from "../../../src/values/value-kinds.js";
import { answered } from "../../helpers/type-core/type-core-candidate-asks-setup.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";

/**
 * Each kind: what makes a value of it and the text V30 says a say shows (`null`: none stated, as V30 §35 gives the
 * player's local form, and not run); or, where the route takes no row that makes one, its written type at a parameter,
 * compiled only, or that row where it has none; or the issue that holds its refusal.
 */
const KINDS: Readonly<
  Record<
    ValueKind,
    | { readonly setup?: string; readonly value: string; readonly says: string | null }
    | { readonly written: string }
    | { readonly producer: SyntaxKind }
    | { readonly heldUnder: string }
  >
> = {
  integer: { value: "2", says: "2" },
  number: { value: "2.5", says: "2.5" },
  string: { value: '"t"', says: "t" },
  boolean: { value: "true", says: "true" },
  duration: { value: "90 seconds", says: "1 minute 30 seconds" },
  calendarDuration: { value: "1 calendar month", says: "1 calendar month" },
  angle: { value: "90 deg", says: "90°" },
  date: { value: 'toDate("2026-10-04")', says: null },
  time: { value: 'toTime("14:30")', says: null },
  datetime: { value: 'toDateTime("2026-10-04T14:30")', says: null },
  absoluteDateTime: { value: 'toAbsoluteDateTime("2026-10-04T12:30:00Z")', says: null },
  script: { value: 'findScripts(where: "hall")[0]', says: 'script("rooms/b.tease")' },
  regex: { value: "/a/", says: "/a/" },
  range: { value: "1..(2 + 1)", says: "1..3" },
  list: { value: "[90 seconds]", says: "[1 minute 30 seconds]" },
  set: { value: "set[1]", says: "[1]" },
  dict: { value: 'dict{ collar: "leather" }', says: 'dict{ "collar": "leather" }' },
  object: {
    value: '{ name: "Bo", day: toDate("2026-10-04") }',
    says: '{ name: "Bo", day: <date 2026-10-04> }',
  },
  speaker: { setup: "speaker anna { }\n", value: "anna", says: "<speaker anna>" },
  timer: { written: "timer" },
  media: { written: "media" },
  camera: { producer: "showCameraExpression" },
  permanentButton: { producer: "showPermanentButtonExpression" },
  messageHandle: { heldUnder: "#4478, type-core-candidate-say-values.test.ts" },
  null: { value: "null", says: "null" },
};

const files = (main: string) => [
  { path: "main.tease", source: `${main}exit\n` },
  { path: "rooms/b.tease", source: '---\ntags: "hall"\n---\nsay "b"\nexit\n' },
];
const said = (entry: (typeof KINDS)[ValueKind]): string | null =>
  "value" in entry
    ? `${entry.setup ?? ""}function show(x) {\n  say x\n}\nshow(${entry.value})\nshow("x")\n`
    : "written" in entry
      ? `function show(x: ${entry.written}) {\n  say x\n}\n`
      : null;

test("a say of each kind plans as today's in every held mode, and says V30 §16's text where it gives one", () => {
  for (const [kind, entry] of Object.entries(KINDS)) {
    const main = said(entry);
    if (main === null) continue;
    const project = files(main);
    const today = compileProject(project, { globals: ["hostValue"] });
    assert.ok(today.plan !== null, kind);
    if ("says" in entry && entry.says !== null) {
      const ran = answered(today.plan, 0);
      assert.ok(ran.includes(`[${entry.says} | x]`), `${kind}: ${ran}`);
    }
    for (const mode of HELD_MODES) {
      const own = mode.run(() =>
        compileProjectWithBackend(project, { globals: ["hostValue"] }, CORE_BACKEND),
      );
      assert.deepEqual(own.diagnostics, today.diagnostics, `${kind} ${mode.name}`);
      assert.deepEqual(own.plan, today.plan, `${kind} ${mode.name}`);
    }
  }
});
