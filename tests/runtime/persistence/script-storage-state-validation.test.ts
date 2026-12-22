import assert from "node:assert/strict";
import baseTest from "node:test";

import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import { freshPlay, playValid } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Script storage as a host gives it to a fresh generated session: each malformed form refused.

test("a fresh session refuses invalid external script storage", async () => {
  for (const [name, invalid] of [
    ["non-array", {}],
    ["null", null],
    ["non-string key", [{ key: 1, value: "value" }]],
    [
      "duplicate key",
      [
        { key: "k", value: 1 },
        { key: "k", value: 2 },
      ],
    ],
    ["top-level null", [{ key: "k", value: null }]],
    [
      "nested handle",
      [{ key: "k", value: { kind: "list", items: [{ kind: "timerHandle", timerId: 1 }] } }],
    ],
    // Unknown fields could otherwise carry a session-only value past the storable-value check.
    [
      "range with an extra field",
      [
        {
          key: "k",
          value: {
            kind: "range",
            start: 1,
            end: 3,
            inclusive: true,
            extra: { kind: "timerHandle", timerId: 1 },
          },
        },
      ],
    ],
    [
      "list with an extra field",
      [
        {
          key: "k",
          value: { kind: "list", items: [], extra: { kind: "mediaHandle", mediaId: 1 } },
        },
      ],
    ],
    [
      "object property with an extra field",
      [
        {
          key: "k",
          value: {
            kind: "object",
            properties: [
              {
                name: "n",
                value: 1,
                extra: { kind: "speakerReference", speakerId: 1, identifier: "s" },
              },
            ],
          },
        },
      ],
    ],
  ] as const) {
    await assert.rejects(
      freshPlay("exit", {
        // EVIDENCE: intentionally malformed host data exercises the public runtime validation boundary.
        scriptStorage: invalid as NonNullable<FreshRuntimeOptions["scriptStorage"]>,
      }),
      TypeError,
      name,
    );
  }
});

test("fresh storage accepts unordered entries, and a save keeps the sorted view", async () => {
  const { session, restore } = await freshPlay("wait 1 s\nexit", {
    persistentScriptStorage: true,
    scriptStorage: [
      { key: "z", value: 2 },
      { key: "a", value: 1 },
    ],
  });
  session.run();
  const { state } = session.inspectState();
  assert.deepEqual(state.scriptStorage, [
    { key: "a", value: 1 },
    { key: "z", value: 2 },
  ]);
  assert.equal(state.scriptStoragePersistent, true);
  assert.deepEqual(restore(session.exportSave()).inspectState(), session.inspectState());
});

const invalidPersistenceValues = [null, 0, "true", {}, []];

test("a fresh session refuses non-boolean storage persistence", async () => {
  for (const invalid of invalidPersistenceValues) {
    await assert.rejects(
      freshPlay("exit", {
        // EVIDENCE: intentionally malformed host option exercises the public validation boundary.
        persistentScriptStorage: invalid as NonNullable<
          FreshRuntimeOptions["persistentScriptStorage"]
        >,
      }),
      TypeError,
      JSON.stringify(invalid),
    );
  }
});

test("a builtin result with an unknown field on a tagged value fails as malformed data", () => {
  const result = playValid("let value = odd()\nexit", {
    builtins: {
      odd: () =>
        // EVIDENCE: the builtin deliberately returns a range with an unknown field for runtime rejection.
        ({ kind: "range", start: 1, end: 2, inclusive: true, extra: 1 }) as never,
    },
  });
  assert.equal(result.status, "failed");
  assert.equal(result.failure?.code, "TSR013");
});
