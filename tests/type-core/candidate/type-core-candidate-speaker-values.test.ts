// A speaker's name used as a value on the candidate route (#4315, #4437): the built-in `player`, a declared speaker, in
// any file, and the contextual `speaker`, taken at the positions `SPEAKER_POSITIONS` (`core/slice-syntax/`) lists and
// played as V30 says; elsewhere refused at the value, and `toJson` of a value that may hold a speaker (#4553).
// A member read plans beside the checker's own warning there, checked when the script runs (#4436, ruling 81957).

import assert from "node:assert/strict";
import test from "node:test";

import { compileProjectWithBackend } from "../../../src/compiler.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { spanIn } from "../../helpers/type-core-answer-pairs.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { playContinued } from "../../helpers/runtime/emitted-play.js";
import { runGlobals } from "../../helpers/type-core-route.js";
import { filesOf, ROW_TEMPLATES } from "../../helpers/type-core/row-templates.js";

type Files = readonly { readonly path: string; readonly source: string }[];

const OPTIONS = { globals: ["hostValue"] };
const HOST = 'speaker host { displayName: "Host" }\n';
/** A speaker whose fields are literals. */
const A = 'speaker a { displayName: "A" }\n';
/** `a` in objects nested past the route's deepest read of a value. */
const DEEP = `${"{ p: ".repeat(257)}a${" }".repeat(257)}`;
const HOSTS: readonly SerializableRuntimeValue[] = [1, "x", null];
/** The host values a source's runs take: a row's own, or each of `HOSTS` where it reads the host value, else one. */
const hostsOf = (files: Files, expected: Expected): readonly SerializableRuntimeValue[] =>
  "hosts" in expected && expected.hosts !== undefined
    ? expected.hosts
    : files.some((file) => file.source.includes("hostValue"))
      ? HOSTS
      : HOSTS.slice(0, 1);

/** A run with a host value, as V30 states it: it ends having said these texts, or fails with a code at a text. */
type Ran = { readonly says: readonly string[] } | { readonly fails: string; readonly at: string };

/**
 * What the route gives a source, stated before it runs: a plan and its run, the same for each host value or one per host
 * value (the row's own `hosts` where the others would repeat a path), errors (`code` at a text, no plan), or a refusal
 * with its reason at a text (`spanIn`'s form); a plan's `gates`, where a row states them, those its warnings record.
 */
type Hosts = {
  readonly hosts?: readonly SerializableRuntimeValue[];
  readonly gates?: readonly string[];
};
type Expected =
  | ({ readonly run: Ran } & Hosts)
  | ({ readonly runs: readonly Ran[] } & Hosts)
  | { readonly errors: readonly (readonly [code: string, at: string])[] }
  | { readonly refused: string; readonly at: string };

const main = (source: string): Files => [{ path: "main.tease", source: `${source}\nexit\n` }];

/** The route's answer to `files`, as JSON in the shape `placed` gives, with each host value's run. */
function routed(files: Files, expected: Expected): string {
  try {
    const result = compileProjectWithBackend(files, OPTIONS, CORE_BACKEND);
    const errors = result.diagnostics.filter((diagnostic) => diagnostic.severity === "error");
    if (result.plan === null)
      return JSON.stringify(
        errors.map((d) => [d.code, d.path, d.span.start.offset, d.span.end.offset]),
      );
    const plan = result.plan;
    const runs = hostsOf(files, expected).map((hostValue) => {
      const run = runGlobals(plan, { hostValue });
      return run.failure === null && run.status === "halted"
        ? { says: run.said.map(({ text }) => text) }
        : { status: run.status, failure: run.failure };
    });
    return JSON.stringify(
      "gates" in expected
        ? { gates: result.diagnostics.flatMap((d) => d.runCheck?.gate ?? []), runs }
        : runs,
    );
  } catch (error) {
    if (!(error instanceof CandidateOutsideSlice)) throw error;
    const { what, path, site } = error;
    return JSON.stringify({ refused: what, path, start: site.start, end: site.end });
  }
}

/** `expected` as JSON in the shape `routed` gives, its texts placed in `files`' main source. */
function placed(files: Files, expected: Expected): string {
  const { path, source } = files[0]!;
  const span = (at: string) => spanIn(source, at);
  if ("refused" in expected)
    return JSON.stringify({ refused: expected.refused, path, ...span(expected.at) });
  if ("errors" in expected)
    return JSON.stringify(
      expected.errors.map(([code, at]) => [code, path, span(at).start, span(at).end]),
    );
  const runs = "run" in expected ? hostsOf(files, expected).map(() => expected.run) : expected.runs;
  const ran = runs.map((one) => {
    if ("says" in one) return { says: one.says };
    const { start, end } = span(one.at);
    return { status: "failed", failure: `${one.fails}@${start}:${end}` };
  });
  return JSON.stringify(
    "gates" in expected && expected.gates !== undefined
      ? { gates: expected.gates, runs: ran }
      : ran,
  );
}

// (each row's answer by V30 §12, §13, §16, §37 and ADR 0021 rules 1.1, 1.5 and 1.7, stated before the route runs; a run is
// stated once where the host values 1, "x" and null run alike or none is read, else for each in turn)
const ROWS: readonly (readonly [name: string, files: Files, expected: Expected])[] = [
  ["the player's name", main("let who = player"), { run: { says: [] } }],
  ["a declared speaker's name", main(`${HOST}let who = host`), { run: { says: [] } }],
  ["a written speaker type", main(`${HOST}let who: speaker = host`), { run: { says: [] } }],
  [
    "a copy names the same speaker",
    main(`${HOST}let a = host\nlet b = a\nif a == b {\n  say "same"\n}`),
    { run: { says: ["same"] } },
  ],
  [
    "!= by identity",
    main(`${HOST}let who = host\nif who != player {\n  say "other"\n}`),
    { run: { says: ["other"] } },
  ],
  [
    "a switch's subject and cases",
    main(
      `${HOST}let who = host\nswitch who {\n  case host {\n    say "h"\n  }\n  case player {\n    say "p"\n  }\n}`,
    ),
    { run: { says: ["h"] } },
  ],
  [
    "a store into a variable, joined",
    main(
      `${HOST}let w = player\nif hostValue == 1 {\n  w = host\n}\nif w == host {\n  say "h"\n} else {\n  say "p"\n}`,
    ),
    { runs: [{ says: ["h"] }, { says: ["p"] }, { says: ["p"] }] },
  ],
  [
    "a global",
    main(`${HOST}global g = null\ng = host\nif g == host {\n  say "g"\n}`),
    { run: { says: ["g"] } },
  ],
  [
    "a function's named argument",
    main(
      `${HOST}function isHost(w) {\n  return w == host\n}\nif isHost(w: player) {\n  say "y"\n} else {\n  say "n"\n}`,
    ),
    { run: { says: ["n"] } },
  ],
  [
    "a returned value",
    main(`${HOST}function lead {\n  return host\n}\nlet w = lead()\nif w == host {\n  say "h"\n}`),
    { run: { says: ["h"] } },
  ],
  [
    "a speaker another file declares",
    [
      { path: "main.tease", source: 'let who = vera\nif who == vera {\n  say "v"\n}\nexit\n' },
      { path: "part.tease", source: 'speaker vera { displayName: "V" }\nexit\n' },
    ],
    { run: { says: ["v"] } },
  ],
  [
    "a speaker a function declares",
    main(
      'function setup {\n  speaker inner { displayName: "I" }\n}\nlet who = inner\nif who == inner {\n  say "i"\n}',
    ),
    { run: { says: ["i"] } },
  ],
  [
    "parentheses",
    main('let who = (player)\nif (who) == (player) {\n  say "same"\n}'),
    { run: { says: ["same"] } },
  ],
  [
    "text cannot start as a speaker",
    main(`${HOST}let w: string = host`),
    { errors: [["TSV041", "«host»\nexit"]] },
  ],
  ["a later whole number", main("let who = player\nwho = 3"), { errors: [["TSV041", "3"]] }],
  // (V30 §12: a later `null` makes the variable optional, #4146)
  [
    "a later null",
    main('let who = player\nwho = null\nif who == player {\n  say "p"\n} else {\n  say "n"\n}'),
    { run: { says: ["n"] } },
  ],
  [
    "a later host value is checked at its store",
    main("let who = player\nwho = hostValue"),
    { run: { fails: "TSR058", at: "who = «hostValue»" } },
  ],
  [
    "a host value before the speaker that decides its place is checked",
    main(`${HOST}let who = hostValue\nwho = host`),
    { run: { fails: "TSR058", at: "let who = «hostValue»" } },
  ],
  [
    "a returned speaker in a written whole-number place",
    main("function f(x) {\n  return x\n}\nlet n: integer = f(player)"),
    { errors: [["TSV041", "f(player)"]] },
  ],
  [
    "an undeclared name keeps its error",
    main("let who = nobody"),
    { errors: [["TSV002", "nobody"]] },
  ],
  [
    "a type test of outside data beside a field store",
    main(
      'player.alias = "pet"\nif hostValue is speaker {\n  if hostValue is speaker {\n    say "yes"\n  }\n}',
    ),
    { run: { says: [] } },
  ],
  [
    "a field store beside another speaker's value",
    main(`${HOST}let w = host\nplayer.alias = "pet"\nif w == host {\n  say "h"\n}`),
    { run: { says: ["h"] } },
  ],
  [
    "a field store of a speaker used as a value (#2819)",
    main(`${HOST}let w = host\nhost.alias = "pet"`),
    { refused: "this use of a speaker", at: "«host».alias" },
  ],
  ["a say of a speaker", main(`${HOST}say host`), { run: { says: ["<speaker host>"] } }],
  [
    "an object's property",
    main('let o = { lead: player }\nif o.lead == player {\n  say "p"\n}'),
    { run: { says: ["p"] } },
  ],
  [
    "a for over a list of speakers",
    main(`${HOST}let xs = [host]\nfor s in xs {\n  say s\n}`),
    { run: { says: ["<speaker host>"] } },
  ],
  [
    "a store into an element",
    main(`${HOST}let xs = [player]\nxs[0] = host\nif xs[0] == host {\n  say "h"\n}`),
    { run: { says: ["h"] } },
  ],
  [
    "a host value stored into a speaker list's element is checked",
    main("let xs = [player]\nxs[0] = hostValue"),
    { run: { fails: "TSR058", at: "xs[0] = «hostValue»" }, hosts: ["x"] },
  ],
  [
    "a store into a dict value",
    main(`${HOST}let d = dict{ "a": player }\nd["a"] = host\nif d["a"] == host {\n  say "h"\n}`),
    { run: { says: ["h"] } },
  ],
  [
    "otherwise",
    main(
      `${HOST}let w: speaker? = null\nif hostValue == 1 {\n  w = host\n}\nlet v = w otherwise player\nif v == host {\n  say "h"\n} else {\n  say "p"\n}`,
    ),
    { runs: [{ says: ["h"] }, { says: ["p"] }], hosts: [1, null] },
  ],
  [
    "a type test",
    main(
      `${HOST}let w: speaker? = null\nif hostValue == 1 {\n  w = host\n}\nif w is speaker {\n  say "s"\n}`,
    ),
    { runs: [{ says: ["s"] }, { says: [] }], hosts: [1, null] },
  ],
  [
    "a speaker declaration's property",
    main(`${HOST}speaker a { lead: host }\nsay a`),
    { run: { says: ["<speaker a>"] } },
  ],
  [
    "a parameter's default",
    main(
      `${HOST}function f(w = host) {\n  return w == host\n}\nif f() {\n  say "d"\n}\nif not f(w: player) {\n  say "p"\n}`,
    ),
    { run: { says: ["d", "p"] } },
  ],
  [
    "the contextual speaker in its own declaration's property (#4558)",
    main('speaker a {\n  displayName: "A"\n  lead: speaker\n}\nsay a'),
    { refused: "this speaker property", at: "lead: «speaker»" },
  ],
  // (a speaker's start values are not all checked at the session's start, as `n: hostValue otherwise 3` is not, #4557, so
  // `toJson` of a value that may hold a speaker is refused, #4553, even where its fields are literals; one that holds
  // none, outside data alone included, is not)
  [
    "toJson of a speaker (#4553)",
    main(`${A}say toJson(a)`),
    { refused: "this use of a speaker", at: "toJson(«a»)" },
  ],
  [
    "toJson of a speaker in a list (#4553)",
    main(`${A}say toJson([a])`),
    { refused: "this use of a speaker", at: "toJson(«[a]»)" },
  ],
  [
    "toJson of a speaker behind a written list (#4553)",
    main(`${A}function g: list {\n  return [a]\n}\nsay toJson(g())`),
    { refused: "this use of a speaker", at: "toJson(«g()»)" },
  ],
  [
    "toJson of a speaker in an object behind a written list (#4553)",
    main(`${A}function g: list {\n  return [{ s: a }]\n}\nsay toJson(g())`),
    { refused: "this use of a speaker", at: "toJson(«g()»)" },
  ],
  [
    "toJson of a speaker in a dict behind a written dict (#4553)",
    main(`${A}function g: dict {\n  return dict{ "s": a }\n}\nsay toJson(g())`),
    { refused: "this use of a speaker", at: "toJson(«g()»)" },
  ],
  [
    "toJson of a speaker below the walk's end (#4553)",
    main(`${A}say toJson(${DEEP})`),
    { refused: "this use of a speaker", at: `toJson(«${DEEP}»)` },
  ],
  [
    "toJson of a speaker stored into a written list's element (#4553)",
    main(`${A}let w: list = [1]\nw[0] = a\nsay toJson(w)`),
    { refused: "this use of a speaker", at: "toJson(«w»)" },
  ],
  // (a speaker taken at a position that is no part of a value starts no walk of `toJson`'s argument, `speakerParts`)
  [
    "toJson of a written list without a speaker, beside a speaker taken as a value",
    main(`${A}let w = a\nfunction g: list {\n  return [1]\n}\nsay toJson(g())`),
    { run: { says: ["[1]"] } },
  ],
  [
    "toJson of outside data beside a speaker",
    main(`${A}say toJson(hostValue)`),
    { runs: [{ says: ["1"] }, { says: ['"x"'] }, { says: ["null"] }] },
  ],
  [
    "toJson of the contextual speaker (#4553)",
    main(`${A}say as a "\${toJson(speaker)}"`),
    { refused: "this use of a speaker", at: "toJson(«speaker»)" },
  ],
  // (a `speaker` item at a part's entry stands for no value where no speaker's name or `speaker` is read)
  [
    "toJson of a written list beside a helper taking speakers into a list, where no speaker is read",
    main(
      `${A}function pair(x: speaker, y: speaker) {\n  return [x, y]\n}\nsay as a "Hi"\nfunction g: list {\n  return [1]\n}\nsay toJson(g())`,
    ),
    { run: { says: ["Hi", "[1]"] } },
  ],
  [
    "an operator other than == and !=",
    main(`${HOST}let r = 1..host`),
    { refused: "this use of a speaker", at: "1..«host»" },
  ],
  [
    "a speaker's member read (#4436, ruling 81957)",
    main(`${HOST}say host.displayName`),
    // (the member rule's gate alone, not the value rule's beside it)
    { run: { says: ["Host"] }, gates: ["this member or element read"] },
  ],
  [
    "the contextual speaker",
    main(`${HOST}say as host "\${speaker == host}"`),
    { run: { says: ["true"] } },
  ],
  // (#5805: a set literal's member and a global's start value, V30 §16 and §37; a set is no way past `save`'s TSV043,
  // V30 §25, nor past `toJson`'s refusal, #4553)
  [
    "a global's start value beside the value its declaration stores (#5805)",
    main(`${HOST}global g = player, default: host\nif g == player {\n  say "p"\n}`),
    { run: { says: ["p"] } },
  ],
  [
    "a saved set of speakers (#5805)",
    main(`${HOST}let s = set[host]\nsave s as "k"`),
    { errors: [["TSV043", 'save «s» as "k"']] },
  ],
  [
    "a saved global that holds a set of speakers (#5805)",
    main(`${HOST}global g = set[host]\nsave g as "k"`),
    { errors: [["TSV043", 'save «g» as "k"']] },
  ],
  [
    "a set of speakers as a load's default (#5805)",
    main(`${HOST}let v = load "k", default: set[host]`),
    { errors: [["TSV043", "«set[host]»"]] },
  ],
  [
    "toJson of a set of speakers (#4553, #5805)",
    main(`${A}say toJson(set[a])`),
    { refused: "this use of a speaker", at: "toJson(«set[a]»)" },
  ],
  [
    "toJson of a global that holds a speaker (#4553, #5805)",
    main(`${A}global g = a\nsay toJson(g)`),
    { refused: "this use of a speaker", at: "toJson(«g»)" },
  ],
  [
    "toJson of a global that holds a set of speakers (#4553, #5805)",
    main(`${A}global g = set[a]\nsay toJson(g)`),
    { refused: "this use of a speaker", at: "toJson(«g»)" },
  ],
];

test("a speaker's name is a value at the positions the route takes it, and runs as V30 §37 says; elsewhere it is refused", () => {
  for (const [name, files, expected] of ROWS)
    for (const mode of HELD_MODES)
      assert.deepEqual(
        mode.run(() => routed(files, expected)),
        placed(files, expected),
        `${name} [${mode.name}]`,
      );
});

// (V30 §16: a set's members are equal by `==`, a speaker's by identity, V30 §37; a restored or forked session keeps the
// identity of each speaker the set and the global name)
test("a set's speakers and a global's speaker stay the same speakers across a wait, restored and forked (#5805)", async () => {
  const source = `${HOST}global g = host\nglobal all = set[g, player]\nlet s = set[host, player, host]\nwait 1 s\nsay s.length\nsay s.first == host\nsay s == set[player, host]\nsay g == host\nsay all.first == g\nsay all.last == player\nexit`;
  assert.deepEqual((await playContinued(source)).said, [
    "2",
    "true",
    "true",
    "true",
    "true",
    "true",
  ]);
});

/**
 * The rows whose errors the language text decides, with the route's errors (`spanIn`'s form): rule 1.5
 * types a call's result a speaker, which a written integer refuses; V30 §13 narrows a speaker in a case that cannot
 * match it; a speaker `otherwise` a fallback in a written integer or text place, or as the fallback of a written
 * `integer?` (r4-484), is TSV041 at the fallback (#4455) and at the store (#3976).
 */
const DECLARED: ReadonlyMap<string, readonly (readonly [code: string, at: string])[]> = new Map([
  ["returnStatement 3 player", [["TSV041", "f(player)"]]],
  ["returnStatement 3 boss", [["TSV041", "f(boss)"]]],
  ["returnStatement 3 w", [["TSV041", "f(w)"]]],
  ["switchStatement 3 w", [["TSV041", "string? = «w»"]]],
  [
    "binaryExpression 0 player",
    [
      ["TSV041", "integer = «player»"],
      ["TSV041", "otherwise «1»"],
    ],
  ],
  [
    "binaryExpression 0 boss",
    [
      ["TSV041", "integer = «boss»"],
      ["TSV041", "otherwise «1»"],
    ],
  ],
  [
    "binaryExpression 0 w",
    [
      ["TSV041", "integer = «w»"],
      ["TSV041", "otherwise «1»"],
    ],
  ],
  ...["player", "boss", "w"].map(
    (speaker): readonly [string, readonly (readonly [code: string, at: string])[]] => [
      `binaryExpression 1 ${speaker}`,
      [
        ["TSV041", `integer = «a otherwise ${speaker}»`],
        ["TSV041", `otherwise «${speaker}»`],
      ],
    ],
  ),
  [
    "interactionExpression 17 player",
    [
      ["TSV041", "string = «player»"],
      ["TSV041", 'otherwise «askText("q")»'],
    ],
  ],
  [
    "interactionExpression 17 boss",
    [
      ["TSV041", "string = «boss»"],
      ["TSV041", 'otherwise «askText("q")»'],
    ],
  ],
  [
    "interactionExpression 17 w",
    [
      ["TSV041", "string = «w»"],
      ["TSV041", 'otherwise «askText("q")»'],
    ],
  ],
]);

test("each open row's template with a speaker in place of the host value the language text decides has its stated errors and no plan", () => {
  const subjects: Readonly<Record<string, string>> = {
    player: "",
    boss: 'speaker boss { displayName: "Boss" }\n',
    w: 'speaker boss { displayName: "Boss" }\nlet w = boss\n',
  };
  const declared: string[] = [];
  for (const [row, templates] of Object.entries(ROW_TEMPLATES))
    for (const [at, template] of (templates ?? []).entries()) {
      // EVIDENCE: invariant: the templates' keys are syntax rows (`ROW_TEMPLATES`' type).
      const files =
        typeof template === "string" ? filesOf(row as never, `${template}\nexit\n`) : template;
      if (!files.some((file) => file.source.includes("hostValue"))) continue;
      for (const [subject, prefix] of Object.entries(subjects)) {
        const name = `${row} ${at} ${subject}`;
        const errors = DECLARED.get(name);
        if (errors === undefined) continue;
        const project = files.map((file, index) => ({
          path: file.path,
          source: (index === 0 ? prefix : "") + file.source.replaceAll("hostValue", subject),
        }));
        declared.push(name);
        const result = compileProjectWithBackend(project, OPTIONS, CORE_BACKEND);
        const source = project[0]!.source;
        assert.deepEqual(
          {
            plan: result.plan !== null,
            errors: result.diagnostics
              .filter((d) => d.severity === "error")
              .map((d) => `${d.code}@${d.span.start.offset}`),
          },
          {
            plan: false,
            errors: errors.map(([code, text]) => `${code}@${spanIn(source, text).start}`),
          },
          name,
        );
      }
    }
  assert.deepEqual(declared.sort(), [...DECLARED.keys()].sort());
});
