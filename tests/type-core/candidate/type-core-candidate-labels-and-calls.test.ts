// The candidate route's labels, gotos, ends and file calls (#5714, #5708, #5715, #5703), against V30 §26, §29 and §30:
// each plans and runs as the language says, and a value a transfer can bring is never proved by what ran before it
// (V30 §13: a compile error, or a warning and a check when the script runs).

import assert from "node:assert/strict";
import test from "node:test";

import { compileProjectWithBackend } from "../../../src/compiler.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { firstStop } from "../../helpers/type-core/emitted-build.js";
import { OPTIONS, typeChecks } from "../../helpers/type-core/type-core-candidate-setup.js";

type Files = readonly { readonly path: string; readonly source: string }[];

/** A project: files after `main.tease` each start with a line `#file PATH`. */
function projectOf(text: string): Files {
  return text
    .split("\n#file ")
    .map((part, index) =>
      index === 0
        ? { path: "main.tease", source: `${part}\n` }
        : {
            path: part.slice(0, part.indexOf("\n")),
            source: `${part.slice(part.indexOf("\n") + 1)}\n`,
          },
    );
}

function compiled(files: Files) {
  return compileProjectWithBackend(files, OPTIONS, CORE_BACKEND);
}

/** A run to its first stop with `hostValue`: what it said, and its failure's code. */
function run(plan: InstructionPlan, hostValue: SerializableRuntimeValue = null) {
  const { events } = firstStop(plan, { globals: { hostValue } });
  const failure = events.find((event) => event.kind === "runtimeFailure");
  return {
    says: events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
    failure: failure?.kind === "runtimeFailure" ? failure.code : null,
  };
}

test("a goto of a tagged pick starts the file it draws: a plan without a diagnostic, which runs as V30 says", () => {
  const { plan, diagnostics } = compiled(
    projectOf('goto tagged "x"\n#file a.tease\n---\ntags: "x"\n---\nsay "a"\nexit'),
  );
  assert.deepEqual(diagnostics, []);
  assert.ok(plan !== null);
  assert.deepEqual(run(plan), { says: ["a"], failure: null });
});

/**
 * A proof made before a transfer that brings `null` back to a use (V30 §13, §26, §29, §30): each transfer, from where it
 * may stand, by each proof (a store, and a store with a narrowing test), of a global and, where only the file's own
 * transfers reach it, a file variable. `USE` reads the place into `let n: number = …`; `PROOF` is the proof's lines; `{v}`
 * the place. Each gives a compile error in the use's file, or a plan that checks the store and stops at it.
 */
const TRANSFERS: readonly (readonly [
  label: string,
  place: "global" | "file",
  project: string,
  at: string,
])[] = [
  [
    "a file call",
    "global",
    'PROOF\ncall "b.tease"\nUSE\nexit\n#file b.tease\n{v} = null\nend',
    "main.tease",
  ],
  [
    "a goto back to a label",
    "global",
    "PROOF\nlabel top\nUSE\nc = c + 1\nif c > 1 { exit }\n{v} = null\ngoto top",
    "main.tease",
  ],
  [
    "a goto back to a label",
    "file",
    "PROOF\nlabel top\nUSE\nc = c + 1\nif c > 1 { exit }\n{v} = null\ngoto top",
    "main.tease",
  ],
  [
    "a goto from a function",
    "global",
    "function f {\n  {v} = null\n  goto later\n}\nPROOF\nf()\nlabel later\nUSE\nexit",
    "main.tease",
  ],
  [
    "a goto from a function",
    "file",
    "PROOF\nfunction f {\n  {v} = null\n  goto later\n}\nf()\nlabel later\nUSE\nexit",
    "main.tease",
  ],
  [
    "an end in a called file's function",
    "global",
    'PROOF\ncall "b.tease"\nUSE\nexit\n#file b.tease\nfunction stop {\n  {v} = null\n  end\n}\nstop()\nend',
    "main.tease",
  ],
  [
    "a goto of a file after a call",
    "global",
    'PROOF\ncall "c.tease"\ngoto "b.tease"\n#file b.tease\nUSE\nexit\n#file c.tease\n{v} = null\nend',
    "b.tease",
  ],
  [
    "a call of a glob",
    "global",
    'PROOF\ncall "rooms/*.tease"\nUSE\nexit\n#file rooms/a.tease\n{v} = null\nend\n#file rooms/b.tease\n{v} = null\nend',
    "main.tease",
  ],
  [
    "a call of a tagged pick",
    "global",
    'PROOF\ncall tagged "t"\nUSE\nexit\n#file b.tease\n---\ntags: "t"\n---\n{v} = null\nend',
    "main.tease",
  ],
  [
    "a computed call",
    "global",
    'PROOF\nlet next = script("b.tease")\ncall (next)\nUSE\nexit\n#file b.tease\n{v} = null\nend',
    "main.tease",
  ],
];
const PROOFS = {
  "a store": "{v} = 5",
  "a store and a narrowing test": "{v} = 5\nif {v} == null {\n  exit\n}",
} as const;

for (const [transfer, place, project, at] of TRANSFERS)
  for (const [proof, lines] of Object.entries(PROOFS))
    test(`${proof} of a ${place === "global" ? "global" : "file variable"} before ${transfer} that brings null is no proof after it: an error, or a check that stops it`, () => {
      const v = place === "global" ? "g" : "v";
      const declared =
        place === "global" ? "global g = null\nglobal c = 0\n" : "let v = null\nlet c = 0\n";
      const text = (
        declared + project.replace("PROOF", lines).replace("USE", 'let n: number = {v}\nsay "${n}"')
      ).replaceAll("{v}", v);
      const files = projectOf(text);
      const { plan, diagnostics } = compiled(files);
      const read =
        files.find((file) => file.path === at)!.source.lastIndexOf(`: number = ${v}`) + 11;
      const atRead = (path: string, span: { start: { offset: number }; end: { offset: number } }) =>
        path === at && span.start.offset <= read && read < span.end.offset;
      if (plan === null) {
        assert.ok(
          diagnostics.some((d) => d.severity === "error" && atRead(d.path, d.span)),
          JSON.stringify(diagnostics),
        );
        return;
      }
      assert.ok(
        typeChecks(plan).some((check) => check.file === at && check.so <= read && read < check.eo),
        "a check at the use",
      );
      const failure = firstStop(plan, { globals: { hostValue: null } }).events.find(
        (event) => event.kind === "runtimeFailure",
      );
      assert.ok(
        failure?.kind === "runtimeFailure" &&
          failure.code === "TSR058" &&
          atRead(failure.path, failure.span),
        JSON.stringify(failure),
      );
    });

test("a global may start as a script reference, as a start value of literals (ADR 0022 §6.4)", () => {
  // (its path in parentheses too, which leave the text as it is)
  for (const start of ['[script("b.tease")]', '[script((("b.tease")))]']) {
    const { plan, diagnostics } = compiled(
      projectOf(`global next = ${start}\ngoto (next[0])\n#file b.tease\nsay "b"\nexit`),
    );
    assert.deepEqual(diagnostics, [], start);
    assert.ok(plan !== null, start);
    assert.deepEqual(run(plan), { says: ["b"], failure: null }, start);
  }
});

test("a script reference is a value: kept in a list, shown, compared and gone to, as V30 §29 says", () => {
  const { plan } = compiled(
    projectOf(
      'let rooms = [script("b.tease"), script("c.tease")]\nlet next = rooms[1]\nsay "${next}"\nif next == script("c.tease") { call (next) }\ngoto (rooms[0])\n#file b.tease\nsay "b"\nexit\n#file c.tease\nsay "c"\nend',
    ),
  );
  assert.ok(plan !== null);
  assert.deepEqual(run(plan), { says: ['script("c.tease")', "c", "b"], failure: null });
});

test("a computed target that is no script reference fails as the transfer runs (TSR058)", () => {
  const { plan } = compiled(projectOf('goto (hostValue)\n#file b.tease\nsay "b"\nexit'));
  assert.ok(plan !== null);
  assert.deepEqual(run(plan, { kind: "script", path: "b.tease" }), { says: ["b"], failure: null });
  assert.deepEqual(run(plan, "b.tease"), { says: [], failure: "TSR058" });
});
