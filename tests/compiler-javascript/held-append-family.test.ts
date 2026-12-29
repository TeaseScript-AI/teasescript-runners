import assert from "node:assert/strict";
import baseTest from "node:test";
import { compileProject } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import type { InterpreterEvent } from "../../src/runtime/events.js";
import type { AssignmentTargetPlan } from "../../src/plan/model.js";
import type { Variable } from "../../src/plan/names.js";
import { playGenerated } from "../helpers/generated-play/generated-play.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A `+=` through an author call that waits, by each target form, each kind of name its path starts at and each kind of
// code the right side runs (#4589). Every member reads its left before its right side runs (V30 §5), so each says the
// list it started with and the joined 5, or `after` where a `goto` abandons the join; each is played on generated code,
// as it runs, restored at every stop and forked there. A copy is kept except where `callFixedReferences` admits.

type Target = AssignmentTargetPlan["kind"];
type Kind = Variable["kind"] | "global";
type Runner = "call" | "unreached" | "method" | "nested" | "block" | "goto";
type TargetShape = { readonly value: string; readonly at: string; readonly onHandle: string };
type KindShape = {
  readonly wrap: (value: string, body: readonly string[]) => readonly string[];
  readonly named: boolean;
  readonly freed: boolean;
};

/**
 * A target's start value, how the join and the callees name it from the variable `x`, and the compile error a join
 * into it gives where `x` is a media block's own handle.
 */
const TARGETS: Record<Target, TargetShape> = {
  identifier: { value: "[1, 2]", at: "x", onHandle: "TSV041" },
  property: { value: "{ l: [1, 2] }", at: "x.l", onHandle: "TSV037" },
  index: { value: "[[1, 2]]", at: "x[0]", onHandle: "TSV043" },
};

/**
 * Where `x` is declared around the join's lines, whether a function can name it, and whether `callFixedReferences`
 * frees its name from the copy where no block and no function the call reaches changes it. `self` holds a media
 * block's handle, which takes no list join: such a member is a compile error.
 */
const KINDS: Record<Kind, KindShape | null> = {
  root: { wrap: (value, body) => [`let x = ${value}`, ...body], named: true, freed: true },
  global: { wrap: (value, body) => [`global x = ${value}`, ...body], named: true, freed: false },
  local: {
    wrap: (value, body) => ["function g {", `  let x = ${value}`, ...indent(body), "}", "g()"],
    named: false,
    freed: true,
  },
  parameter: {
    wrap: (value, body) => ["function g(x) {", ...indent(body), "}", `g(${value})`],
    named: false,
    freed: true,
  },
  loop: {
    wrap: (value, body) => [`for x in [${value}] {`, ...indent(body), "}"],
    named: false,
    freed: true,
  },
  self: null,
};

const RUNNERS: readonly Runner[] = ["call", "unreached", "method", "nested", "block", "goto"];

const indent = (lines: readonly string[]) => lines.map((line) => `  ${line}`);

/** The program of one member: a list `other` the callees change where they cannot name `x`, the callees, then `x`. */
function program({ value, at }: TargetShape, shape: KindShape, runner: Runner): string {
  const changed = shape.named ? at : "other";
  const callee = (...body: string[]) => [
    "function f: integer {",
    "  wait 2 s",
    ...indent(body),
    "}",
  ];
  const functions = {
    call: callee(`${changed}.removeFirst()`, "return 5"),
    unreached: [...callee("return 5"), "function w {", `  ${changed}.removeFirst()`, "}"],
    method: callee("return 4"),
    nested: callee(`${changed} += [9]`, "return 5"),
    block: callee("return 5"),
    goto: callee("goto after", "return 5"),
  }[runner];
  const join = runner === "method" ? `${at} += [${at}.removeFirst() + f()]` : `${at} += [f()]`;
  const body = [
    ...(runner === "block"
      ? ["timer(duration: 1 s, async: true) {", `  ${at}.removeFirst()`, "}"]
      : []),
    join,
    `say ${at}, instant`,
  ];
  return [
    "let other = [0, 0]",
    ...functions,
    ...shape.wrap(value, body),
    "exit",
    "label after",
    'say "after", instant',
    "exit",
  ].join("\n");
}

/** The copies the member's module keeps: none only for a freed name whose callee and blocks leave it unchanged. */
function copiesOf(target: TargetShape, shape: KindShape, runner: Runner): number {
  if (target !== TARGETS.identifier || !shape.freed) return 1;
  if (runner === "method" || runner === "block") return 1;
  return shape.named && (runner === "call" || runner === "nested") ? 1 : 0;
}

const WAYS = {
  plain: {},
  restored: { restoreAtStops: true },
  forked: { forkAtStops: true },
} as const;

test("a += through a waiting author call gives the list read before its right side, for every target, kind and runner (#4589)", async () => {
  const failures: string[] = [];
  for (const [target, targetShape] of Object.entries(TARGETS))
    for (const [kind, shape] of Object.entries(KINDS)) {
      if (shape === null) {
        const source = [
          'let x = playAudio async "m.mp3" {',
          `  ${targetShape.at} += [1]`,
          "}",
          "exit",
        ].join("\n");
        const codes = compileProject([{ path: "main.tease", source }])
          .diagnostics.filter((diagnostic) => diagnostic.severity === "error")
          .map((diagnostic) => diagnostic.code);
        if (JSON.stringify(codes) !== JSON.stringify([targetShape.onHandle]))
          failures.push(`${target} of a ${kind} variable: ${codes.join(", ")}`);
        continue;
      }
      for (const runner of RUNNERS) {
        const name = `${target} of a ${kind} variable, ${runner}`;
        const result = compileProject([
          { path: "main.tease", source: program(targetShape, shape, runner) },
        ]);
        const errors = result.diagnostics.filter((diagnostic) => diagnostic.severity === "error");
        if (result.plan === null || errors.length > 0) {
          failures.push(`${name}: ${errors.map((error) => error.code).join(", ")}`);
          continue;
        }
        const { plan } = result;
        const copies =
          generateJavaScript(plan).module.match(
            /rt\.prepareValue\(K\[\d+\], \d+, rt\.referenceValue\(/gu,
          )?.length ?? 0;
        if (copies !== copiesOf(targetShape, shape, runner))
          failures.push(`${name}: ${copies} copies`);
        const expected = runner === "goto" ? ["after"] : ["[1, 2, 5]"];
        for (const [way, options] of Object.entries(WAYS)) {
          const events: InterpreterEvent[] = [];
          const played = await playGenerated({ plan, events, ...options });
          const said = events.flatMap((event) =>
            event.kind === "say"
              ? [event.text]
              : event.kind === "runtimeFailure"
                ? [event.code]
                : [],
          );
          if (played.ended !== "halted" || JSON.stringify(said) !== JSON.stringify(expected))
            failures.push(`${name} (${way}): ${played.ended} ${JSON.stringify(said)}`);
        }
      }
    }
  assert.deepEqual(failures, []);
});
