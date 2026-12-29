import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import baseTest from "node:test";
import { fileURLToPath } from "node:url";

import { compileSource } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { GeneratedBuild } from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  type GeneratedEvent,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import { runtimeTimedWork } from "../../../src/runtime/operations/timed-work.js";
import type { RuntimeCapabilities } from "../../../src/runtime/host-data/capabilities.js";
import type { RuntimeCapabilityCall } from "../../../src/runtime/values/builtin-calls.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The retained regressions of `regressions/` (atomic assignment and copy semantics) keep their expectations on
// generated code: what each says and how it ends, played to the end (a source that draws at each seed of the index) and
// restored from its save at every stop, and where it fails, the code, the source text its stop points at and variables
// as Debug's Variables view shows them there; or the compiler's diagnostic.

const corpus = fileURLToPath(
  new URL("../../../../tests/runtime/language/regressions/", import.meta.url),
);

/**
 * A stop's code, the source text its span covers, and variables by name with their previews at the stop, one that shows
 * which side of an assignment's right side it came on.
 */
interface ExpectedStop {
  readonly code: string;
  readonly at: string;
  readonly variables?: Readonly<Record<string, string>>;
}

interface RegressionIndex {
  readonly seeds: readonly number[];
  readonly entries: readonly {
    readonly name: string;
    /** Host builtins that give back their argument, so their value comes from outside; with the warnings stated. */
    readonly builtins?: readonly string[];
    readonly warnings?: readonly string[];
    readonly expect?: {
      readonly said?: readonly string[];
      readonly status?: string;
      /** Required with status `failed`. */
      readonly failure?: ExpectedStop;
      readonly diagnostic?: string;
    };
  }[];
}

// EVIDENCE: validation: the regression index is this shape, written once from the research corpus.
const regressions = JSON.parse(
  fs.readFileSync(path.join(corpus, "index.json"), "utf8"),
) as RegressionIndex;

type Builtins = NonNullable<RuntimeCapabilities["builtins"]>;

async function generated(
  source: string,
  builtins: Builtins,
  warnings: readonly string[],
): Promise<GeneratedBuild<GeneratedLibrary>> {
  const plan = compileValidPlan(source, { builtins: Object.keys(builtins) }, warnings);
  return loadPlay(plan, generateJavaScript(plan));
}

interface Stop {
  readonly code: string;
  readonly at: string;
  /** Each variable's preview by name, a global's before a frame's, the first frame's first. */
  readonly variables: ReadonlyMap<string, string>;
}

/**
 * What a session says until it ends, observing each next deadline, saved and read back at every stop, and where it
 * fails, its stop: the code, the text of `source` that the failure's span covers and the variables' previews.
 */
function played(
  build: GeneratedBuild<GeneratedLibrary>,
  source: string,
  seed: number,
  builtins: Builtins,
): { said: string[]; status: string; failure: Stop | null } {
  const said: string[] = [];
  const take = (events: readonly GeneratedEvent[]) => {
    for (const event of events) if (event.kind === "say") said.push(event.text);
  };
  let session = createFreshGeneratedSession(build, { seed }, builtins);
  for (let guard = 0; guard < 1_000; guard += 1) {
    take(session.run().events);
    const view = session.view();
    const work = runtimeTimedWork(view);
    if (view.status !== "waiting" || work.length === 0) {
      if (view.failure === null) return { said, status: view.status, failure: null };
      const { globals, frames } = session.variables().variables;
      const variables = new Map<string, string>();
      for (const each of [...globals, ...frames.flatMap((frame) => frame.variables)])
        if (!variables.has(each.name)) variables.set(each.name, each.preview);
      const { code, span } = view.failure;
      const at = source.slice(span.start.offset, span.end.offset);
      return { said, status: view.status, failure: { code, at, variables } };
    }
    const save = session.exportSave();
    session = restoreGeneratedSession(build, save, builtins);
    assert.equal(session.exportSave(), save, "a save reads back to itself");
    take(session.observeTime(Math.min(...work.map((item) => item.deadlineMs))).events);
  }
  assert.fail("the regression did not end");
}

/** The regression `name` keeps its expectation: its diagnostic, or what it says, how it ends and its stop at each seed. */
async function keeps(name: string): Promise<void> {
  const entry = regressions.entries.find((each) => each.name === name);
  const expect = entry?.expect;
  if (expect === undefined) return;
  const source = fs.readFileSync(path.join(corpus, `${name}.tease`), "utf8");
  if (expect.diagnostic !== undefined) {
    const codes = compileSource(source).diagnostics.map((item) => item.code);
    assert.ok(codes.includes(expect.diagnostic), `${name}: ${codes.join(", ")}`);
    return;
  }
  const builtins: Builtins = Object.fromEntries(
    (entry?.builtins ?? []).map((builtin) => [
      builtin,
      (call: RuntimeCapabilityCall) => call.positional[0]!,
    ]),
  );
  const build = await generated(source, builtins, entry?.warnings ?? []);
  assert.ok(
    expect.status !== "failed" || expect.failure !== undefined,
    `${name}: a stop states its failure`,
  );
  // Only a source that draws can play differently at another seed.
  const seeds = source.includes("random") ? regressions.seeds : regressions.seeds.slice(0, 1);
  for (const seed of seeds) {
    const run = played(build, source, seed, builtins);
    if (expect.said !== undefined) assert.deepEqual(run.said, expect.said, name);
    if (expect.status !== undefined) assert.equal(run.status, expect.status, name);
    const stop: ExpectedStop | undefined = expect.failure;
    if (stop === undefined) continue;
    assert.deepEqual(
      run.failure && { code: run.failure.code, at: run.failure.at },
      { code: stop.code, at: stop.at },
      name,
    );
    for (const [variable, preview] of Object.entries(stop.variables ?? {}))
      assert.equal(run.failure?.variables.get(variable), preview, `${name}: ${variable}`);
  }
}

// The regressions whose `add` the type checker refuses today (TSC014), each held in a test of its own below.
const GROWN = new Set([
  "atomic-index-grows-root-before-validation",
  "atomic-pending-current-value-root-mutator",
  "atomic-pending-current-value-nested-mutator",
  "atomic-pending-current-value-sibling-mutator",
  "atomic-method-receiver-rebound-by-later-argument",
]);

test("every retained regression keeps its independent expectation on generated code", async () => {
  for (const entry of regressions.entries) if (!GROWN.has(entry.name)) await keeps(entry.name);
});

test("a row added inside an index is there when the path is used", async () => {
  await keeps("atomic-index-grows-root-before-validation");
});

test("a compound store adds to the list it read before its right side, so an add there is replaced", async () => {
  await keeps("atomic-pending-current-value-root-mutator");
});

test("a compound store replaces an add its right side makes to an element of the list it read", async () => {
  await keeps("atomic-pending-current-value-nested-mutator");
});

test("a compound store into one element keeps an add its right side makes to a sibling element", async () => {
  await keeps("atomic-pending-current-value-sibling-mutator");
});

test("a compound store keeps the list it read when an argument of its right side's method rebinds that list", async () => {
  await keeps("atomic-method-receiver-rebound-by-later-argument");
});
