// `probe.mjs --compare-route --warnings` (`warnings.mjs`' header): the warnings a head adds or drops where both plan.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { warningsChanged } from "./warnings.mjs";

const probe = fileURLToPath(new URL("../probe.mjs", import.meta.url));
const MODES = ["forward", "reversed", "forward, unshared", "reversed, unshared"];
const GENERIC =
  "This value may be of another type than its collection holds here, so it is checked when the script runs.";
const warning = (code, at, message = GENERIC) => ({
  severity: "warning",
  code,
  message,
  at,
  text: "n",
});
const plan = (...diagnostics) => ({ outcome: "plan", diagnostics, checks: [] });
const errors = {
  outcome: "errors",
  diagnostics: [{ ...warning("TSV002", "main.tease:1:1"), severity: "error" }],
};
/** A record whose modes give `answer`, but those `apart` names. */
const record = (name, answer, apart = {}) => ({
  name,
  globals: [],
  route: Object.fromEntries(MODES.map((mode) => [mode, apart[mode] ?? answer])),
  modes: [MODES],
});
const output = (...records) => records.map((each) => `${JSON.stringify(each)}\n`).join("");

/** `probe --compare-route --warnings` run on two outputs' texts. */
function warnings(t, base, head) {
  const folder = mkdtempSync(join(tmpdir(), "probe-warnings-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  writeFileSync(join(folder, "base.jsonl"), base);
  writeFileSync(join(folder, "head.jsonl"), head);
  return spawnSync(
    process.execPath,
    [
      probe,
      "--compare-route",
      "--warnings",
      join(folder, "base.jsonl"),
      join(folder, "head.jsonl"),
    ],
    { encoding: "utf8" },
  );
}

test("probe --compare-route --warnings names the case, code, place and first words of a warning the head adds where both plan, and counts none where none is", (t) => {
  const base = output(
    record("gains", plan()),
    record("same", plan(warning("TSV046", "main.tease:2:5"))),
  );
  const ran = warnings(
    t,
    base,
    output(
      record("gains", plan(warning("TSV041", "main.tease:3:5"))),
      record("same", plan(warning("TSV046", "main.tease:2:5"))),
    ),
  );
  assert.equal(ran.status, 0, ran.stderr);
  assert.deepEqual(ran.stdout.split("\n"), [
    `"gains" [${MODES.join(" / ")}]: + TSV041 at main.tease:3:5 «This value may be of another type than…»`,
    "+ TSV041 ×1 «This value may be of another type than…»",
    "2 cases plan at both in some mode: 1 warnings added in 1 of them, 0 dropped in 0",
    "",
  ]);
  assert.deepEqual(warningsChanged(base, base), [
    "2 cases plan at both in some mode: 0 warnings added in 0 of them, 0 dropped in 0",
  ]);
});

test("probe --compare-route --warnings reads only the warnings of modes planned at both, pairs one by code and place whatever its message, counts a site once whichever modes give it and once per message, and puts the most sites first", () => {
  const base = output(
    record("reworded", plan(warning("TSV078", "main.tease:4:1", "Old text."))),
    record("other modes", plan(), { reversed: errors }),
    record(
      "drops",
      plan(warning("TSV046", "main.tease:2:5", "The compiler cannot check 'a' here.")),
    ),
    record("errors at base", errors),
    record("split", plan()),
  );
  const head = output(
    record(
      "reworded",
      plan(
        warning("TSV078", "main.tease:4:1", "New text."),
        { ...warning("TSV090", "main.tease:5:1", "A note."), severity: "info" },
        warning("TSV062", "main.tease:7:1", "This value is never null here."),
      ),
    ),
    record("other modes", plan(warning("TSV041", "main.tease:3:5"))),
    record("drops", plan(), { forward: plan(warning("TSV041", "main.tease:6:1")) }),
    record("errors at base", plan(warning("TSV041", "main.tease:3:5"))),
    record("split", plan(warning("TSV041", "main.tease:8:1")), {
      reversed: plan(warning("TSV041", "main.tease:8:1", `${GENERIC} Again.`)),
      "reversed, unshared": plan(warning("TSV041", "main.tease:8:1", `${GENERIC} Again.`)),
    }),
  );
  assert.deepEqual(warningsChanged(base, head), [
    `"reworded" [${MODES.join(" / ")}]: + TSV062 at main.tease:7:1 «This value is never null here.»`,
    `"other modes" [forward / forward, unshared / reversed, unshared]: + TSV041 at main.tease:3:5 «This value may be of another type than…»`,
    `"drops" [forward]: + TSV041 at main.tease:6:1 «This value may be of another type than…»`,
    `"drops" [${MODES.join(" / ")}]: - TSV046 at main.tease:2:5 «The compiler cannot check 'a' here.»`,
    `"split" [forward / forward, unshared]: + TSV041 at main.tease:8:1 «This value may be of another type than…»`,
    `"split" [reversed / reversed, unshared]: + TSV041 at main.tease:8:1 «This value may be of another type than…»`,
    "+ TSV041 ×4 «This value may be of another type than…»",
    "+ TSV062 ×1 «This value is never null here.»",
    "- TSV046 ×1 «The compiler cannot check 'a' here.»",
    "4 cases plan at both in some mode: 5 warnings added in 4 of them, 1 dropped in 1",
  ]);
});
