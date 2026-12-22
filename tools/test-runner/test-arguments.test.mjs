import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { BOOLEAN_OPTIONS, testPathArguments, VALUE_OPTIONS } from "./test-arguments.mjs";

test("each listed option takes a value exactly when the running Node says it does", () => {
  for (const [options, takesValue] of [
    [VALUE_OPTIONS, true],
    [BOOLEAN_OPTIONS, false],
  ])
    for (const option of options) {
      const result = spawnSync(process.execPath, [option, "-e", "0"], { encoding: "utf8" });
      if (takesValue) {
        assert.equal(result.status, 9, option);
        assert.match(result.stderr, /requires an argument/u, option);
      } else assert.equal(result.status, 0, `${option}: ${result.stderr}`);
    }
});

/** Where in the arguments an option comes: what precedes it. */
const PHASES = {
  "before the first path": [],
  "after a path": ["first.test.js"],
  "after --": ["--"],
};

test("every argument Node reads as a path is checked, whatever class of option comes before or after it", () => {
  // (one spelling per class: the test above checks each listed spelling against Node)
  const classes = {
    boolean: ["--test-only"],
    value: ["--test-name-pattern", "v"],
    "short value": ["-r", "v"],
    "value with =": ["--test-shard=v"],
    "unknown bare": ["--unknown"],
    // Node reads `_` in a long option's name as `-`, and so does the filter.
    "boolean underscore spelling": ["--test_only"],
    "value underscore spelling": ["--test_skip_pattern", "v"],
    "unknown with =": ["--unknown=v"],
    terminator: ["--"],
  };
  const tokens = { path: ["a.test.js"], none: [] };
  const cases = [];
  for (const [kind, option] of Object.entries(classes))
    for (const [next, token] of Object.entries(tokens))
      for (const [phase, start] of Object.entries(PHASES)) {
        const args = [...start, ...option, ...token];
        cases.push({ name: `${kind} × ${next} × ${phase}`, args, kind, phase, token });
      }
  for (const { name, args, kind, phase, token } of cases) {
    if (phase === "after --") {
      // After `--`, Node reads every argument as a path, also one that looks like an option.
      assert.deepEqual(testPathArguments(args), args.slice(1), name);
      continue;
    }
    if (phase === "after a path") {
      // After a path, Node reads an option as a path too: refused as one put there by mistake (#5375).
      assert.throws(() => testPathArguments(args), /comes after a test path/u, name);
      continue;
    }
    if (kind.startsWith("unknown bare")) {
      assert.throws(() => testPathArguments(args), /is not an option it knows/u, name);
      continue;
    }
    // A value option took its value `v`, so the argument after the option is the first path.
    assert.deepEqual(testPathArguments(args), token, name);
  }
  // A value option with nothing after it is refused, so a path the filter appends cannot become its value.
  assert.throws(() => testPathArguments(["--test-name-pattern"]), /needs a value/u);
  // A short option has no `=` form: Node refuses `-r=x`.
  assert.throws(() => testPathArguments(["-r=x", "a.test.js"]), /is not an option it knows/u);
});
