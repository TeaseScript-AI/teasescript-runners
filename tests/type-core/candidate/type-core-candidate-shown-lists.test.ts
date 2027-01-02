import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProjectWithBackend, compileSource } from "../../../src/compiler.js";
import { analyseCore } from "../../../src/type-inference/core/answers.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import type { CompilationResult } from "../../../src/compiler.js";
import { VALUE_KIND_NAMES, VALUE_KINDS, type ValueKind } from "../../../src/values/value-kinds.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import {
  candidate,
  inBothOrders,
  OPTIONS,
  sited,
} from "../../helpers/type-core/type-core-candidate-setup.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/*
 * #3144: a list at `${…}` judged as today's checker judges it (V30 §16), for every kind a type can spell but `null`, no
 * written type alone on this route (`VALUE_KINDS`, its `shown` deciding whether `${…}` shows it). A list of only kinds
 * it cannot show is TSV042; one whose kinds it shows only in part, refused by #5107's name where today gives TSV043 or,
 * at a literal's element, TSV042 (ruling 62995); a shown one plans.
 */

/** A form's source for a type `t`, and where TSV042 stands for a kind `${…}` cannot show (each `[needle, shift]`). */
interface Member {
  readonly source: string;
  readonly sites: readonly (readonly [string, number])[];
}

const at = (needle: string, shift = 0): readonly [string, number] => [needle, shift];
const host = (t: string): string => `let h: ${t} = hostValue\n`;

/** The claim's forms: a literal's element, a held list by its written element type, an inner list, a typed ingress. */
const CLAIM: Readonly<Record<string, (t: string) => Member>> = {
  inline: (t) => ({ source: `${host(t)}say "\${[h]}"`, sites: [at("[h]", 1)] }),
  "inline in parentheses": (t) => ({
    source: `${host(t)}say "\${([h, h])}"`,
    sites: [at("[h", 1), at(" h]", 1)],
  }),
  held: (t) => ({ source: `${host(`list[${t}]`)}say "\${h}"`, sites: [at("${h}", 2)] }),
  // (today reports a value that is no literal at the part's expression, its parentheses included)
  "held in parentheses": (t) => ({
    source: `${host(`list[${t}]`)}say "\${(h)}"`,
    sites: [at("(h)")],
  }),
  inner: (t) => ({ source: `${host(`list[list[${t}]]`)}say "\${h[0]}"`, sites: [at("h[0]")] }),
  inferred: (t) => ({ source: `${host(t)}let l = [h]\nsay "\${l}"`, sites: [at("${l}", 2)] }),
  fromJson: (t) => ({
    source: `let s: string = hostValue\nlet h: list[${t}] = fromJson(s, default: [])\nsay "\${h}"`,
    sites: [at("${h}", 2)],
  }),
  load: (t) => ({
    source: `let h: list[${t}] = load("k", default: [])\nsay "\${h}"`,
    sites: [at("${h}", 2)],
  }),
  "written empty": (t) => ({
    source: `let h: list[${t}] = []\nsay "\${h}"`,
    sites: [at("${h}", 2)],
  }),
};

/**
 * #5107's forms, whose kinds hold `null` beside the type's own, which `${…}` shows: where the type's is one it cannot
 * show, TSV043 at the operand as written, or TSV042 at a literal's element (the check leaves
 * `null` aside); the route refuses each by #5107's name, since a declaration may lend kinds no stored item holds
 * (ruling 62995).
 */
const PARTLY: Readonly<
  Record<
    string,
    (t: string) => Member & { readonly code: string; readonly warnings: readonly string[] }
  >
> = {
  "optional element": (t) => mayBe(`${host(`list[(${t})?]`)}say "\${h}"`, at("${h}", 2)),
  "optional element in parentheses": (t) =>
    mayBe(`${host(`list[(${t})?]`)}say "\${(h)}"`, at("(h)")),
  "optional list": (t) => mayBe(`${host(`list[${t}]?`)}say "\${h}"`, at("${h}", 2)),
  "optional parameter": (t) =>
    mayBe(`function show(h: list[(${t})?]) {\n  say "\${h}"\n}\nshow(hostValue)`, at("${h}", 2)),
  "optional inner": (t) =>
    mayBe(`${host(`list[list[(${t})?]]`)}say "\${(h[0])}"`, at("(h[0])"), [store, store, store]),
  "inline optional": (t) => unshown(`${host(`(${t})?`)}say "\${[h]}"`, at("[h]", 1)),
  "inline optional first": (t) => unshown(`${host(`(${t})?`)}say "\${[h, null]}"`, at("[h", 1)),
  "inline optional last": (t) => unshown(`${host(`(${t})?`)}say "\${[null, h]}"`, at(" h]", 1)),
  "inline optional in parentheses": (t) =>
    unshown(`${host(`(${t})?`)}say "\${([(h)])}"`, at("(h)")),
};
// #6358 tracks the repeated warning for each layer at a single store.
const store = "warning TSV041";
function mayBe(source: string, site: readonly [string, number], warnings = [store, store]) {
  return { source, sites: [site], code: "TSV043", warnings };
}
function unshown(source: string, site: readonly [string, number]) {
  return { source, sites: [site], code: "TSV042", warnings: [store] };
}

/** A spelling of each written kind; one without fails the family, so a kind added to `VALUE_KINDS` cannot go untested. */
const SPELLINGS: Partial<Record<ValueKind, string>> = {
  list: "list[integer]",
  set: "set[integer]",
  dict: "dict[string, integer]",
};
const KINDS = VALUE_KIND_NAMES.filter((kind) => VALUE_KINDS[kind].written && kind !== "null");
const spelled = (kind: ValueKind): string => SPELLINGS[kind] ?? kind;
const shows = (kind: ValueKind): boolean => VALUE_KINDS[kind].shown !== null;

const errors = (diagnostics: readonly string[]): string[] =>
  diagnostics.filter((diagnostic) => diagnostic.startsWith("error")).sort();
/** A result's errors with their sentences, `CODE@offset sentence`. */
const said = (result: Pick<CompilationResult, "diagnostics">): string[] =>
  result.diagnostics
    .filter((diagnostic) => diagnostic.severity === "error")
    .map((d) => `${d.code}@${d.span.start.offset} ${d.message}`)
    .sort();
/** A route's answer: its plan and errors, or the name it refuses the program by. */
type Answer = { plan: boolean; errors: string[] } | { refused: string };
/**
 * The route's answer in both orders, one compile each: its errors' sentences (`said`), their spans (`spans`,
 * `CODE@start:end`) and a refusal's span (`at`, `start:end`).
 */
const routed = (source: string) =>
  inBothOrders((): { answer: Answer; said: string[]; spans: string[]; at: string | null } => {
    try {
      const result = candidate(source);
      return {
        answer: { plan: result.plan !== null, errors: errors(sited(result)) },
        said: said(result),
        spans: result.diagnostics
          .filter((d) => d.severity === "error")
          .map((d) => `${d.code}@${d.span.start.offset}:${d.span.end.offset}`)
          .sort(),
        at: null,
      };
    } catch (error) {
      if (error instanceof CandidateOutsideSlice)
        return {
          answer: { refused: error.what },
          said: [],
          spans: [],
          at: `${error.site.start}:${error.site.end}`,
        };
      throw error;
    }
  });
function plannedWarnings(result: CompilationResult, source: string): string[] {
  assert.ok(result.plan !== null, source);
  return result.diagnostics.map(({ severity, code }) => `${severity} ${code}`);
}

test("each form of a list at `${…}` meets each written kind (#3144)", () => {
  const unspelled = KINDS.filter(
    (kind) =>
      VALUE_KINDS[kind].type === "parts" && SPELLINGS[kind] === undefined && kind !== "object",
  );
  assert.deepEqual(unspelled, []);
  assert.ok(KINDS.some(shows) && KINDS.some((kind) => !shows(kind)));
});

for (const [form, member] of Object.entries(CLAIM))
  test(`a list at \`\${…}\` ${form}: TSV042 at its sites for each kind it cannot show, a plan for the rest (#3144, V30 §16)`, () => {
    const wrong: string[] = [];
    for (const kind of KINDS) {
      const { source, sites } = member(spelled(kind));
      const program = `${source}\nexit\n`;
      const expected = shows(kind)
        ? []
        : sites.map(([needle, shift]) => `error TSV042@${source.indexOf(needle) + shift}`).sort();
      const { answer } = routed(program);
      if (
        JSON.stringify(answer) !== JSON.stringify({ plan: expected.length === 0, errors: expected })
      )
        wrong.push(`${kind}: expected ${expected.join(", ")}, got ${JSON.stringify(answer)}`);
    }
    assert.deepEqual(wrong, []);
  });

for (const [form, member] of Object.entries(PARTLY)) {
  test(`a list with an ${form} plans for each kind it can show (#5107)`, () => {
    for (const kind of KINDS.filter(shows)) {
      const { source, warnings } = member(spelled(kind));
      const program = `${source}\nexit\n`;
      assert.deepEqual(
        inBothOrders(() => plannedWarnings(compileSource(program, OPTIONS), program)),
        warnings,
        program,
      );
    }
  });
  test(`a list at \`\${…}\` with an ${form}: today's error and #5107's refusal for each kind it cannot show, a plan for the rest (#5107)`, () => {
    const wrong: string[] = [];
    for (const kind of KINDS.filter((kind) => !shows(kind))) {
      const { source, sites, code } = member(spelled(kind));
      const program = `${source}\nexit\n`;
      const expected = sites.map(
        ([needle, shift]) => `error ${code}@${source.indexOf(needle) + shift}`,
      );
      const route = routed(program).answer;
      const today = errors(sited(compileSource(program, OPTIONS)));
      if (
        JSON.stringify(today) !== JSON.stringify(expected) ||
        JSON.stringify(route) !==
          JSON.stringify({ refused: "a list at ${…} of which only some kinds can be shown" })
      )
        wrong.push(
          `${kind}: expected ${expected.join(", ")}, got ${JSON.stringify({ today, route })}`,
        );
    }
    assert.deepEqual(wrong, []);
  });
}

/**
 * #5107's deciding sources, each answer at every occurrence: an error's code at an operand, a plan, or a refusal's name
 * at its site with C11's own reports, an operand by its text and its `${…}`. The base's answer, a refusal where kinds
 * are shown in part or the program makes a type or null test (rulings 62556, 62995); the controls keep their errors.
 */
type At = readonly [string, number];
type Sited = readonly (readonly [string, string, number])[];
type Decided = "plan" | Sited | { readonly refused: string; readonly at: At; readonly c11: Sited };
const DECIDING: readonly (readonly [string, string, Decided])[] = [
  [
    "early exit keeps proof",
    'let h: list[object]? = hostValue\nif h == null { exit }\nsay "${h}"',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["h", 1],
      c11: [["partly", "h", 1]],
    },
  ],
  [
    "parentheses keep proof",
    'let h: list[object]? = hostValue\nif (h) != null { say "${(( h ))}" }',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["(( h ))", 1],
      c11: [["partly", "(( h ))", 1]],
    },
  ],
  [
    "branch join loses proof",
    'let h: list[object]? = hostValue\nif h != null { say "present" }\nsay "${h}"',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["h", 1],
      c11: [["partly", "h", 1]],
    },
  ],
  [
    "whole store loses proof",
    'let h: list[object]? = hostValue\nif h != null {\n  h = hostValue\n  say "${h}"\n}',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["h", 1],
      c11: [["partly", "h", 1]],
    },
  ],
  [
    "wrong binding has no proof",
    'let h: list[object]? = hostValue\nlet other: list[object]? = hostValue\nif other != null { say "${h}" }',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["h", 1],
      c11: [["partly", "h", 1]],
    },
  ],
  [
    "fixed index keeps proof",
    'let xs: list[list[object]?] = hostValue\nif xs[0] != null { say "${xs[0]}" }',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["xs[0]", 1],
      c11: [["partly", "xs[0]", 1]],
    },
  ],
  [
    "unrelated index write keeps proof",
    'let xs: list[list[object]?] = hostValue\nif xs[0] != null {\n  xs[1] = null\n  say "${xs[0]}"\n}',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["xs[0]", 1],
      c11: [["partly", "xs[0]", 1]],
    },
  ],
  [
    "index variable write loses proof",
    'let xs: list[list[object]?] = hostValue\nlet i: integer = 0\nif xs[i] != null {\n  i = 1\n  say "${xs[i]}"\n}',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["xs[i]", 1],
      c11: [["partly", "xs[i]", 1]],
    },
  ],
  [
    "computed index has no stable proof",
    'let xs: list[list[object]?] = hostValue\nlet i: integer = 0\nif xs[i + 1] != null { say "${xs[i + 1]}" }',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["xs[i + 1]", 1],
      c11: [["partly", "xs[i + 1]", 1]],
    },
  ],
  [
    "narrow the element, not just outer null",
    'let h: list[object?]? = hostValue\nif h != null { say "${h}" }',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["h", 1],
      c11: [["partly", "h", 1]],
    },
  ],
  [
    "type test removes optional elements",
    'let h: list[list[integer]?] = hostValue\nif h is list[list[integer]] { say "${h}" }',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["h", 1],
      c11: [["partly", "h", 1]],
    },
  ],
  [
    "held list with nested typed dict union",
    'let h: list[(dict[string, string | integer])?] = hostValue\nsay "${h}"',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["h", 1],
      c11: [["partly", "h", 1]],
    },
  ],
  [
    "held list with mixed nested collections",
    'let h: list[(set[dict[string, list[integer?]]])?] = hostValue\nsay "${h}"',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["h", 1],
      c11: [["partly", "h", 1]],
    },
  ],
  [
    "held list with bare nested collection",
    'let h: list[list?] = hostValue\nsay "${h}"',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["h", 1],
      c11: [["partly", "h", 1]],
    },
  ],
  [
    "root optional collection under flat parentheses",
    'let h: list[object]? = hostValue\nsay "${( h )}"',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["( h )", 1],
      c11: [["partly", "( h )", 1]],
    },
  ],
  [
    "root optional collection under nested parentheses",
    'let h: list[object]? = hostValue\nsay "${( (h) )}"',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["( (h) )", 1],
      c11: [["partly", "( (h) )", 1]],
    },
  ],
  [
    "root optional collection with comment in group",
    'let h: list[object]? = hostValue\nsay "${( /* choices */ h )}"',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["( /* choices */ h )", 1],
      c11: [["partly", "( /* choices */ h )", 1]],
    },
  ],
  [
    "nested optional from typed literal null",
    'let h: list[object?] = [null]\nsay "${h}"',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["h", 1],
      c11: [["partly", "h", 1]],
    },
  ],
  [
    "guarded shown control",
    'let h: list[string]? = hostValue\nif h != null { say "${h}" }',
    "plan",
  ],
  ["unknown shown control", 'let h = [hostValue]\nsay "${h}"', "plan"],
  [
    "open beside unshown",
    'let h = [hostValue, {n: 1}]\nsay "${h}"',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["h", 1],
      c11: [["partly", "h", 1]],
    },
  ],
  [
    "transfer gate control",
    'function show(h: list[object?]) { say "${h}" }\nshow(hostValue)',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["h", 1],
      c11: [["partly", "h", 1]],
    },
  ],
  [
    "null-only type test screen control",
    'let h: list[object?] = hostValue\nif h is list[null] { say "${h}" }',
    { refused: "this written type", at: ["null", 0], c11: [] },
  ],
  [
    "null-only literal cell control",
    'let entry: object? = hostValue\nif entry == null { say "${[entry]}" }',
    { refused: "a literal cell whose complete type is not established", at: ["entry", 1], c11: [] },
  ],
  [
    "whole type test allows only null in else",
    'let h: list[object]? = hostValue\nif h is not list[object] { say "${h}" }',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["h", 1],
      c11: [["partly", "h", 1]],
    },
  ],
  [
    "element type test cannot exclude mixed lists",
    'let h: list[object?] = hostValue\nif h is not list[object] { say "${h}" }',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["h", 1],
      c11: [["partly", "h", 1]],
    },
  ],
  [
    "typed copy inside its source guard",
    'let h: list[object]? = hostValue\nif h != null {\n  let copy: list[object]? = h\n  say "${(copy)}"\n}',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["(copy)", 1],
      c11: [["partly", "(copy)", 1]],
    },
  ],
  [
    "dict values with shown and unshown elements",
    'let d: dict[string, string | object] = hostValue\nsay "${d.values}"',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["d.values", 1],
      c11: [["partly", "d.values", 1]],
    },
  ],
  [
    "dict lookup inside a literal with shown and unshown kinds",
    'let d: dict[string, string | object] = hostValue\nsay "${[d["key"]]}"',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ['d["key"]', 1],
      c11: [["partly", 'd["key"]', 1]],
    },
  ],
  [
    "inline nested collection obtained from dict lookup",
    'let d: dict[string, list[integer]?] = hostValue\nsay "${[d["key"]]}"',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ['d["key"]', 1],
      c11: [["partly", 'd["key"]', 1]],
    },
  ],
  [
    "held list with spoken numbers and objects derived from dict",
    'let d: dict[string, integer | object] = hostValue\nlet xs = d.values\nsay "${xs}"',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["xs", 1],
      c11: [["partly", "xs", 1]],
    },
  ],
  [
    "dict values with two shown kinds",
    'let d: dict[string, string | integer | object] = hostValue\nsay "${d.values}"',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["d.values", 1],
      c11: [["partly", "d.values", 1]],
    },
  ],
  [
    "whole bare-list test allows only null in negative branch",
    'let h: list[object]? = hostValue\nif h is not list { say "${h}" }',
    "plan",
  ],
  [
    "same typed list in positive and negative branches",
    'let h: list[object]? = hostValue\nif h is list[object] {\n  say "${h}"\n} else {\n  say "${h}"\n}',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["h", 1],
      c11: [
        ["partly", "h", 1],
        ["partly", "h", 2],
      ],
    },
  ],
  [
    "same typed list in negative branch after early exit",
    'let h: list[object]? = hostValue\nif h is list[object] { exit }\nsay "${h}"',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["h", 1],
      c11: [["partly", "h", 1]],
    },
  ],
  [
    "explicit equality to null remains a control",
    'let h: list[object]? = hostValue\nif h == null { say "${h}" }',
    "plan",
  ],
  [
    "literal decisive bare test",
    'let h: list[object]? = hostValue\nif h is not list { say "${[(h)]}" }',
    "plan",
  ],
  [
    "same fixed cell",
    'let xs: list[list[object]?] = hostValue\nif xs[0] is not list { say "${[xs[0]]}" }',
    "plan",
  ],
  [
    "different fixed cell",
    'let xs: list[list[object]?] = hostValue\nif xs[0] is not list { say "${[xs[1]]}" }',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["xs[1]", 1],
      c11: [["partly", "xs[1]", 1]],
    },
  ],
  [
    "same stable key",
    'let d: dict[string, list[object]?] = hostValue\nif d["a"] is not list { say "${[d["a"]]}" }',
    "plan",
  ],
  [
    "different stable key",
    'let d: dict[string, list[object]?] = hostValue\nif d["a"] is not list { say "${[d["b"]]}" }',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ['d["b"]', 1],
      c11: [["partly", 'd["b"]', 1]],
    },
  ],
  [
    "fresh store, known list",
    'let h: list[object]? = hostValue\nif h is not list {\n  h = [{n: 1}]\nsay "${[h]}"\n}',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["h", 1],
      c11: [["partly", "h", 1]],
    },
  ],
  [
    "fresh store, different optional cell",
    'let xs: list[list[object]?] = hostValue\nlet h: list[object]? = xs[0]\nif h is not list {\n  h = xs[1]\nsay "${[h]}"\n}',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["h", 1],
      c11: [["partly", "h", 1]],
    },
  ],
  [
    "fresh host store",
    'let h: list[object]? = hostValue\nif h is not list {\n  h = hostValue\nsay "${[h]}"\n}',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["h", 1],
      c11: [["partly", "h", 1]],
    },
  ],
  [
    "same input, guard and join",
    'let h: list[object]? = hostValue\nif h is not list { say "skip" }\nsay "${h}"',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["h", 1],
      c11: [["partly", "h", 1]],
    },
  ],
  [
    "fixed projection from a temporary with guard",
    'let h: list[object]? = hostValue\nif h is not list { say "${[[h]][0]}" }',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["[[h]][0]", 1],
      c11: [["partly", "[[h]][0]", 1]],
    },
  ],
  [
    "fixed projection from a temporary without guard",
    'let h: list[object]? = hostValue\nsay "${[[h]][0]}"',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["[[h]][0]", 1],
      c11: [["partly", "[[h]][0]", 1]],
    },
  ],
  [
    "nested list is an unshown selected value",
    'let h: list[object]? = hostValue\nif h is not list { say "${[[h]]}" }',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["[h]", 1],
      c11: [["partly", "[h]", 1]],
    },
  ],
  [
    "fallback with guard",
    'let h: list[object]? = hostValue\nif h is not list { say "${[(h otherwise null)]}" }',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["(h otherwise null)", 1],
      c11: [["partly", "(h otherwise null)", 1]],
    },
  ],
  [
    "fallback without guard",
    'let h: list[object]? = hostValue\nsay "${[(h otherwise null)]}"',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["(h otherwise null)", 1],
      c11: [["partly", "(h otherwise null)", 1]],
    },
  ],
  [
    "inferred list with guarded producer",
    'let h: list[object]? = hostValue\nif h is not list {\n  let saved = [h]\nsay "${saved}"\n}',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["saved", 1],
      c11: [["partly", "saved", 1]],
    },
  ],
  [
    "inferred list after replacing guarded producer",
    'let h: list[object]? = hostValue\nif h is not list {\n  let saved = [h]\n  h = [{n: 1}]\nsay "${saved}"\n}',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["saved", 1],
      c11: [["partly", "saved", 1]],
    },
  ],
  [
    "inferred list with unrelated condition",
    'let h: list[object]? = hostValue\nlet flag: boolean = true\nif flag {\n  let saved = [h]\nsay "${saved}"\n}',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["saved", 1],
      c11: [["partly", "saved", 1]],
    },
  ],
  [
    "view under unrelated condition",
    'let d: dict[string, string | object] = hostValue\nlet flag: boolean = true\nif flag { say "${d.values}" }',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["d.values", 1],
      c11: [["partly", "d.values", 1]],
    },
  ],
  [
    "view under bare dict test",
    'let d: dict[string, string | object] = hostValue\nif d is dict { say "${d.values}" }',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["d.values", 1],
      c11: [["partly", "d.values", 1]],
    },
  ],
  [
    "view under positive parameterized test",
    'let d: dict[string, string | object] = hostValue\nif d is dict[string, string] { say "${d.values}" }',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["d.values", 1],
      c11: [["partly", "d.values", 1]],
    },
  ],
  [
    "view under negative parameterized test",
    'let d: dict[string, string | object] = hostValue\nif d is not dict[string, string] { say "${d.values}" }',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["d.values", 1],
      c11: [["partly", "d.values", 1]],
    },
  ],
  [
    "stored view under bare dict test",
    'let d: dict[string, string | object] = hostValue\nif d is dict {\n  let saved = d.values\nsay "${saved}"\n}',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["saved", 1],
      c11: [["partly", "saved", 1]],
    },
  ],
  [
    "stored view under positive parameterized test",
    'let d: dict[string, string | object] = hostValue\nif d is dict[string, string] {\n  let saved = d.values\nsay "${saved}"\n}',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["saved", 1],
      c11: [["partly", "saved", 1]],
    },
  ],
  [
    "nonoptional list negative parameterized test",
    'let h: list[object] = hostValue\nif h is not list[object] { say "${h}" }',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["h", 1],
      c11: [["partly", "h", 1]],
    },
  ],
  [
    "collection proof supplies elements",
    'let h: list[object?] = hostValue\nif h is list[object] { say "${h}" }',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["h", 1],
      c11: [["partly", "h", 1]],
    },
  ],
  [
    "held distinct stable projection",
    'let xs: list[list[object]?] = hostValue\nif xs[0] is not list { say "${(xs[1])}" }',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["(xs[1])", 1],
      c11: [["partly", "(xs[1])", 1]],
    },
  ],
  [
    "literal scalar whose list query is skipped",
    'let d: dict[string, string | object] = hostValue\nif d["a"] is not object { say "${[d["a"]]}" }',
    "plan",
  ],
  [
    "non-list guarded interpolation control",
    'let h: string? = hostValue\nif h != null { say "${h}" }',
    "plan",
  ],
  [
    "view after replacing guarded receiver",
    'let d: dict[string, string | object] = hostValue\nif d is dict[string, string] {\n  d = dict{a: {n: 1}}\nsay "${d.values}"\n}',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["d.values", 1],
      c11: [["partly", "d.values", 1]],
    },
  ],
  [
    "typed optional holder of guarded fallback",
    'let h: list[object]? = hostValue\nif h is not list {\n  let saved: list[object]? = (h otherwise null)\nsay "${saved}"\n}',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["saved", 1],
      c11: [["partly", "saved", 1]],
    },
  ],
  [
    "inferred optional holder of guarded fallback",
    'let h: list[object]? = hostValue\nif h is not list {\n  let saved = (h otherwise null)\nsay "${saved}"\n}',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["saved", 1],
      c11: [["partly", "saved", 1]],
    },
  ],
  [
    "same cell replacement drops exact exclusion",
    'let xs: list[list[object]?] = hostValue\nif xs[0] is not list {\n  xs[0] = [{n: 1}]\nsay "${[xs[0]]}"\n}',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["xs[0]", 1],
      c11: [["partly", "xs[0]", 1]],
    },
  ],
  [
    "conjoined outer mask and unresolved exclusion",
    'let h: list[object]? = hostValue\nif h is list and h is not list[object] { say "${h}" }',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["h", 1],
      c11: [["partly", "h", 1]],
    },
  ],
  [
    "conjoined outer mask and a reachable unshown list",
    'let h: list[object]? = hostValue\nif h is list and h is not list[string] { say "${h}" }',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["h", 1],
      c11: [["partly", "h", 1]],
    },
  ],
  [
    "outer null comparison and unresolved exclusion",
    'let h: list[object]? = hostValue\nif h != null and h is not list[object] { say "${h}" }',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["h", 1],
      c11: [["partly", "h", 1]],
    },
  ],
  [
    "unresolved exclusion before outer null comparison",
    'let h: list[object]? = hostValue\nif h is not list[object] and h != null { say "${h}" }',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["h", 1],
      c11: [["partly", "h", 1]],
    },
  ],
  [
    "conjoined proof at scalar cell",
    'let d: dict[string, string | object] = hostValue\nif d["a"] is string and d["a"] is not object { say "${[d["a"]]}" }',
    {
      refused: "a literal cell whose complete type is not established",
      at: ['d["a"]', 1],
      c11: [],
    },
  ],
  [
    "guarded return supplies a selected value",
    'function pick(h: list[object]?) {\n  if h is not list { return h }\n  return null\n}\nsay "${[pick(hostValue)]}"',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["pick(hostValue)", 1],
      c11: [["partly", "pick(hostValue)", 1]],
    },
  ],
  [
    "written alias of derived root with surviving proof",
    'let h: list[object]? = hostValue\nif h is not list {\n  let saved: list[object]? = [[h]][0][0]\nsay "${saved}"\n}',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["saved", 1],
      c11: [["partly", "saved", 1]],
    },
  ],
  [
    "computed index tests a path candidate cannot name",
    'let xs: list[list[object]?] = hostValue\nlet i: integer = 0\nif xs[i + 1] is not list { say "${[xs[i + 1]]}" }',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["xs[i + 1]", 1],
      c11: [["partly", "xs[i + 1]", 1]],
    },
  ],
  [
    "conditional copy of a decisive source, held",
    'let x: list[object]? = hostValue\nlet b: boolean = hostValue\nif x is not list {\n  let y: list[object]? = null\n  if b { y = x }\n  say "${y}"\n}',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["y", 1],
      c11: [["partly", "y", 1]],
    },
  ],
  [
    "conditional copy of a decisive source, literal",
    'let x: list[object]? = hostValue\nlet b: boolean = hostValue\nif x is not list {\n  let y: list[object]? = null\n  if b { y = x }\n  say "${[y]}"\n}',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["y", 1],
      c11: [["partly", "y", 1]],
    },
  ],
  [
    "copy or null on both branches",
    'let x: list[object]? = hostValue\nlet b: boolean = hostValue\nif x is not list {\n  let y: list[object]? = [{n: 1}]\n  if b { y = x } else { y = null }\n  say "${y}"\n}',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["y", 1],
      c11: [["partly", "y", 1]],
    },
  ],
  [
    "conditional store of external data",
    'let x: list[object]? = hostValue\nlet b: boolean = hostValue\nlet y: list[object]? = null\nif b { y = x }\nsay "${y}"',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["y", 1],
      c11: [["partly", "y", 1]],
    },
  ],
  [
    "view whose known entry comes later in the written order",
    'let d: dict[string, string | object | range] = dict{a: 1..3}\nsay "${d.values}"',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["d.values", 1],
      c11: [["partly", "d.values", 1]],
    },
  ],
  [
    "stored view whose known entry comes later in the written order",
    'let d: dict[string, string | object | range] = dict{a: 1..3}\nlet v = d.values\nsay "${v}"',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["v", 1],
      c11: [["partly", "v", 1]],
    },
  ],
  [
    "copy/held/no part",
    'let x: list[object]? = hostValue\nlet b: boolean = true\nif x is not list {\n  let y: list[object]? = null\n  if b { y = x }\n    say "${y}"\n}',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["y", 1],
      c11: [["partly", "y", 1]],
    },
  ],
  [
    "copy/held/negative string",
    'let x: list[object]? = hostValue\nlet b: boolean = true\nif x is not list {\n  let y: list[object]? = null\n  if b { y = x }\n  if y is not string {\n    say "${y}"\n  }\n}',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["y", 1],
      c11: [["partly", "y", 1]],
    },
  ],
  [
    "copy/held/exactly written type",
    'let x: list[object]? = hostValue\nlet b: boolean = true\nif x is not list {\n  let y: list[object]? = null\n  if b { y = x }\n  if y is list[object]? {\n    say "${y}"\n  }\n}',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["y", 1],
      c11: [["partly", "y", 1]],
    },
  ],
  [
    "copy/held/nonnull",
    'let x: list[object]? = hostValue\nlet b: boolean = true\nif x is not list {\n  let y: list[object]? = null\n  if b { y = x }\n  if y != null {\n    say "${y}"\n  }\n}',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["y", 1],
      c11: [["partly", "y", 1]],
    },
  ],
  [
    "copy/held/null",
    'let x: list[object]? = hostValue\nlet b: boolean = true\nif x is not list {\n  let y: list[object]? = null\n  if b { y = x }\n  if y == null {\n    say "${y}"\n  }\n}',
    "plan",
  ],
  [
    "copy/literal/no part",
    'let x: list[object]? = hostValue\nlet b: boolean = true\nif x is not list {\n  let y: list[object]? = null\n  if b { y = x }\n    say "${[y]}"\n}',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["y", 1],
      c11: [["partly", "y", 1]],
    },
  ],
  [
    "copy/literal/negative string",
    'let x: list[object]? = hostValue\nlet b: boolean = true\nif x is not list {\n  let y: list[object]? = null\n  if b { y = x }\n  if y is not string {\n    say "${[y]}"\n  }\n}',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["y", 1],
      c11: [["partly", "y", 1]],
    },
  ],
  [
    "copy/literal/exactly written type",
    'let x: list[object]? = hostValue\nlet b: boolean = true\nif x is not list {\n  let y: list[object]? = null\n  if b { y = x }\n  if y is list[object]? {\n    say "${[y]}"\n  }\n}',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["y", 1],
      c11: [["partly", "y", 1]],
    },
  ],
  [
    "copy/literal/nonnull",
    'let x: list[object]? = hostValue\nlet b: boolean = true\nif x is not list {\n  let y: list[object]? = null\n  if b { y = x }\n  if y != null {\n    say "${[y]}"\n  }\n}',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["y", 1],
      c11: [["partly", "y", 1]],
    },
  ],
  [
    "copy/literal/null",
    'let x: list[object]? = hostValue\nlet b: boolean = true\nif x is not list {\n  let y: list[object]? = null\n  if b { y = x }\n  if y == null {\n    say "${[y]}"\n  }\n}',
    { refused: "a literal cell whose complete type is not established", at: ["y", 1], c11: [] },
  ],
  [
    "dict view with 1 object properties named values",
    'let d: dict[string, string | object] = dict{a: "yes"}\nlet o = {values: d}\nsay "${o.values.values}"',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["o.values.values", 1],
      c11: [["partly", "o.values.values", 1]],
    },
  ],
  [
    "dict view with 5 object properties named values",
    'let d: dict[string, string | object] = dict{a: "yes"}\nlet o = {values: {values: {values: {values: {values: d}}}}}\nsay "${o.values.values.values.values.values.values}"',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["o.values.values.values.values.values.values", 1],
      c11: [["partly", "o.values.values.values.values.values.values", 1]],
    },
  ],
  [
    'control: let e: string? = hostValue say "${[e]}"',
    'let e: string? = hostValue\nsay "${[e]}"',
    "plan",
  ],
  ['control: let e: object? = null say "${[e]}"', 'let e: object? = null\nsay "${[e]}"', "plan"],
  [
    'control: let h: list[object]? = null say "${h}"',
    'let h: list[object]? = null\nsay "${h}"',
    "plan",
  ],
  [
    'narrowed: let h: list[object]? = hostValue if h != null { say "${h}" }',
    'let h: list[object]? = hostValue\nif h != null {\n  say "${h}"\n}',
    {
      refused: "a list at ${…} of which only some kinds can be shown",
      at: ["h", 1],
      c11: [["partly", "h", 1]],
    },
  ],
];

/** An operand's span, `start:end`: its first occurrence after its part's `${`, or from the start for part 0. */
const spanOf = (source: string, [text, part]: At): string => {
  let open = -2;
  for (let n = 0; n < part; n++) open = source.indexOf("${", open + 2);
  const start = source.indexOf(text, open + 2);
  return `${start}:${start + text.length}`;
};
const spansOf = (source: string, sited: Sited): string[] =>
  sited.map(([code, text, part]) => `${code}@${spanOf(source, [text, part])}`).sort();

test("the deciding sources get their answers at each occurrence in both orders (#5107)", () => {
  const wrong: string[] = [];
  for (const [name, source, decided] of DECIDING) {
    const program = `${source}\nexit\n`;
    const route = routed(program);
    const refusal = decided !== "plan" && "refused" in decided ? decided : null;
    const sited = decided !== "plan" && !("refused" in decided) ? decided : [];
    const expected = {
      answer: decided === "plan" ? "plan" : refusal !== null ? refusal.refused : "errors",
      spans: spansOf(program, sited),
      at: refusal === null ? null : spanOf(program, refusal.at),
      c11: refusal === null ? [] : spansOf(program, refusal.c11),
    };
    const got = {
      answer:
        "refused" in route.answer ? route.answer.refused : route.answer.plan ? "plan" : "errors",
      spans: route.spans,
      at: route.at,
      // (where the route refuses, C11's own reports at every occurrence, in both orders: an error, or `partly`)
      c11:
        refusal === null
          ? []
          : inBothOrders(() =>
              analyseCore(coreRequest([{ path: "main.tease", source: program }])!)
                .diagnostics.flatMap((d) =>
                  "rule" in d && d.rule.rule === "shown" && d.rule.list !== undefined
                    ? [
                        `${d.rule.list === "partly" ? "partly" : d.code}@${d.site.start}:${d.site.end}`,
                      ]
                    : [],
                )
                .sort(),
            ),
    };
    if (JSON.stringify(got) !== JSON.stringify(expected))
      wrong.push(`${name}: ${JSON.stringify({ got, expected })}`);
  }
  assert.deepEqual(wrong, []);
});

/** Round 3's chain of object properties named `values` (comment 61966): each step is walked as a dict's view would be. */
test("a dict's view read through eight object properties named `values` plans (#5107)", () => {
  const source = [
    'let d: dict[string, string | object] = dict{a: "yes"}',
    "let o0 = d",
    ...Array.from({ length: 8 }, (_, i) => `let o${i + 1} = {values: o${i}}`),
    `say "\${o8${".values".repeat(9)}}"`,
    "exit",
    "",
  ].join("\n");
  assert.deepEqual(routed(source).answer, { plan: true, errors: [] });
});

const copied = (declared: string, test: string, body: (say: string) => string): string[] =>
  ["y", "[y]"].map(
    (site) => `let x: ${declared} = hostValue\nif ${test} {\n${body(`say "\${${site}}"`)}\n}`,
  );
const COPY = (say: string) => `  let y = x\n  ${say}`;
const SECOND = (say: string) => `  let first = x\n  let y = first\n  ${say}`;
const TESTED = (test: string) => (say: string) => `  let y = x\n  if ${test} { ${say} }`;

/**
 * Rulings 62322 and 62556: in a program that makes a type or null test, C11 withholds its list errors, since a kept
 * kind, a copy, a fallback's contract or an arm its subject cannot take can carry kinds out from under the test; each
 * such read is refused by #5107's name, whether today's checker reports one there or not (#5134, #5140).
 */
const UNPROVED: readonly string[] = [
  'let h: list[object] = hostValue\nif h is not list[object] { say "${h}" }',
  'let h: list[object] = hostValue\nif h is not list[object] { say "${[h]}" }',
  'let h: list[object?] = hostValue\nif h is not list[object] { say "${[h]}" }',
  'let h: list[object]? = hostValue\nif h is list and h is not list[object] { say "${h}" }',
  'let h: list[object]? = hostValue\nif h is list and h is not list[string] { say "${h}" }',
  ...copied("list[object]", "x is not list[object]", COPY),
  ...copied("list[object]", "x is list and x is not list[object]", COPY),
  copied("list[object]", "x is not list[object]", TESTED("y is list"))[0]!,
  ...copied("list[object]", "x is not list[object]", TESTED("y is not string")),
  ...copied("list[object]", "x is not list[object]", SECOND),
  'let x: list[object] = hostValue\nif x is not list[object]? { say "${x}" }',
  'let x: list[object] = hostValue\nif x is not list[object]? { say "${[x]}" }',
  ...copied("list[object]", "x is not list[object]?", SECOND),
  'let x: list[object?]? = hostValue\nif x == null {\n  let y = x otherwise [null]\n  say "${y}"\n}',
  'let x: list[object?]? = hostValue\nwhile x is not list {\n  let y = x otherwise [null]\n  say "${y}"\n  break\n}',
  'let c: list[string?] = hostValue\nif c[0] is list[object] { say "${[c[0]]}" }',
  'let c: list[string?] = hostValue\nif c[0] is object { say "${[c[0]]}" }',
  'let v: string? = hostValue\nlet c = { cell: v }\nif c.cell is list[object] { say "${[c.cell]}" }',
  'let c: dict[string, string?] = hostValue\nif c["key"] is list[object] { say "${[c["key"]]}" }',
];

test("a list of kinds `${…}` cannot show, in a program that makes a type or null test, is refused by #5107's name (#3144)", () => {
  const wrong = UNPROVED.filter((source) => {
    const { answer } = routed(`${source}\nexit\n`);
    return (
      !("refused" in answer) ||
      answer.refused !== "a list at ${…} of which only some kinds can be shown"
    );
  });
  assert.deepEqual(wrong, []);
});

/**
 * The program is the compile's files together (ruling 62322): its test refuses the read wherever it stands, after the
 * read, a `while`'s (its falsity alone, after an `or`), in a function, called or not, or in another file, a test of
 * an unknown value or of one that cannot hold a list too; a condition that tests neither type nor null leaves TSV042.
 */
test("a type or null test refuses a list `${…}` cannot show from anywhere in the program (#3144)", () => {
  const read = 'let h: list[object] = hostValue\nsay "${h}"\n';
  const check = 'function check(k: list[object]) {\n  if k is not list[object] { say "k" }\n}\n';
  const control = `${read}let n = 0\nif n > 0 { say "n" }\nexit\n`;
  const refused = "a list at ${…} of which only some kinds can be shown";
  const answer = (files: readonly string[]) =>
    inBothOrders(() => {
      const project = files.map((source, i) => ({
        path: i === 0 ? "main.tease" : "lib.tease",
        source,
      }));
      try {
        return errors(sited(compileProjectWithBackend(project, OPTIONS, CORE_BACKEND)));
      } catch (error) {
        if (error instanceof CandidateOutsideSlice) return error.what;
        throw error;
      }
    });
  const projects: readonly (readonly [readonly string[], string | readonly string[]])[] = [
    [
      [`${read}let k: list[object] = hostValue\nif k is not list[object] { say "k" }\nexit\n`],
      refused,
    ],
    [[`${read}let k: list[object] = hostValue\nwhile k is list[object] { exit }\nexit\n`], refused],
    [
      [
        `${read}let k: list[object] = hostValue\nlet n = 0\nwhile n > 0 or k is list[object] { exit }\nexit\n`,
      ],
      refused,
    ],
    [[`${read}let u = hostValue\nif u != null { say "u" }\nexit\n`], refused],
    [[`${check}${read}check(h)\nexit\n`], refused],
    [[`${check}${read}exit\n`], refused],
    [[`${read}exit\n`, check], refused],
    [[`${read}let k: list[object]? = hostValue\nif k != null { say "k" }\nexit\n`], refused],
    [[`${read}let k: string? = hostValue\nif k != null { say "k" }\nexit\n`], refused],
    [[`${read}let e: list[object?] = hostValue\nif e[0] != null { say "e" }\nexit\n`], refused],
    [[control], errors(sited(compileSource(control, OPTIONS)))],
  ];
  const wrong = projects.filter(
    ([files, expected]) => JSON.stringify(answer(files)) !== JSON.stringify(expected),
  );
  assert.deepEqual(wrong, []);
});
