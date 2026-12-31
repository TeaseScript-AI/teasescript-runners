import assert from "node:assert/strict";
import test from "node:test";

import type { DrawCode } from "../../player/debug/draw-code.js";
import type { DebugFormUnavailable, PackageBuild } from "../../player/engine-bridge/player-ops.js";
import { compileProject, type ProjectSourceFile } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { serializeValidatedRuntimeJson } from "../../src/canonical-json.js";
import { createSourceDebugSidecar } from "../../src/source-debug-sidecar.js";
import { PROJECT } from "../helpers/bridge/source-ops-project.js";
import { inProcessBridge } from "../helpers/bridge/in-process.js";
import { runRetentionChild } from "../helpers/retention-witness.js";

/*
 * Debug's draw code on generated code (#3027, DEBUGGER.md "Random draws", "Code"): the Worker shows a draw's file from
 * the source debug sidecar served with its plan's debug form, and `null`, which the picker shows as no code, wherever
 * that form or a sidecar the loader accepts for the plan is missing. Expected values come from the package's own source.
 */

type Sidecar = "served" | "none" | "stale";

/** `files`' release build and its debug form, served with `sidecar`, or no debug form at all. */
function forms(files: readonly ProjectSourceFile[], sidecar: Sidecar | "unavailable" = "served") {
  const planOf = (project: readonly ProjectSourceFile[]) => {
    const { plan } = compileProject(project);
    assert.ok(plan !== null);
    return plan;
  };
  const plan = planOf(files);
  const of = (form: "release" | "debug"): PackageBuild => {
    const { table, module } = generateJavaScript(plan, form === "debug" ? { form } : {});
    return { plan: serializeValidatedRuntimeJson(plan), table: JSON.stringify(table), module };
  };
  // The same paths, one more line: a sidecar the file list admits and the plan digest refuses.
  const edited = files.map((file) => ({ ...file, source: `${file.source}\n` }));
  const texts = {
    served: createSourceDebugSidecar(files, plan),
    stale: createSourceDebugSidecar(edited, planOf(edited)),
  };
  const debug: PackageBuild | DebugFormUnavailable =
    sidecar === "unavailable"
      ? { kind: "unavailable", reason: "No debug form here." }
      : sidecar === "none"
        ? of("debug")
        : { ...of("debug"), sidecar: texts[sidecar] };
  return { release: of("release"), debug };
}

/** A connection whose server has `packages` by id. */
async function connection(packages: Readonly<Record<string, ReturnType<typeof forms>>>) {
  const bridge = await inProcessBridge(undefined, async (id, form) =>
    form === "debug" ? packages[id]!.debug : packages[id]!.release,
  );
  const prepare = async (id: string) => {
    const reply = await bridge.client.request("prepare", { source: { kind: "package", id } });
    assert.ok(reply.result.kind === "prepared");
    const { plan } = reply.result;
    const sites = reply.result.metadata.randomSites;
    return {
      plan,
      sites,
      loadForm: async () => (await bridge.client.request("loadDebugForm", { plan })).result.kind,
      codeAt: async (path: string, site = sites.find((each) => each.path === path)!) =>
        (await bridge.client.request("drawCode", { plan, path, site })).result,
    };
  };
  return { bridge, prepare };
}

/** The lines `code` shows, as text, and the text it marks. */
function shown(code: DrawCode | null) {
  assert.ok(code !== null);
  return {
    lines: code.lines.map((line) => line.segments.map((segment) => segment.text).join("")),
    marked: code.lines
      .flatMap((line) => line.segments.filter((segment) => segment.mark).map((each) => each.text))
      .join(""),
  };
}

const lines = (files: readonly ProjectSourceFile[], path: string) =>
  files.find((file) => file.path === path)!.source.split("\n");

test("a draw shows its own file, the draw marked, once the plan's debug form is loaded", async () => {
  const { bridge, prepare } = await connection({ a: forms(PROJECT.files) });
  const at = await prepare("a");
  assert.equal(await at.codeAt("main.tease"), null, "before the debug form is loaded");
  assert.equal(await at.loadForm(), "available");
  const main = await at.codeAt("main.tease");
  assert.deepEqual(shown(main), {
    lines: lines(PROJECT.files, "main.tease"),
    marked: "chance(50)",
  });
  assert.deepEqual(shown(await at.codeAt("rooms/dice.tease")), {
    lines: lines(PROJECT.files, "rooms/dice.tease"),
    marked: "randomInteger(1..=6)",
  });
  assert.deepEqual(await at.codeAt("main.tease"), main, "the first file again, after the second");
  assert.equal(await at.codeAt("other.tease", at.sites[0]), null, "a path the plan has not");
  bridge.client.terminate();
});

test("each plan shows its own sources, once its own debug form is loaded", async () => {
  const other = [{ path: "main.tease", source: "let pick = randomInteger(1..=3)\nexit" }];
  const { bridge, prepare } = await connection({ a: forms(PROJECT.files), b: forms(other) });
  const [a, b, again] = [await prepare("a"), await prepare("b"), await prepare("a")];
  assert.equal(await a.loadForm(), "available");
  assert.equal(await b.codeAt("main.tease"), null, "b's form is not loaded");
  assert.equal(await again.codeAt("main.tease"), null, "a's second plan's form is not loaded");
  assert.equal(await b.loadForm(), "available");
  assert.equal(shown(await a.codeAt("main.tease")).marked, "chance(50)");
  assert.deepEqual(shown(await b.codeAt("main.tease")), {
    lines: lines(other, "main.tease"),
    marked: "randomInteger(1..=3)",
  });
  bridge.client.terminate();
});

for (const [sidecar, form] of [
  ["unavailable", "unavailable"],
  ["none", "available"],
  ["stale", "available"],
] as const)
  test(`no code where the debug form is ${sidecar === "unavailable" ? sidecar : `served with ${sidecar === "none" ? "no" : `a ${sidecar}`} sidecar`}, and the form stays as it is`, async () => {
    const { bridge, prepare } = await connection({ a: forms(PROJECT.files, sidecar) });
    const at = await prepare("a");
    assert.equal(await at.loadForm(), form);
    for (const path of ["main.tease", "rooms/dice.tease"])
      assert.equal(await at.codeAt(path), null);
    assert.equal(await at.loadForm(), form);
    bridge.client.terminate();
  });

test("a draw after another ask for the debug form does not read the sidecar again", async (context) => {
  const served = forms(PROJECT.files);
  assert.ok("sidecar" in served.debug);
  const text = served.debug.sidecar;
  // The sidecar's loader reads its text as JSON; the count is of that text alone.
  const parse = context.mock.method(JSON, "parse");
  const { bridge, prepare } = await connection({ a: served });
  const at = await prepare("a");
  // Step, Run, a Start under the control and a Continue each ask for the form as `loadDebugForm` does.
  for (let ask = 0; ask < 3; ask += 1) {
    assert.equal(await at.loadForm(), "available");
    assert.ok((await at.codeAt("main.tease")) !== null);
  }
  bridge.client.terminate();
  assert.equal(parse.mock.calls.filter((call) => call.arguments[0] === text).length, 1);
});

test("the sources a plan's draw code read go with the plan, at its teardown and as its connection closes", () => {
  const cases = ["open", "teardown", "closed"];
  const { report, hits } = runRetentionChild(
    new URL("../helpers/draw-code-retention-child.js", import.meta.url),
    cases,
  );
  assert.deepEqual(report, { shown: cases }, "each case showed its draw's code");
  assert.ok(hits.get("open")!.length > 0, "the open connection's sources are found");
  assert.deepEqual(hits.get("teardown"), [], "held after the teardown");
  assert.deepEqual(hits.get("closed"), [], "held after the connection closed");
});
