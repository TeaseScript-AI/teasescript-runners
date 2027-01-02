// A join's operands by collection kind on the candidate route (#2266, V30 §§4, 12, 16): each operation (`+`, `+=`,
// `union`) by list and set operands, written in place or through variables, with elements that fit (landing in the
// collection the join makes) or do not; a written whole-number side met by a fraction (#4574); and the fix a chain of
// joins writes, which declares the whole result's collection (#5300's round 2). Four held modes, plans run.

import assert from "node:assert/strict";
import test from "node:test";

import { compileProjectWithBackend } from "../../../src/compiler.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { runGlobals } from "../../helpers/type-core-route.js";

type Kind = "list" | "set";
/** Plays and says `said`; errors of `codes`, each message holding every one of `holds`; or the route refuses it. */
type Answer =
  | { readonly said: string }
  | { readonly codes: readonly string[]; readonly holds: readonly string[] }
  | { readonly refused: string };

/** What the route gives for `source`, in the answer's form where it matches, else what it gave. */
function answerOf(
  source: string,
  answer: Answer,
  mode: (typeof HELD_MODES)[number],
): Answer | string {
  let compiled;
  try {
    compiled = mode.run(() =>
      compileProjectWithBackend([{ path: "main.tease", source }], { globals: [] }, CORE_BACKEND),
    );
  } catch (thrown) {
    if (!(thrown instanceof CandidateOutsideSlice)) throw thrown;
    return { refused: thrown.what };
  }
  const { plan, diagnostics } = compiled;
  const errors = diagnostics.filter((d) => d.severity === "error");
  if (plan === null)
    return "codes" in answer &&
      errors.map((d) => d.code).join() === answer.codes.join() &&
      errors.every((d) => answer.holds.every((part) => d.message.includes(part)))
      ? answer
      : `errors ${errors.map((d) => `${d.code} ${d.message}`).join(" | ")}`;
  const ran = runGlobals(plan, {});
  return ran.failure === null
    ? { said: ran.said.map((each) => each.text).join(" | ") }
    : ran.failure;
}

const literal = (kind: Kind, element: string): string =>
  `${kind === "set" ? "set" : ""}[${element}]`;
const typeOf = (kind: Kind): string =>
  kind === "set" ? "set[integer | string]" : "list[integer | string]";

interface Member {
  readonly name: string;
  readonly source: string;
  readonly answer: Answer;
}

/** Every member of operation × left × right × provenance × elements. */
function matrix(): Member[] {
  const members: Member[] = [];
  for (const op of ["+", "+=", "union"] as const)
    for (const left of ["list", "set"] as const)
      for (const right of ["list", "set"] as const)
        for (const provenance of ["literal", "variable"] as const)
          for (const elements of ["fitting", "mixed"] as const) {
            const name = `${op} ${left}/${right} ${provenance} ${elements}`;
            const first = literal(left, "1");
            const second = literal(right, elements === "mixed" ? '"elm"' : "2");
            const [l, r] = provenance === "literal" ? [first, second] : ["a", "b"];
            const before = provenance === "literal" ? "" : `let a = ${first}\nlet b = ${second}\n`;
            const joinable = op === "union" || (left === "list" && right === "list");
            // (a fitting join lands in the collection it makes, a `union` its receiver's kind, so a wrong kind errs)
            const landing =
              elements === "fitting" && joinable
                ? `: ${op === "union" && left === "set" ? "set" : "list"}[integer]`
                : "";
            const join =
              op === "+="
                ? `let joined${landing} = ${l}\njoined += ${r}\n`
                : `let joined${landing} = ${op === "+" ? `${l} + ${r}` : `${l}.union(${r})`}\n`;
            const source = `${before}${join}say joined\nexit\n`;
            const spelled = op === "union" ? "union() would mix" : `'${op}' would mix`;
            const answer: Answer = !joinable
              ? // (`+` and `+=` take lists, whatever their elements hold: an error per set operand, no mixed one)
                {
                  codes: [left, right].filter((kind) => kind === "set").map(() => "TSV043"),
                  holds: [],
                }
              : elements === "fitting"
                ? { said: "[1, 2]" }
                : {
                    codes: ["TSV044"],
                    holds: [spelled, `A ${left} holds one type.`, typeOf(left)],
                  };
            members.push({ name, source, answer });
          }
  return members;
}

test("every member of a join's operation by collection kinds answers as its row says", () => {
  const members = matrix();
  assert.equal(new Set(members.map((member) => member.name)).size, members.length);
  for (const member of members)
    for (const mode of HELD_MODES)
      assert.deepEqual(
        answerOf(member.source, member.answer, mode),
        member.answer,
        `${member.name} [${mode.name}]`,
      );
});

// #4574: a written type's whole numbers met by the other side's numbers keep that type where V30 §16 joins them into
// numbers, so the route refuses the join by name; each operation by list and set operands, the written side on either
const WHOLE_WITH_NUMBERS = "a join of a written type's whole numbers with numbers";

test("a written whole-number side met by a fraction answers as the base, a union with a set refused by #4574", () => {
  for (const op of ["+", "+=", "union"] as const)
    for (const left of ["list", "set"] as const)
      for (const right of ["list", "set"] as const)
        for (const side of ["left", "right"] as const) {
          const [whole, fraction] = side === "left" ? [left, right] : [right, left];
          const [l, r] = side === "left" ? ["w", "f"] : ["f", "w"];
          const written = whole === "set" ? "set[integer]" : "list[integer]";
          // (a `+=` whose written side is the left one writes it on its target: an inferred copy widens by its stores)
          const join =
            op === "+="
              ? `let joined${side === "left" ? `: ${written}` : ""} = ${l}\njoined += ${r}\n`
              : `let joined = ${op === "+" ? `${l} + ${r}` : `${l}.union(${r})`}\n`;
          const source = `let w: ${written} = ${literal(whole, "1")}\nlet f = ${literal(fraction, "2.5")}\n${join}say joined\nexit\n`;
          const sets = [left, right].filter((kind) => kind === "set").length;
          // (the base's answer; a `union` with a set, which the base played unchecked, refused under #4574 instead)
          const answer: Answer =
            op !== "union" && sets > 0
              ? { codes: Array.from({ length: sets }, () => "TSV043"), holds: [] }
              : op === "+="
                ? side === "left"
                  ? { codes: ["TSV044"], holds: ["'+=' would mix"] }
                  : { said: "[2.5, 1]" }
                : { refused: WHOLE_WITH_NUMBERS };
          for (const mode of HELD_MODES)
            assert.deepEqual(
              answerOf(source, answer, mode),
              answer,
              `${op} ${left}/${right} written ${side} [${mode.name}]`,
            );
        }
});

// a chain of joins: the error names the operation it is at, its kind's sentence; the declaration writes the whole
// result's collection, nested layers included (V30 §§13, 16)
const CHAINS: readonly (readonly [string, Answer])[] = (
  [
    [
      '[1].union(set[2].union(["elm"]))',
      [
        "union() would mix",
        "A set holds",
        "put the type of the list before '='",
        "as in ': list[integer | string]'",
      ],
    ],
    [
      'set[1].union([2] + ["elm"])',
      [
        "'+' would mix",
        "A list holds",
        "put the type of the set before '='",
        "as in ': set[integer | string]'",
      ],
    ],
    [
      'set[1].union([2].union(["elm"]))',
      [
        "union() would mix",
        "A list holds",
        "put the type of the set before '='",
        "as in ': set[integer | string]'",
      ],
    ],
    [
      '[1].union(set[2]) + ["elm"]',
      [
        "'+' would mix",
        "A list holds",
        "put the type of the list before '='",
        "as in ': list[integer | string]'",
      ],
    ],
    [
      'set[set[1]].union(set[set["elm"]])',
      [
        "union() would mix",
        "put the type of the set before '='",
        "as in ': set[set[integer | string]]'",
      ],
    ],
    [
      'set[[1]].union(set[["elm"]])',
      [
        "union() would mix",
        "put the type of the set before '='",
        "as in ': set[list[integer | string]]'",
      ],
    ],
    [
      '[set[1]].union([set["elm"]])',
      [
        "union() would mix",
        "put the type of the list before '='",
        "as in ': list[set[integer | string]]'",
      ],
    ],
  ] as const
).map(
  ([join, holds]) =>
    [`let joined = ${join}\nsay joined\nexit\n`, { codes: ["TSV044"], holds }] as const,
);

test("a chain of joins declares its whole result's collection, the error the kind of the operation it is at", () => {
  for (const [source, answer] of [
    ...CHAINS,
    // (no declaration: the type in words is the whole result's)
    [
      'say [1].union(set[2].union(["elm"]))\nexit\n',
      {
        codes: ["TSV044"],
        holds: ["A set holds", "declare the list with the type 'list[integer | string]'"],
      },
    ] as const,
  ])
    for (const mode of HELD_MODES)
      assert.deepEqual(answerOf(source, answer, mode), answer, `${source} [${mode.name}]`);
});
