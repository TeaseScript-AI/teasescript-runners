import assert from "node:assert/strict";
import baseTest from "node:test";

import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import {
  type GeneratedBuild,
  loadBuild,
  type ProgramFunction,
  type Region,
} from "../../../src/runtime/chain/build.js";
import { readGeneratedSave, writeGeneratedSave } from "../../../src/runtime/chain/save.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import { type GeneratedLibrary, RUNTIME_ABI } from "../../../src/runtime/entries/library.js";
import { RuntimeDataError } from "../../../src/runtime/operations/support.js";
import { CheckpointError } from "../../../src/runtime/snapshot/checkpoint-json.js";
import { type SaveCodeIdentity, writeSave } from "../../../src/runtime/snapshot/save-envelope.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import {
  type WaitingFixture,
  waitingFixture,
} from "../../helpers/generated-waiting/waiting-side.js";
import { arrayVisits } from "./array-visits.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Saves of a session of generated code at its stops: written, read back and continued as their rows state.

const FRESH = { seed: 7 };

/** A session of `fixture` run to its first stop, with the deadline of each wait up to `observe` observed. */
function stopped(
  fixture: WaitingFixture,
  observe: number,
  fresh: Parameters<typeof createFreshGeneratedSession>[1] = FRESH,
): GeneratedRuntimeSession {
  const running = createFreshGeneratedSession(
    loadBuild(fixture.plan, fixture.table, fixture.program),
    fresh,
  );
  running.run();
  for (let turn = 0; turn < observe; turn += 1) {
    const action = running.view().foregroundAction;
    assert.ok(action !== null && (action.kind === "delay" || action.kind === "chatPacingGate"));
    running.observeTime(action.deadlineMs);
    running.run();
  }
  return running;
}

/** The build the generator makes of `source`, given the host global names `globals`, with the warnings `warnings`. */
async function generated(
  source: string,
  globals: readonly string[] = [],
  warnings: readonly string[] = [],
): Promise<GeneratedBuild<GeneratedLibrary>> {
  const plan = compileValidPlan(source, { globals: [...globals] }, warnings);
  const { module, table } = generateJavaScript(plan);
  const imported: unknown = await import(
    `data:text/javascript;base64,${Buffer.from(module).toString("base64")}`
  );
  assert.ok(typeof imported === "object" && imported !== null && "default" in imported);
  // EVIDENCE: `PROGRAM_HEAD` writes `program(rt)` as the module's default export.
  return loadBuild(plan, table, imported.default as ProgramFunction<GeneratedLibrary>);
}

/** Observes the deadline of the session's delay or reading time. */
function observeDeadline(running: GeneratedRuntimeSession): void {
  const action = running.view().foregroundAction;
  assert.ok(action !== null && (action.kind === "delay" || action.kind === "chatPacingGate"));
  running.observeTime(action.deadlineMs);
}

/** A save's plain data, as a test edits it. */
type Data = Record<string | number, unknown>;

/** The object or list at `path` in `root`, a save's plain data. */
function at(root: unknown, ...path: readonly (string | number)[]): Data {
  let node = root;
  for (const key of path) {
    assert.ok(typeof node === "object" && node !== null, `no ${String(key)}`);
    // EVIDENCE: validation: the assert above checks that the save holds an object or a list here.
    node = (node as Data)[key];
  }
  assert.ok(typeof node === "object" && node !== null);
  // EVIDENCE: validation: the assert above checks that the save holds an object or a list here.
  return node as Data;
}

/** The list at `path` in `root`, a save's plain data. */
function list(root: unknown, ...path: readonly (string | number)[]): unknown[] {
  const node: unknown = at(root, ...path);
  assert.ok(Array.isArray(node));
  return node;
}

/** Asserts that restoring `text` on `fixture`'s build is refused with `code`, its message matching `message`. */
function refused(fixture: WaitingFixture, text: string, code: string, message: RegExp): void {
  const build = loadBuild(fixture.plan, fixture.table, fixture.program);
  assert.throws(
    () => restoreGeneratedSession(build, text),
    (error: unknown) =>
      error instanceof CheckpointError && error.info.code === code && message.test(error.message),
  );
}

test("at maxCallDepth 1 a callee waiting is restored again and again, then its call fails as today", async () => {
  const fixture = await waitingFixture("depth");
  const fresh = { ...FRESH, maxCallDepth: 1 };
  let running = stopped(fixture, 0, fresh);
  const build = loadBuild(fixture.plan, fixture.table, fixture.program);
  for (let again = 0; again < 3; again += 1)
    running = restoreGeneratedSession(build, running.exportSave());
  assert.deepEqual(
    running.inspectState().chain.map(({ kind, place }) => [kind, place]),
    [
      ["root", 0],
      ["function", 23],
    ],
  );
  observeDeadline(running);
  running.run();
  assert.equal(running.view().failure?.code, "TSR047");
});

test("doubling the frames a save holds at a call from 128 to 256 multiplies the restore's counted array visits by at most 2.5", async () => {
  // `down(n)` calls `down(n - 1)` unless `n` is 0, which waits: `h` frames stand at their call above it.
  const build = await generated(
    "function down(n) {\n  if n == 0 {\n    wait 1 s\n    return 0\n  }\n  let x = down(n - 1)\n  return x\n}\nlet r = down(h)\nexit",
    ["h"],
  );
  /** The counted array visits of a restore of the save where `copies` frames of `down` stand at its call. */
  const visits = (copies: number): number => {
    const running = createFreshGeneratedSession(build, {
      ...FRESH,
      maxCallDepth: 1000,
      globals: { h: copies },
    });
    running.run();
    const text = running.exportSave();
    const restored: GeneratedRuntimeSession[] = [];
    const count = arrayVisits(() => {
      restored.push(restoreGeneratedSession(build, text));
    });
    // The restore that was counted holds the root, the copies and `down(0)`.
    assert.equal(restored[0]?.inspectState().chain.length, copies + 2);
    assert.ok(count > 0);
    return count;
  };
  const [shallow, deep] = [visits(128), visits(256)];
  assert.ok(deep <= 2.5 * shallow, `${shallow} visits with 128 copies, ${deep} with 256`);
});

/** The counted array visits of a restore of `text` on `build`, which saves again as `text`. */
function restoreVisits(build: GeneratedBuild<GeneratedLibrary>, text: string): number {
  const restored: GeneratedRuntimeSession[] = [];
  const counted = arrayVisits(() => {
    restored.push(restoreGeneratedSession(build, text));
  });
  assert.equal(restored[0]?.exportSave(), text);
  return counted;
}

/** `restoreVisits` of `source`'s session saved at its first stop; `source` gives `warnings`. */
async function stopVisits(source: string, warnings: readonly string[] = []): Promise<number> {
  const build = await generated(source, [], warnings);
  const running = createFreshGeneratedSession(build, FRESH);
  running.run();
  return restoreVisits(build, running.exportSave());
}

/** A list of `width` zeros, as source. */
const ballast = (width: number): string => `[${Array(width).fill(0).join(", ")}]`;

test("adding 24 held handles to 8 increases extra restore visits from wider ballast by less than one pass", async () => {
  /** A restore's visits at the wait of `count` calls, each holding a handle into `root.target[0]`. */
  const visits = (count: number, width: number): Promise<number> => {
    // `layer(i)` stores into `root.target[0].n` the value of the next layer's call; the last calls `bottom`, which waits.
    const layers = Array.from(
      { length: count },
      (_, i) =>
        `function layer${i} {\n  root.target[0].n = ${i === count - 1 ? "bottom" : `layer${i + 1}`}()\n  return 1\n}`,
    );
    return stopVisits(
      `global root = { target: [{ n: 0 }], ballast: ${ballast(width)} }\nfunction bottom {\n  wait 1 ms\n  return 1\n}\n${layers.join("\n")}\nlet r = layer0()\nexit`,
    );
  };
  // What the ballast's other 504 items cost a restore, at 8 handles and at two doublings of them.
  const extras: number[] = [];
  for (const count of [8, 32]) extras.push((await visits(count, 512)) - (await visits(count, 8)));
  // 24 more handles increase that difference by less than one pass over the extra items.
  assert.ok(extras[1]! - extras[0]! < 504, `${extras.join(", ")} more visits at 8 and 32 handles`);
});

test("holding handles into 16 calls' own roots adds less than one pass over one root's ballast to a restore's extra visits from wider ballast", async () => {
  /** A restore's visits at the wait of 16 calls, each with its own copy of `rows`, `held` or not. */
  const visits = (held: boolean, width: number): Promise<number> => {
    // `hold(i)` copies `rows` into `local`, then stores into `local.first[0].n` the value of the next call, holding a
    // handle while it runs, or 1 before it; the last calls `bottom`, which waits.
    const layers = Array.from({ length: 16 }, (_, i) => {
      const next = i === 15 ? "bottom" : `hold${i + 1}`;
      const body = held
        ? `local.first[0].n = ${next}()`
        : `local.first[0].n = 1\n  let later = ${next}()`;
      return `function hold${i} {\n  let local = rows\n  ${body}\n  return 1\n}`;
    });
    // Each call's `local` and `local.first` are of a type known only when the script runs.
    return stopVisits(
      `global rows = { first: [{ n: 0 }], ballast: ${ballast(width)} }\nfunction bottom {\n  wait 1 ms\n  return 1\n}\n${layers.join("\n")}\nlet r = hold0()\nexit`,
      Array<string>(32).fill("TSV043"),
    );
  };
  // What the ballast's other 248 items cost a restore, with and without the handles.
  const extras: number[] = [];
  for (const held of [false, true])
    extras.push((await visits(held, 256)) - (await visits(held, 8)));
  assert.ok(
    extras[1]! - extras[0]! < 248,
    `${extras.join(", ")} more visits without and with the handles`,
  );
});

test("widening a binding root adds less than one ballast pass more than widening a slot root", async () => {
  /**
   * A restore's visits at `g`'s wait, where main holds a handle into `box`, which its activation record binds, and `f`
   * one into its slot `v`, each with a list of zeros that wide.
   */
  const visits = (boxWidth: number, slotWidth: number): Promise<number> =>
    stopVisits(
      `let box = { n: 0, ballast: ${ballast(boxWidth)} }\nfunction g {\n  wait 1 ms\n  return 1\n}\nfunction f {\n  let v = { n: 0, ballast: ${ballast(slotWidth)} }\n  v.n = g()\n  return 1\n}\nbox.n = f()\nexit`,
    );
  // What 1,016 more items cost a restore in the binding's root and in the slot's.
  const narrow = await visits(8, 8);
  const [binding, slot] = [(await visits(1024, 8)) - narrow, (await visits(8, 1024)) - narrow];
  assert.ok(
    binding - slot < 1016,
    `${binding} more visits in the binding's root, ${slot} in the slot's`,
  );
});

test("a fork and a restore of one session at a stop give equal states: a callee above its caller, a loop's source from its position on", async () => {
  for (const [name, observe] of [
    ["callee-waits", 0],
    ["walk", 1],
    ["shared", 0],
  ] as const) {
    const fixture = await waitingFixture(name);
    const running = stopped(fixture, observe);
    const build = loadBuild(fixture.plan, fixture.table, fixture.program);
    assert.deepEqual(
      restoreGeneratedSession(build, running.exportSave()).inspectState(),
      running.fork().inspectState(),
      name,
    );
  }
});

test("a session saved where it runs on after a settlement is restored as it was and continues as its fork does", async () => {
  for (const name of ["wait", "callee-waits", "walk"]) {
    const fixture = await waitingFixture(name);
    const running = stopped(fixture, 0);
    observeDeadline(running);
    assert.equal(running.view().status, "running", name);
    const build = loadBuild(fixture.plan, fixture.table, fixture.program);
    const restored = restoreGeneratedSession(build, running.exportSave());
    const fork = running.fork();
    assert.deepEqual(restored.inspectState(), fork.inspectState(), name);
    restored.run();
    fork.run();
    assert.deepEqual(restored.inspectState(), fork.inspectState(), name);
  }
});

test("a restored callee shares its caller's activation record, as the frames it was saved from did", async () => {
  const fixture = await waitingFixture("shared");
  const build = loadBuild(fixture.plan, fixture.table, fixture.program);
  const running = restoreGeneratedSession(build, stopped(fixture, 0).exportSave());
  const [main, mark] = running.inspectState().chain;
  assert.equal(mark?.bindings, main?.bindings);
  observeDeadline(running);
  running.run();
  assert.deepEqual(running.inspectState().chain[0]?.bindings, [{ name: "seen", value: "tick" }]);
});

test("a save of another plan, generator or engine interface is refused by its code identity before its state is read", async () => {
  const fixture = await waitingFixture("wait");
  const save = stopped(fixture, 0).exportSave();
  // The status overflows to Infinity, which plain-data capture and the generated-state reader both refuse.
  const other = (key: string, value: unknown) => {
    const parsed: unknown = JSON.parse(save);
    at(parsed, "code")[key] = value;
    at(parsed, "state").status = "non-finite";
    return JSON.stringify(parsed).replace('"status":"non-finite"', '"status":1e400');
  };
  refused(fixture, other("plan", `sha256:${"0".repeat(64)}`), "TSK006", /other code/);
  refused(fixture, other("generator", 999), "TSK006", /other code/);
  // An older interface is a save written before an entry's contract changed: its code reads the entries otherwise.
  for (const runtimeAbi of [RUNTIME_ABI - 1, RUNTIME_ABI + 1])
    refused(
      fixture,
      other("runtimeAbi", runtimeAbi),
      "TSK005",
      new RegExp(`engine interface ${runtimeAbi};`, "u"),
    );
});

test("a frame that names its function or block by anything but the number is refused as the save is read", async () => {
  // A timer's block waits above a function's wait that it interrupted.
  const fixture = await waitingFixture("block-depth");
  const build = loadBuild(fixture.plan, fixture.table, fixture.program);
  const running = createFreshGeneratedSession(build, FRESH);
  running.run();
  running.observeTime(1_000);
  running.run();
  const save = running.exportSave();
  for (const [kind, given] of [
    ["function", String],
    ["block", String],
    ["block", () => 99],
  ] as const) {
    // EVIDENCE: definition: the text of a save, which has these fields.
    const { code, state } = JSON.parse(save) as {
      code: SaveCodeIdentity;
      state: { chain: Record<string, unknown>[] };
    };
    const frame = state.chain.find((each) => each.kind === kind)!;
    assert.equal(typeof frame.functionId, "number");
    frame.functionId = given(frame.functionId);
    assert.throws(
      () => readGeneratedSave(build, writeSave(code, state)),
      { message: `The plan has no function ${String(frame.functionId)}.` },
      kind,
    );
  }
});

test("a long list's loop is saved, restored and saved again whole", async () => {
  const items = Array.from({ length: 150_002 }, (_, index) => `item ${index}`);
  const build = await generated("for item in items {\n  wait 1 ms\n}\nexit", ["items"], ["TSV012"]);
  const running = createFreshGeneratedSession(build, {
    ...FRESH,
    globals: { items: { kind: "list", items } },
  });
  running.run();
  const text = running.exportSave();
  assert.ok(text.includes('"item 150001"'));
  assert.equal(restoreGeneratedSession(build, text).exportSave(), text);
});

test("a loop's source is saved from its position on", async () => {
  const walking = await waitingFixture("walk");
  const save = stopped(walking, 0).exportSave();
  const sourceOf = (state: unknown) => at(state, "chain", 1, "slots", 2, "loopSource");
  assert.deepEqual(sourceOf(at(JSON.parse(save), "state")), { items: ["b"], start: 0, length: 2 });
});

test("the globals are saved in the order they were bound, the host's first", async () => {
  const waiting = await waitingFixture("wait");
  const hosted = stopped(waiting, 0, { ...FRESH, globals: { zeta: 1, alpha: 2, mid: 3 } });
  const names = list(at(JSON.parse(hosted.exportSave()), "state"), "globals").map(
    (global) => at(global).name,
  );
  assert.deepEqual(
    names,
    hosted.inspectState().globals.map(({ name }) => name),
  );
  // Host globals come first, in the order the host gave them.
  assert.deepEqual(names.slice(0, 3), ["zeta", "alpha", "mid"]);
});

test("a callee standing at a call in its prologue is saved at that call", async () => {
  const fixture = await waitingFixture("defaults");
  const save = stopped(fixture, 0).exportSave();
  assert.deepEqual(
    list(at(JSON.parse(save), "state"), "chain").map((frame) => at(frame).place),
    [0, 26, 15],
  );
});

/** `fixture`'s program with each entry into one of its regions counted in `entries.count`. */
function counted(
  fixture: WaitingFixture,
  entries: { count: number },
): ProgramFunction<GeneratedLibrary> {
  const count =
    (region: Region): Region =>
    (frame) => {
      entries.count += 1;
      return region(frame);
    };
  return (rt) => {
    const { files, functions } = fixture.program(rt);
    return {
      files: files.map(count),
      functions: Object.fromEntries(
        Object.entries(functions).map(([id, region]) => [id, count(region)]),
      ),
    };
  };
}

/** A session of `fixture` run to its end, answering each delay or reading time with its deadline. */
function ended(
  fixture: WaitingFixture,
  fresh: Parameters<typeof createFreshGeneratedSession>[1] = FRESH,
): GeneratedRuntimeSession {
  const running = createFreshGeneratedSession(
    loadBuild(fixture.plan, fixture.table, fixture.program),
    fresh,
  );
  running.run();
  while (running.view().status === "waiting" || running.view().status === "running") {
    if (running.view().status === "waiting") observeDeadline(running);
    running.run();
  }
  return running;
}

test("a failed session's save is restored as terminal state: no region runs again, and it views, forks and saves as before", async () => {
  for (const [name, fresh] of [
    ["fault-root", FRESH],
    ["fault-callee", FRESH],
    ["depth", { ...FRESH, maxCallDepth: 1 }],
  ] as const) {
    const fixture = await waitingFixture(name);
    const failed = ended(fixture, fresh);
    assert.equal(failed.view().status, "failed", name);
    const save = failed.exportSave();
    const entries = { count: 0 };
    const build = loadBuild(fixture.plan, fixture.table, counted(fixture, entries));
    const restored = restoreGeneratedSession(build, save);
    assert.deepEqual(restored.inspectState(), failed.fork().inspectState(), name);
    assert.deepEqual(restored.view(), failed.view(), name);
    restored.run();
    restored.observeTime(restored.view().currentSessionTimeMs + 5000);
    restored.run();
    assert.equal(entries.count, 0, name);
    assert.equal(restored.view().status, "failed", name);
    assert.equal(
      restoreGeneratedSession(build, restored.exportSave()).exportSave(),
      restored.exportSave(),
      name,
    );
  }
});

test("a halted session's save keeps its one root frame and its bindings, terminal", async () => {
  for (const name of ["exit-root", "exit-callee"]) {
    const fixture = await waitingFixture(name);
    const halted = ended(fixture);
    assert.equal(halted.view().status, "halted", name);
    const entries = { count: 0 };
    const build = loadBuild(fixture.plan, fixture.table, counted(fixture, entries));
    const restored = restoreGeneratedSession(build, halted.exportSave());
    const [root, ...above] = restored.inspectState().chain;
    assert.deepEqual(above, [], name);
    assert.deepEqual(
      root?.bindings.find(({ name: bound }) => bound === "answer"),
      { name: "answer", value: "kept" },
    );
    assert.deepEqual(restored.inspectState(), halted.fork().inspectState(), name);
    restored.run();
    assert.equal(entries.count, 0, name);
    assert.equal(restored.exportSave(), halted.exportSave(), name);
  }
});

test("a fresh session runs main.tease's startup declarations first: host globals, then the script's, in order", async () => {
  const fixture = await waitingFixture("startup");
  const running = stopped(fixture, 0, { ...FRESH, globals: { zeta: 1, alpha: 2 } });
  assert.deepEqual(
    running.inspectState().globals.map(({ name }) => name),
    ["zeta", "alpha", "n", "title"],
  );
  const [root] = running.inspectState().chain;
  assert.deepEqual(root?.bindings, [{ name: "x", value: 2 }]);
  const save = running.exportSave();
  assert.deepEqual(
    list(at(JSON.parse(save), "state"), "globals").map((global) => at(global).name),
    ["zeta", "alpha", "n", "title"],
  );
  const build = loadBuild(fixture.plan, fixture.table, fixture.program);
  assert.deepEqual(
    restoreGeneratedSession(build, save).inspectState(),
    running.fork().inspectState(),
  );
});

test("a session failed inside its startup is saved as terminal state there; a host global named as a script's is refused", async () => {
  // It fails as its row in `expected/fixtures.json` states; here its save stands where it failed, at `2i` of the
  // second declaration, the first one's global kept.
  const fixture = await waitingFixture("startup-fault");
  const failed = ended(fixture);
  assert.equal(failed.view().status, "failed");
  assert.equal(failed.inspectState().chain[0]?.place, 2);
  assert.deepEqual(
    failed.inspectState().globals.map(({ name }) => name),
    ["xs"],
  );
  const build = loadBuild(fixture.plan, fixture.table, fixture.program);
  const restored = restoreGeneratedSession(build, failed.exportSave());
  assert.deepEqual(restored.inspectState(), failed.fork().inspectState());
  assert.equal(restored.exportSave(), failed.exportSave());
  // A host global with a script global's name is refused when the session is made.
  const starting = await waitingFixture("startup");
  const made = (create: () => void) => {
    try {
      create();
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  };
  const fresh = { ...FRESH, globals: { n: 5 } };
  assert.equal(
    made(() =>
      createFreshGeneratedSession(
        loadBuild(starting.plan, starting.table, starting.program),
        fresh,
      ),
    ),
    "globals.n has the name of a global or speaker of the script.",
  );
});

test("a save holds the speakers, the default and the warned ones", async () => {
  const fixture = await waitingFixture("speakers");
  // At the second say's reading time: `anna` was said by and warned of, the next say names her.
  const save = stopped(fixture, 1).exportSave();
  const state = JSON.parse(save).state;
  assert.deepEqual(
    list(state, "speakers").map((speaker) => at(speaker).identifier),
    ["vera", "anna"],
  );
  assert.equal(state.defaultSpeaker, 1);
  assert.deepEqual(state.warnedSpeakerIds, [2]);
  assert.equal(state.nextSpeakerId, 3);
});

test("a frame's prepared say parts are saved as values", async () => {
  const fixture = await waitingFixture("speaker-calls");
  // `later` waits above main's root frame, which holds the first say's prepared speaker and contextual speaker.
  const save = stopped(fixture, 0).exportSave();
  const slots = list(JSON.parse(save).state, "chain", 0, "slots");
  assert.deepEqual(
    list(slots[0], "properties").map((property) => at(property).name),
    ["identifier", "displayName", "color", "font", "avatar", "speakerId"],
  );
  assert.deepEqual(slots[1], { kind: "speakerReference", speakerId: 1, identifier: "vera" });
  // At the second say's reading time the root still holds its parts, the default speaker's.
  const later = stopped(fixture, 2).exportSave();
  const held = list(JSON.parse(later).state, "chain", 0, "slots");
  assert.equal(at(held[5]).kind, "speakerReference");
});

test("a function's frame holds its say's prepared parts at its call place, and a failed session keeps its top frame where it failed", async () => {
  const fixture = await waitingFixture("speaker-nested");
  // `inner` waits above `outer`'s frame, which stands at its call holding its say's parts.
  const waiting = stopped(fixture, 0).exportSave();
  assert.equal(
    at(list(JSON.parse(waiting).state, "chain", 1, "slots")[1]).kind,
    "speakerReference",
  );
  // At `maxCallDepth` 1 the call of `inner` fails in `outer`, whose frame keeps them.
  const failed = stopped(fixture, 0, { ...FRESH, maxCallDepth: 1 });
  assert.equal(failed.view().status, "failed");
});

test("a session holding a contextual speaker at a save is a defect of this runtime: no stop holds one", async () => {
  const fixture = await waitingFixture("speakers");
  const build = loadBuild(fixture.plan, fixture.table, fixture.program);
  const position = readGeneratedSave(build, stopped(fixture, 0).exportSave());
  position.state.contextualSpeaker = 1;
  assert.throws(
    () => writeGeneratedSave(build, position),
    (error: unknown) =>
      error instanceof RuntimeDataError &&
      error.code === "TSR101" &&
      /contextual speaker/.test(error.message),
  );
});

test("a handle whose path goes through a speaker's properties is saved by its root and the speaker it reached", async () => {
  const fixture = await waitingFixture("speaker-mutation-references");
  // At the fixture's moveItems' wait main holds `s.items[0]`, rooted at `s`, which holds `dom`, unchanged by the
  // removal of the first item; at replacePartner's, `dom.partner.who.names`, which goes on from `ann`, the speaker it reached,
  // whatever `dom.partner` holds since.
  const first = stopped(fixture, 0).exportSave();
  const third = stopped(fixture, 2).exportSave();
  assert.deepEqual(list(JSON.parse(first), "state", "chain", 0, "slots")[1], {
    reference: {
      root: { activation: 0, name: "s" },
      path: [
        { kind: "property", name: "items" },
        { kind: "index", index: 0 },
      ],
      detached: false,
      speaker: { name: "dom", depth: 0 },
    },
  });
  assert.deepEqual(list(JSON.parse(third), "state", "chain", 0, "slots")[5], {
    reference: {
      root: { global: "dom" },
      path: [
        { kind: "property", name: "partner" },
        { kind: "property", name: "who" },
        { kind: "property", name: "names" },
      ],
      detached: false,
      speaker: { name: "ann", depth: 2 },
    },
  });
});
