import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import baseTest from "node:test";

import {
  CheckpointError,
  serializeValidatedRuntimeJsonWithin,
} from "../../src/runtime/snapshot/checkpoint-json.js";
import { freshPlay, playValid } from "../helpers/runtime/emitted-play.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/**
 * Runs `write` while `Object.prototype` has a `toJSON` getter and `Array.prototype` a `toJSON` method, which make
 * the save's writer use its iterative writer. Both count every use and are removed afterwards.
 */
function withInheritedToJson<T>(write: () => T): { readonly result: T; readonly uses: number } {
  let uses = 0;
  Object.defineProperty(Object.prototype, "toJSON", {
    configurable: true,
    get() {
      uses += 1;
      return undefined;
    },
  });
  Object.defineProperty(Array.prototype, "toJSON", {
    configurable: true,
    writable: true,
    value() {
      uses += 1;
      return "hooked";
    },
  });
  try {
    return { result: write(), uses };
  } finally {
    Reflect.deleteProperty(Object.prototype, "toJSON");
    Reflect.deleteProperty(Array.prototype, "toJSON");
  }
}

/** A save's JSON from both writers: native, and iterative while inherited hooks are present. */
function bothWriters(save: () => string): { readonly native: string; readonly iterative: string } {
  return { native: save(), iterative: withInheritedToJson(save).result };
}

test("a save's JSON matches native ordering, escaping, and numeric representation", async () => {
  // Not asserted: that the save's field check, before the writer, reads no inherited toJSON (#5466).
  const scalars = [
    null,
    true,
    false,
    0,
    -0,
    1e-7,
    1e21,
    Number.MIN_VALUE,
    Number.MAX_VALUE,
    'quote" slash\\ controls\b\f\n\r\t\u0000 Unicode 😀 lone \ud800',
  ];
  const globals = Object.fromEntries(scalars.map((value, index) => [`value${index}`, value]));
  const { session } = await freshPlay("exit", { globals });
  const { native, iterative } = bothWriters(() => session.exportSave());
  assert.equal(native, JSON.stringify(JSON.parse(native)));
  assert.equal(iterative, native);
  // EVIDENCE: validation: the save's state holds its globals as name and value rows.
  const saved = JSON.parse(native) as { state: { globals: unknown } };
  assert.deepEqual(
    saved.state.globals,
    scalars.map((value, index) => ({
      name: `value${index}`,
      value: Object.is(value, -0) ? 0 : value,
    })),
  );
});

test("both writers give the same bytes for a suspended session's save", async () => {
  // Not asserted: that the save's field check, before the writer, reads no inherited toJSON (#5466).
  const source = [
    'speaker vera { title: "Miss" }',
    'let record = { items: [1, 2.5, -0], note: "line\\nbreak" }',
    "function pause(seconds = 1) {\n  wait seconds s\n  return seconds\n}",
    "repeat 2 {",
    '  say as vera "round ${pause()}"',
    "}",
    "exit",
  ].join("\n");
  const { session, restore } = await freshPlay(source);
  session.run();
  assert.equal(session.view().status, "waiting");
  assert.equal(session.inspectState().chain.length, 2);
  const { native, iterative } = bothWriters(() => session.exportSave());
  assert.equal(iterative, native);
  const restored = restore(native);
  assert.equal(restored.exportSave(), native);
  // The restored call and loop go on: the first round's wait ends, and the second round waits.
  restored.observeTime(1000);
  assert.deepEqual(
    restored.run().events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
    ["round 1"],
  );
  assert.equal(restored.view().status, "waiting");
  assert.equal(restored.inspectState().chain.length, 2);
});

test("a toJSON hook that captured arrays copied when the runtime loaded is not consulted", () => {
  const sessionUrl = new URL("../../src/runtime/chain/session.js", import.meta.url).href;
  const compilerUrl = new URL("../../src/compiler.js", import.meta.url).href;
  const buildUrl = new URL("../helpers/type-core/emitted-build.js", import.meta.url).href;
  const source = 'let values = [[1, 2], [3]]\nlet words = ["a", "b"]\nexit';
  // Captured arrays copy Array.prototype as it was when the runtime loaded, so the hook outlives its removal there.
  const script = `
    import assert from 'node:assert/strict';
    let uses = 0;
    Array.prototype.toJSON = function () { uses += 1; return 'hooked'; };
    const { createFreshGeneratedSession } = await import(${JSON.stringify(sessionUrl)});
    const { compileSource } = await import(${JSON.stringify(compilerUrl)});
    const { emittedBuild } = await import(${JSON.stringify(buildUrl)});
    delete Array.prototype.toJSON;
    const plan = compileSource(${JSON.stringify(source)}).plan;
    const session = createFreshGeneratedSession(emittedBuild(plan), {
      baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0,
    });
    session.run();
    const encoded = session.exportSave();
    assert.equal(uses, 0);
    process.stdout.write(encoded);
  `;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    timeout: 60_000,
  });
  assert.equal(child.status, 0, child.stderr || String(child.error));
  assert.equal(child.stdout, playValid(source).session.exportSave());
});

test("JSON longer than a text can be fails with TSK004 from either writer, in every host", (context) => {
  const { session } = playValid('let items = ["a", "b"]\nlet pick = askChoice "One", "Two"\nexit');
  assert.equal(session.view().status, "waiting");
  const json = session.exportSave();
  // EVIDENCE: validation: a save's text is JSON, which the writers write again as plain data.
  const save: unknown = JSON.parse(json);
  const tooLarge = (error: unknown) =>
    error instanceof CheckpointError &&
    error.info.code === "TSK004" &&
    error.info.path === "$" &&
    error.message ===
      "The state is too large to save: as text it would be longer than the limit of 536,870,888 characters.";
  // A limit one shorter than the JSON: the native writer checks the text it wrote, the iterative one counts as it goes.
  assert.equal(serializeValidatedRuntimeJsonWithin(save, json.length), json);
  assert.throws(() => serializeValidatedRuntimeJsonWithin(save, json.length - 1), tooLarge);
  const iterative = (limit: number) =>
    withInheritedToJson(() => serializeValidatedRuntimeJsonWithin(save, limit)).result;
  assert.equal(iterative(json.length), json);
  assert.throws(() => iterative(json.length - 1), tooLarge);
  // V8 cannot build such a text at all; its own error becomes TSK004 too.
  const stringify = JSON.stringify;
  context.mock.method(JSON, "stringify", (value: unknown, ...rest: []) => {
    if (typeof value === "object" && value !== null && "format" in value)
      throw new RangeError("Invalid string length");
    return stringify(value, ...rest);
  });
  assert.throws(() => session.exportSave(), tooLarge);
});

test("deep lists and sets from the host, objects from the source, save and resume with a constrained stack", () => {
  const sessionUrl = new URL("../../src/runtime/chain/session.js", import.meta.url).href;
  const compilerUrl = new URL("../../src/compiler.js", import.meta.url).href;
  const buildUrl = new URL("../helpers/type-core/emitted-build.js", import.meta.url).href;
  const script = `
    import assert from 'node:assert/strict';
    const { createFreshGeneratedSession, restoreGeneratedSession } = await import(${JSON.stringify(sessionUrl)});
    const { compileSource } = await import(${JSON.stringify(compilerUrl)});
    const { emittedBuild } = await import(${JSON.stringify(buildUrl)});
    const quick = { baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 };
    for (const kind of ['list', 'object', 'set']) {
      // A host list or set compiles the same source at every depth, so it is checked at the deepest.
      for (const depth of kind === 'object' ? [256, 1024, 2048] : [2048]) {
        // A list or set past the analysis's value depth comes from the host; an object nests in the source.
        let incoming = 1;
        if (kind !== 'object') for (let level = 0; level < depth; level += 1) incoming = { kind, items: [incoming] };
        const expression = kind === 'object' ? '{ value: '.repeat(depth) + '1' + ' }'.repeat(depth) : 'incoming';
        const compiled = compileSource('let value = ' + expression + '\\nlet next = random()\\nsay next\\nexit', { globals: ['incoming'] });
        assert.equal(compiled.diagnostics.length, 0);
        assert.ok(compiled.plan);
        const build = emittedBuild(compiled.plan, 'debug');
        const session = createFreshGeneratedSession(build, { seed: 12345, globals: { incoming }, ...quick });
        // Stopped before the second statement, once the deep value is bound.
        session.step();
        session.run();
        session.step();
        assert.equal(session.statementStop()?.instruction, 1);
        const encoded = session.exportSave();
        const restored = restoreGeneratedSession(build, encoded);
        assert.equal(restored.exportSave(), encoded);
        let leaf = restored.inspectState().chain[0].bindings.find((binding) => binding.name === 'value').value;
        let measured = 0;
        while (leaf && typeof leaf === 'object') {
          assert.equal(leaf.kind, kind);
          leaf = kind === 'object' ? leaf.properties[0].value : leaf.items[0];
          measured++;
        }
        assert.equal(measured, depth);
        assert.equal(leaf, 1);
        const direct = session.runOn();
        const resumed = restored.runOn();
        assert.equal(restored.view().status, 'halted');
        assert.deepEqual(resumed.events, direct.events);
        assert.equal(restored.exportSave(), session.exportSave());
        console.log(JSON.stringify({ kind, depth, bytes: encoded.length }));
      }
    }
    // A host's set nested 1,024 deep, each level beside a list: its save restores it, a read of it is a frozen copy,
    // and every restored or forked session continues as the original does.
    const compiled = compileSource('let copy = incoming\\nwait 1 s\\nexit', { globals: ['incoming'] });
    assert.ok(compiled.plan);
    let incoming = 1;
    for (let level = 0; level < 1024; level += 1)
      incoming = { kind: 'set', items: [{ kind: 'list', items: [level] }, incoming] };
    const build = emittedBuild(compiled.plan);
    const original = createFreshGeneratedSession(build, { globals: { incoming }, ...quick });
    original.run();
    assert.equal(original.view().status, 'waiting');
    const canonical = original.exportSave();
    const sessions = [original, restoreGeneratedSession(build, canonical), original.fork()];
    let levels;
    for (const session of sessions) {
      let parent = session.inspectState().globals.find((binding) => binding.name === 'incoming').value;
      levels = 1;
      while (typeof parent.items[1] === 'object') { parent = parent.items[1]; levels++; }
      assert.equal(levels, 1024);
      assert.deepEqual(parent.items, [{ kind: 'list', items: [0] }, 1]);
      assert.ok(Object.isFrozen(parent.items));
    }
    let final;
    for (const session of sessions) {
      assert.equal(session.exportSave(), canonical);
      session.observeTime(1000);
      session.run();
      assert.equal(session.view().status, 'halted');
      const bytes = session.exportSave();
      if (final === undefined) final = bytes;
      else assert.equal(bytes, final);
    }
    console.log(JSON.stringify({ kind: 'host set', depth: levels, bytes: canonical.length }));
  `;
  const child = spawnSync(
    process.execPath,
    ["--stack-size=256", "--input-type=module", "-e", script],
    { encoding: "utf8", timeout: 60_000 },
  );
  assert.equal(child.status, 0, child.stderr || String(child.error));
  assert.equal(child.stdout.trim().split("\n").length, 6);
});
