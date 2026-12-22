// The candidate route's transfers to another file (#2488's step 1c): each project of the row guard's transfer templates
// compiles on the route in the four held modes, and its runs are the derived oracle's across files.

import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject, compileProjectWithBackend } from "../../../src/compiler.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { compactAnalysis, coreRequest } from "../../helpers/type-core-analysis.js";
import { syntaxOf } from "../../helpers/type-core/derived/type-core-derived.js";
import { derive } from "../../helpers/type-core/derived/type-core-derived-checks.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import {
  derivedStores,
  planOfFile,
  plannedStores,
  recordOfFile,
  runGlobals,
} from "../../helpers/type-core-route.js";
import { evaluateProject } from "../../helpers/type-core/derived/derived-transfers.js";
import { DOMAIN } from "../../helpers/type-core/row-guard-records.js";
import {
  ROW_HOSTS,
  ROW_TEMPLATES,
  type TemplateFile,
} from "../../helpers/type-core/row-templates.js";
import { OPTIONS } from "../../helpers/type-core/type-core-candidate-setup.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/**
 * The transfer projects (`ROW_TEMPLATES.gotoStatement`'s lists of files): by a quoted path, by `script("…")`, by
 * `script(hostValue)` over three files, conditionally, by a quoted glob of one file, each with a checked store of the
 * host global in every file; then
 * #2514's file starts, a nullable stored before a transfer of each of the two literal forms and a computed one, with a
 * variable of the same name used in the target.
 */
const PROJECTS = (ROW_TEMPLATES.gotoStatement ?? []).filter(
  (template): template is readonly TemplateFile[] => typeof template !== "string",
);
/** The projects whose every file holds a checked store (the first five). */
const CHECKED_IN_EVERY_FILE = 5;
/** The host values of the runs: the domain's, and the paths of the files a computed target may start. */
const HOSTS = [...DOMAIN, ...(ROW_HOSTS.gotoStatement ?? [])];

type Files = readonly { readonly path: string; readonly source: string }[];

/** A project as the oracle reads it: each file's source and its entries of the core's record, never the plan. */
function derivedProject(files: Files) {
  const request = coreRequest(files);
  assert.ok(request !== null, files[0]!.source);
  const record = compactAnalysis(request);
  const syntaxes = request.files.map((file) => syntaxOf(file.source));
  return request.files.map((file, index) => ({
    path: file.path,
    syntax: syntaxes[index]!,
    ...derive(syntaxes[index]!, recordOfFile(record, file.path), syntaxes),
  }));
}

test("a transfer's runs enter the target files with fresh variables: the route's and the oracle's across files agree", () => {
  assert.equal(PROJECTS.length, 8);
  for (const [at, files] of PROJECTS.entries()) {
    const name = files[0]!.source;
    const project = derivedProject(files);
    for (const mode of HELD_MODES) {
      const where = `${name} [${mode.name}]`;
      const route = mode.run(() => compileProjectWithBackend(files, OPTIONS, CORE_BACKEND));
      assert.ok(route.plan !== null, where);
      // a nullable that crosses a file is no error: a target's variables are its own (#2514)
      assert.deepEqual(
        route.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
        [],
        where,
      );
      for (const file of project) {
        const stores = plannedStores(planOfFile(route.plan, file.path));
        assert.deepEqual(stores, derivedStores(file.stores), `${where}: ${file.path}`);
        if (at < CHECKED_IN_EVERY_FILE) assert.ok(stores.length > 0, `${where}: ${file.path}`);
      }
      for (const hostValue of HOSTS) {
        const ran = runGlobals(route.plan, { hostValue });
        const label = `${where} with ${JSON.stringify(hostValue)}`;
        assert.deepEqual(ran, evaluateProject(project, { hostValue }).run, `${label}: derived`);
      }
    }
  }
});

/** Three files beside `main.tease`, each saying its name. */
const NAMED: Files = ["part", "third", "fourth"].map((name) => ({
  path: `${name}.tease`,
  source: `say "${name}"\nexit\n`,
}));

test("the oracle across files predicts the route's runs: a path no text, a path no file has, a check inside the path, a shown path that needs an escape", () => {
  const cases: readonly {
    readonly main: string;
    readonly hosts: readonly SerializableRuntimeValue[];
    readonly more?: Files;
  }[] = [
    { main: "goto script(hostValue)\n", hosts: [2, "nowhere.tease", "part.tease"] },
    // (an index check inside the path: a non-whole index of unknown type fails with TSR024 on the route, the base's
    // declared run difference of `get`, V30 §16)
    {
      main: 'goto script(["part.tease", "third.tease"].get(hostValue, default: "fourth.tease"))\n',
      hosts: [0, 1, 5, null, "x", 2.5],
    },
    // (a path holding `${`, shown escaped as the source writes it, V30 §8, §29)
    {
      main: 'let r = script("rooms/\\${other}.tease")\nsay "${r}"\nexit\n',
      hosts: [null],
      more: [{ path: "rooms/${other}.tease", source: "exit\n" }],
    },
  ];
  const failures: (string | null)[] = [];
  for (const { main, hosts, more } of cases) {
    const files = [{ path: "main.tease", source: main }, ...NAMED, ...(more ?? [])];
    const project = derivedProject(files);
    for (const mode of HELD_MODES) {
      const route = mode.run(() => compileProjectWithBackend(files, OPTIONS, CORE_BACKEND));
      assert.ok(route.plan !== null, `${main} [${mode.name}]`);
      for (const hostValue of hosts) {
        const inputs = { hostValue };
        const predicted = evaluateProject(project, inputs).run;
        assert.deepEqual(
          runGlobals(route.plan, inputs),
          predicted,
          `${main} ${JSON.stringify(hostValue)}`,
        );
        if (mode === HELD_MODES[0]) failures.push(predicted.failure);
      }
    }
  }
  // (the call `script(hostValue)`, then the statement; then the `get`'s index)
  assert.deepEqual(failures, [
    "TSR058@5:22",
    "TSR069@0:22",
    null,
    null,
    null,
    null,
    "TSR024@46:55",
    "TSR024@46:55",
    "TSR024@46:55",
    null,
  ]);
});

test("the oracle reads each file's start values with that file's own checks, before the first file runs (#4172)", () => {
  // (`b.tease`'s start value at the offsets of `main.tease`'s checked `otherwise`; the route refuses a start value not
  // of literals, so today's plan runs it)
  const main =
    'let n: integer? = hostValue\nlet x: integer = n otherwise hostValue\nsay "${g}", instant\nexit\n';
  const second = `${" ".repeat(26)}global g: string = null otherwise "aaaa"\nexit\n`;
  const files = [
    { path: "main.tease", source: main },
    { path: "b.tease", source: second },
  ];
  const today = compileProject(files, OPTIONS);
  assert.ok(today.plan !== null);
  const predicted = evaluateProject(derivedProject(files), { hostValue: 1 }).run;
  assert.deepEqual(predicted, runGlobals(today.plan, { hostValue: 1 }));
  assert.deepEqual(predicted, {
    status: "halted",
    failure: null,
    said: [{ text: "aaaa", at: main.indexOf("say") }],
  });
});

test("a path of a written type holding text and null is TSV043 (V30 §29, #2488's step 1½)", () => {
  const source = "let m: string? = hostValue\ngoto script(m)\nexit\n";
  const files = [{ path: "main.tease", source }, ...NAMED];
  const compiled = compileProject(files, OPTIONS);
  assert.equal(compiled.plan, null);
  assert.deepEqual(
    compiled.diagnostics
      .filter((diagnostic) => diagnostic.severity === "error")
      .map(({ code }) => code),
    ["TSV043"],
  );
});
