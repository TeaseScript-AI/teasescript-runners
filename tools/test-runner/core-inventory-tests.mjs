// The compiled tests `check-changed` also runs when a change touches `src/type-inference/core/`, each with what it holds:
// an inventory of what the core takes (the syntax table's rows, a table of places or positions, or names, counts and
// sites in the core's source), which a change to the screen or admission fails without touching it (#3926, #3967);
// and each test outside `tests/type-core/` that compiles through the core's backend (#5336), which `test-uses.test.mjs`
// finds, unless it is a tool test or `CORE_ROUTE_UNSELECTED` names it. A new one goes here. A listed file that does
// not exist fails the selection.
import { existsSync } from "node:fs";
import { join } from "node:path";

/** Each test file under `tests/`, with the inventory it holds. */
export const CORE_INVENTORY_TESTS = {
  "type-core/type-core-syntax-table.test.ts":
    "each open row's condition, refusal and text in the syntax table",
  "type-core/type-core-row-guard.test.ts":
    "every open row of the syntax table has templates, which publish on the route",
  "type-core/type-core-declared-positions.test.ts":
    "sampled kinds, origins and positions the table declares, against today's checker",
  "type-core/candidate/type-core-pass-rows.test.ts":
    "the runtime function each `pass` row's operand cites, read in its source",
  "type-core/candidate/type-core-candidate-durations.test.ts":
    "the check each amount's row cites, read in its source, and each duration form",
  "type-core/candidate/type-core-candidate-speaker-rows.test.ts":
    "the speaker field table and the check each row cites, read in its source",
  "type-core/candidate/type-core-candidate-route.test.ts":
    "the route's refusals, records and side outputs for representative constructs",
  "type-core/candidate/type-core-candidate-asks.test.ts":
    "the operands the screen takes as an ask's prefill, and the asks' refusals",
  "type-core/candidate/type-core-candidate-ask-booleans.test.ts":
    "the operand forms the screen takes in an askBooleans, and its refusals",
  "type-core/candidate/type-core-candidate-ask-form.test.ts":
    "each askForm position's admitted kinds, and its refusals",
  "type-core/candidate/type-core-candidate-checked-operands.test.ts":
    "each checked position of the operand table, played with its fault at its site",
  "type-core/stop/type-core-contract-capture.test.ts":
    "the forms the screen admits, as the contract capture skips them",
  "type-core/candidate/type-core-function-places.test.ts":
    "each cell of the publication table at a function's places",
  "type-core/written/type-core-written-unions.test.ts": "the union rule at every place and depth",
  "type-core/written/type-core-written-unrestricted.test.ts":
    "an unrestricted written type's contents in every form and place",
  "type-core/type-core-identity.test.ts":
    "each type-inference file's count of unwrapping calls, read in its source",
  "type-core/type-core-kept.test.ts":
    "the core's listed uncharged texts and paths, read in its source",
  "type-core/contract/type-core-key-ids.test.ts":
    "the cursor modules' listed texts, read in their source, and the array sites a run makes",
  "type-core/type-core-public-fields.test.ts":
    "the closed list of Admission's and Contract's public instance fields and accessors",
  "type-core/type-core-empty-answers.test.ts":
    "the scripts whose empty answers the core explains, tells or is known to lose, each by its issue",
  "compiler-javascript/calls.test.ts": "calls compiled through the core, their plans played",
  "compiler-javascript/generate.test.ts":
    "a plan the core compiled, which alone generates, and one whose part the backend can still change",
  "compiler-javascript/globals.test.ts": "each fallback check's row, from source through the core",
  "compiler-javascript/part-checks.test.ts": "part checks compiled through the core, played",
  "compiler-javascript/storage.test.ts": "storage compiled through the core, played",
  "compiler-javascript/structure-depth.test.ts":
    "the deepest code of each kind, compiled through the core too, and one unit more refused",
  "compiler-javascript/trace-declarations.test.ts":
    "the hooks the debug form builds for a family of plans the core compiles",
  "compiler-javascript/waiting/defaults.test.ts":
    "checked fallbacks and defaults compiled through the core, played, restored and forked",
  "compiler-javascript/waiting/files.test.ts": "file waits compiled through the core, played",
  "runtime/chain/file-store.test.ts": "file stores of the core's waiting plans, played",
  "runtime/values/json-collection-defaults.test.ts":
    "lists, sets and dicts of records read by field through the core, played",
  "runtime/chain/storage.test.ts": "storage of the core's waiting plans, played",
  "runtime/entries/defaults.test.ts": "defaults of the core's plans, played",
  "runtime/entries/methods.test.ts": "methods of the core's plans, played",
  "semantic/explicit-time-units.test.ts": "explicit time units, checked through the core",
};

/** The tests outside `tests/type-core/` that compile through the core's backend and a core change leaves out, and why. */
export const CORE_ROUTE_UNSELECTED = {
  "compiler-javascript/growth.test.ts":
    "one growth gate of nested checked fallbacks among the file's others: 135 s, left to CI for every core change",
};

/**
 * The compiled files, `dist/tests/<name>.js` relative to `root`, of `CORE_INVENTORY_TESTS`, sorted; none without a
 * `tests/` folder. Throws for a listed file not under `<root>/tests/`.
 */
export function coreInventoryTestFiles(root = ".") {
  if (!existsSync(join(root, "tests"))) return [];
  const names = Object.keys(CORE_INVENTORY_TESTS);
  const missing = names.filter((name) => !existsSync(join(root, "tests", name)));
  if (missing.length > 0)
    throw new Error(
      `listed in tools/test-runner/core-inventory-tests.mjs but not under tests/: ${missing.join(", ")}`,
    );
  return names.map((name) => `dist/tests/${name.replace(/\.ts$/u, ".js")}`).sort();
}
