import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import { createFreshGeneratedSession } from "../../../src/runtime/chain/session.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { COLLIDING_A, COLLIDING_B } from "../../helpers/colliding-texts.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

test("fresh global initialization preserves imported value kinds in binding order", async () => {
  // Hosts may pass null-prototype dictionaries.
  const globals: Record<string, SerializableRuntimeValue> = Object.assign(Object.create(null), {
    title: "Session",
    count: 3,
    enabled: false,
    missing: null,
    tags: { kind: "list", items: ["a", 1] },
    profile: { kind: "object", properties: [{ name: "level", value: 2 }] },
  });

  const compiled = compileSource("exit", { globals: Object.keys(globals) });
  assert.deepEqual(compiled.diagnostics, []);
  const plan = compiled.plan!;
  const session = createFreshGeneratedSession(await loadPlay(plan, generateJavaScript(plan)), {
    globals,
  });

  assert.deepEqual(
    session.inspectState().globals.map(({ name, value }) => ({ name, value })),
    [
      { name: "title", value: "Session" },
      { name: "count", value: 3 },
      { name: "enabled", value: false },
      { name: "missing", value: null },
      { name: "tags", value: { kind: "list", items: ["a", 1] } },
      { name: "profile", value: { kind: "object", properties: [{ name: "level", value: 2 }] } },
    ],
  );
});

test("a host global of sets whose members share a print reaches the script whole, and a duplicate is refused", async () => {
  const source = "for group in incoming {\n    say group\n}\nexit";
  const compiled = compileSource(source, { globals: ["incoming"] });
  // The host's value is checked when the loop starts, with the warning of that check (V30 §13).
  assert.deepEqual(
    compiled.diagnostics.map(({ severity, code, span }) => [
      severity,
      code,
      source.slice(span.start.offset, span.end.offset),
    ]),
    [["warning", "TSV012", "incoming"]],
  );
  const list = (text: string): SerializableRuntimeValue => ({ kind: "list", items: [text] });
  const set = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
    kind: "set",
    items,
  });
  const plan = compiled.plan!;
  const build = await loadPlay(plan, generateJavaScript(plan));
  const start = (incoming: SerializableRuntimeValue) =>
    createFreshGeneratedSession(build, {
      globals: { incoming },
      baseDelayMs: 0,
      delayPerWordMs: 0,
      delayPerCharacterMs: 0,
    });

  const incoming = set(
    set(list(COLLIDING_A)),
    set(list(COLLIDING_B)),
    set(list(COLLIDING_A), list(COLLIDING_B)),
  );
  const session = start(incoming);
  const { events } = session.run();
  assert.equal(session.view().status, "halted");
  const [a, b] = [JSON.stringify(COLLIDING_A), JSON.stringify(COLLIDING_B)];
  assert.deepEqual(
    events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
    [`[[${a}]]`, `[[${b}]]`, `[[${a}], [${b}]]`],
  );

  assert.throws(
    () => start(set(list(COLLIDING_A), list(COLLIDING_B), list(COLLIDING_A))),
    (error: unknown) =>
      error instanceof TypeError &&
      error.message === "globals.incoming.items contains a duplicate member.",
  );
});
