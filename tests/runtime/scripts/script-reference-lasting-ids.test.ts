import assert from "node:assert/strict";
import test from "node:test";

import { compileProject } from "../../../src/compiler.js";
import { validateScriptStorageEntries } from "../../../src/runtime/host-data/script-storage.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import type { ImmediatePacingRuntimeOptions } from "../../helpers/immediate-pacing-runtime.js";
import { playContinued } from "../../helpers/runtime/emitted-play.js";
import { firstStop, saidTexts } from "../../helpers/type-core/emitted-build.js";

// A script reference is that of the file with its lasting ID, whatever that file is called now (ADR 0040, #9832).

const CORNER = 'say "corner"\nexit';
const OTHER = 'say "replacement"\nexit';
/** The releases of one Tease: before the file had its ID, with it, and after its creator renamed it or took it out. */
const RELEASES = {
  plain: { "rooms/corner.tease": CORNER },
  named: { "rooms~h2v7d/corner~9c2ex.tease": CORNER },
  moved: { "halls~h2v7d/nook~9c2ex.tease": CORNER },
  taken: { "halls~h2v7d/nook~9c2ex.tease": CORNER, "rooms/corner.tease": OTHER },
  gone: {},
  goneTaken: { "rooms/corner~m4q8t.tease": OTHER },
} satisfies Record<string, Record<string, string>>;
type Release = keyof typeof RELEASES;

const files = (release: Release, main: string) =>
  Object.entries({ "main.tease": main, ...RELEASES[release] }).map(([path, source]) => ({
    path,
    source,
  }));

const PLAIN: SerializableRuntimeValue = { kind: "script", path: "rooms/corner.tease" };
const IDENTIFIED: SerializableRuntimeValue = { ...PLAIN, lastingId: "9c2ex" };
const GONE =
  "TSR073 Here comes the file that was called 'rooms/corner.tease'. This version of the Tease does not have it.";

/** What `main` says in `release` over the stored `next`, its failure last, and what it leaves stored there. */
function played(
  release: Release,
  main: string,
  next: SerializableRuntimeValue | null,
  {
    globals,
    builtins,
  }: {
    globals?: ImmediatePacingRuntimeOptions["globals"];
    builtins?: Parameters<typeof firstStop>[3];
  } = {},
) {
  const { plan } = compileProject(files(release, main), {
    globals: Object.keys(globals ?? {}),
    builtins: Object.keys(builtins ?? {}),
  });
  assert.ok(plan !== null);
  const scriptStorage = next === null ? [] : [{ key: "next", value: next }];
  const { events, session } = firstStop(
    plan,
    { scriptStorage, ...(globals === undefined ? {} : { globals }) },
    undefined,
    builtins,
  );
  const { failure } = session.view();
  return {
    said: [
      ...saidTexts(events),
      ...(failure === null ? [] : [`${failure.code} ${failure.message}`]),
    ],
    stored: session.inspectState().state.scriptStorage.find(({ key }) => key === "next")?.value,
  };
}

const LOAD = 'let next = load "ne" + "xt", default: null\n';
const reference = 'script("rooms/corner.tease")';

test("a stored reference goes to its file after a rename, and to no other that took the path, also inside other values", () => {
  const holders: readonly (readonly [made: string, taken: string])[] = [
    [reference, "next"],
    [`[${reference}]`, "next[0]"],
    [`dict{ "a": ${reference} }`, 'next["a"]'],
    [`{ held: dict{ "a": [${reference}] } }`, 'next.held["a"][0]'],
  ];
  for (const [made, taken] of holders) {
    const { stored } = played("named", `save ${made} as "next"\nexit`, null);
    const goes = (release: Release) =>
      played(release, `${LOAD}let at: script = ${taken}\nsay at\ngoto (at)`, stored!).said;
    assert.deepEqual(goes("taken"), ['script("halls/nook.tease")', "corner"], made);
    assert.deepEqual(goes("goneTaken"), ['script("rooms/corner.tease")', GONE], made);
    if (made !== reference) continue;
    assert.deepEqual(goes("named"), ['script("rooms/corner.tease")', "corner"]);
    assert.deepEqual(goes("moved"), ['script("halls/nook.tease")', "corner"]);
    assert.deepEqual(goes("gone"), ['script("rooms/corner.tease")', GONE]);
  }
});

test("a reference from before its file had an ID is found by its path once, and is saved with the ID then", () => {
  const before = played("plain", `save ${reference} as "next"\nexit`, null).stored!;
  assert.deepEqual(before, PLAIN);
  const again = played(
    "named",
    `${LOAD}say next == ${reference}\nsave next as "next"\nexit`,
    before,
  );
  assert.deepEqual(again, { said: ["true"], stored: IDENTIFIED });
  assert.deepEqual(played("moved", `${LOAD}goto (next)`, again.stored!).said, ["corner"]);
  // A path alone names whatever file has it.
  assert.deepEqual(played("taken", `${LOAD}goto (next)`, before).said, ["replacement"]);
});

test("references to one file are equal after a rename between them, and a set holds the file once", () => {
  const main = `${LOAD}let at: script = next\nsay at == script("halls/nook.tease")\nsay at == ${reference}\nsay set[at, script("halls/nook.tease")].length\nexit`;
  assert.deepEqual(played("taken", main, IDENTIFIED).said, ["true", "false", "1"]);
  // Of a set's two that the release has as one, the first stays.
  const both: SerializableRuntimeValue = { kind: "set", items: [IDENTIFIED, PLAIN] };
  const merged = played("named", `${LOAD}say next.length\nexit`, both);
  assert.deepEqual(merged, { said: ["1"], stored: { kind: "set", items: [IDENTIFIED] } });
  // Without the file they keep the two names they were saved under.
  const names: SerializableRuntimeValue = {
    kind: "list",
    items: [IDENTIFIED, { ...IDENTIFIED, path: "halls/nook.tease" }],
  };
  const gone = `${LOAD}let a: script = next[0]\nlet b: script = next[1]\nsay a == b\nsay set[a, b].length\nexit`;
  assert.deepEqual(played("gone", gone, names).said, ["true", "1"]);
});

test("a reference gets its file's ID wherever it comes from: a query, the host's globals and functions, and Debug's edit", () => {
  const sources = ['findScripts(from: "rooms/*.tease")[0]', "given", "give()"];
  const same = `${sources.map((from) => `say ${from} == ${reference}`).join("\n")}\nexit`;
  const host = { globals: { given: PLAIN }, builtins: { give: () => PLAIN } };
  assert.deepEqual(played("named", same, null, host).said, ["true", "true", "true"]);
  const { plan } = compileProject(files("named", "wait 1 s\nexit"));
  const { session } = firstStop(plan!);
  assert.equal(
    session.applyExternalStorageEdit({ key: "next", value: PLAIN }).outcome.kind,
    "applied",
  );
  assert.deepEqual(session.inspectState().state.scriptStorage, [
    { key: "next", value: IDENTIFIED },
  ]);
});

test("a reference keeps its file's ID across a wait, restored and forked", async () => {
  const main = `${LOAD}let here = [${reference}]\nwait 1 s\nsay here[0] == next\ngoto (here[0])`;
  const { said } = await playContinued(files("named", main), {
    scriptStorage: [{ key: "next", value: PLAIN }],
  });
  assert.deepEqual(said, ["true", "corner"]);
});

test("a stored reference whose lasting ID is none is malformed", () => {
  for (const lastingId of ["9C2EX", "9c2e", 5, null])
    assert.equal(
      validateScriptStorageEntries(
        [{ key: "next", value: { ...IDENTIFIED, lastingId } }],
        "storage",
      ),
      "storage[0].value contains a malformed script reference.",
    );
});
