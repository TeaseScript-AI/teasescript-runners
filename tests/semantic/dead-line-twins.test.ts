import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../src/compiler.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/*
 * long-comment -- invariant: how a script and its twin are written, and what of their diagnostics has to agree
 * What the checks on the plan say of a script with code that cannot run is what they say without it (ADR 0021 rule 1.11,
 * V30 §30), also where code that runs goes wrong by itself: an error shown at code that cannot run can be the only one
 * left of such a fault. Each script opens a block with `DEAD {`, which cannot run, or `LIVE {`, which always does, in
 * each of `FORMS`; `OTHERWISE {` goes on from a dead block to the other way, which always runs. Its twin leaves the dead
 * block out, or keeps the live block's lines without their condition. Both get the errors the row gives, each as often,
 * and those of `warned`; the script's other warnings outside dead lines are its twin's. `reports` says whether the
 * script holds code that never runs (TSV065, TSV066), which the twin need not.
 */

interface Row {
  readonly name: string;
  readonly source: string;
  /** The text of `side.tease`. */
  readonly side?: string;
  readonly errors: readonly string[];
  /** Warnings both get, those that a row does not name left to the twin. */
  readonly warned?: readonly string[];
  readonly reports: boolean;
  /** Its answer behind a comparison waits for #7947, whose checks do not hear one yet. */
  readonly waits?: true;
}

const SWITCHES = "let off = false\nlet on = true\n";
const IF = { otherwise: "} else {", close: "}" } as const;
const FORMS = [
  { name: "a literal", before: "", dead: "if false {", live: "if true {", ...IF },
  { name: "a switch name", before: SWITCHES, dead: "if off {", live: "if on {", ...IF },
  {
    name: "a switch on a switch name",
    before: SWITCHES,
    dead: "switch off { case true {",
    live: "switch on { case true {",
    otherwise: "} default {",
    close: "} }",
  },
  { name: "a comparison", before: "", dead: "if 1 == 2 {", live: "if 1 == 1 {", ...IF },
  {
    name: "a comparison with a switch name",
    before: SWITCHES,
    dead: "if off == true {",
    live: "if on != false {",
    ...IF,
  },
] as const;

const KNOB = 'let k = load "k", default: false';
const NAME = 'say "${player.firstName}", instant';
const CALLED = 'say "s", instant\nend';

const ROWS: readonly Row[] = [
  // TSV052, a file that runs past its end.
  {
    name: "the only exit cannot run",
    source: 'say "a", instant\nDEAD {\nexit\n}',
    errors: [],
    warned: ["TSV052"],
    reports: true,
  },
  {
    name: "the only exit always runs",
    source: 'say "a", instant\nLIVE {\nexit\n}',
    errors: [],
    reports: false,
    waits: true,
  },
  {
    name: "only a goto that cannot run leads past the exit",
    source: 'DEAD {\ngoto tail\n}\nexit\nlabel tail\nsay "b", instant',
    errors: [],
    reports: true,
    waits: true,
  },
  {
    name: "code that runs runs past the end",
    source: `${KNOB}\nDEAD {\nsay "x", instant\n}\nif k {\nexit\n}\nsay "b", instant`,
    errors: [],
    warned: ["TSV052"],
    reports: true,
  },
  // TSV053, a script that never reaches an exit.
  {
    name: "the only exit, in a loop, cannot run",
    source: "while true {\nwait 1 s\nDEAD {\nexit\n}\n}",
    errors: [],
    warned: ["TSV053", "TSV058"],
    reports: true,
    waits: true,
  },
  {
    name: "the only exit, in a loop, always runs",
    source: "while true {\nwait 1 s\nLIVE {\nexit\n}\n}",
    errors: [],
    reports: false,
  },
  {
    name: "the exit stands behind a loop whose only break cannot run",
    source: "while true {\nwait 1 s\nDEAD {\nbreak\n}\n}\nexit",
    errors: [],
    warned: ["TSV053", "TSV058"],
    reports: true,
    waits: true,
  },
  {
    name: "two files that run only start each other",
    source: 'DEAD {\nsay "x", instant\n}\ngoto "side.tease"',
    side: 'wait 1 s\ngoto "main.tease"',
    errors: [],
    warned: ["TSV053"],
    reports: true,
  },
  {
    name: "only a goto that cannot run starts the file with the exit",
    source: 'wait 1 s\nDEAD {\ngoto "side.tease"\n}\ngoto "main.tease"',
    side: "exit",
    errors: [],
    warned: ["TSV053"],
    reports: true,
  },
  // TSV072, a call of the file it stands in.
  {
    name: "only a line that cannot run calls the function that calls its own file",
    source: 'function visit { call "main.tease" }\nDEAD {\nvisit()\n}\nexit',
    errors: ["TSV072"],
    reports: true,
  },
  // TSV054, a goto that may leave a variable without its value.
  {
    name: "the goto past the let cannot run",
    source: 'DEAD {\ngoto past\n}\nlet n = 1\nlabel past\nsay "${n}", instant\nexit',
    errors: [],
    reports: true,
    waits: true,
  },
  {
    name: "the goto past the let always runs",
    source: 'LIVE {\ngoto past\n}\nlet n = 1\nlabel past\nsay "${n}", instant\nexit',
    errors: ["TSV054"],
    reports: true,
  },
  {
    name: "the read past the let cannot run",
    source: `${KNOB}\nif k {\ngoto past\n}\nlet n = 1\nlabel past\nDEAD {\nsay "\${n}", instant\n}\nexit`,
    errors: [],
    reports: true,
    waits: true,
  },
  {
    name: "a goto that runs leads past the let",
    source: `${KNOB}\nDEAD {\nsay "x", instant\n}\nif k {\ngoto past\n}\nlet n = 1\nlabel past\nsay "\${n}", instant\nexit`,
    errors: ["TSV054"],
    reports: true,
  },
  {
    name: "a read past the let that cannot run, and one that runs",
    source: `${KNOB}\nif k {\ngoto past\n}\nlet n = 1\nlabel past\nDEAD {\nsay "\${n}", instant\n}\nsay "\${n}", instant\nexit`,
    errors: ["TSV054"],
    reports: true,
    waits: true,
  },
  // TSV058, a loop with no way out.
  {
    name: "the only break cannot run",
    source: `${KNOB}\nif k {\nwhile true {\nwait 1 s\nDEAD {\nbreak\n}\n}\n}\nexit`,
    errors: [],
    warned: ["TSV058"],
    reports: true,
    waits: true,
  },
  {
    name: "the only break always runs",
    source: "while true {\nwait 1 s\nLIVE {\nbreak\n}\n}\nexit",
    errors: [],
    reports: false,
  },
  {
    name: "a loop that runs has no way out",
    source: `${KNOB}\nDEAD {\nsay "x", instant\n}\nif k {\nwhile true {\nwait 1 s\n}\n}\nexit`,
    errors: [],
    warned: ["TSV058"],
    reports: true,
  },
  // TSV070, an end with no call to return to.
  {
    name: "the end cannot run",
    source: "DEAD {\nend\n}\nexit",
    errors: [],
    reports: true,
    waits: true,
  },
  {
    name: "the end always runs",
    source: `${KNOB}\nif k {\nexit\n}\nLIVE {\nend\n}`,
    errors: ["TSV070"],
    reports: false,
    waits: true,
  },
  {
    name: "only a goto that cannot run starts the file without a call",
    source: 'call "side.tease"\nDEAD {\ngoto "side.tease"\n}\nexit',
    side: CALLED,
    errors: [],
    reports: true,
    waits: true,
  },
  {
    name: "only a call that cannot run gives the end its return",
    source: `${KNOB}\nif k {\nexit\n}\nDEAD {\ncall "side.tease"\n}\ngoto "side.tease"`,
    side: CALLED,
    errors: ["TSV070"],
    reports: true,
  },
  {
    name: "an end that cannot run, and one in the other branch",
    source: `${KNOB}\nif k {\nexit\n}\nDEAD {\nend\nOTHERWISE {\nend\n}`,
    errors: ["TSV070"],
    reports: true,
    waits: true,
  },
  // TSV043, a speaker's property that nothing gives before its read.
  {
    name: "the only store of the property cannot run",
    source: `DEAD {\nplayer.firstName = "Sam"\n}\n${NAME}\nexit`,
    errors: ["TSV043"],
    reports: true,
    waits: true,
  },
  {
    name: "the only store of the property always runs",
    source: `LIVE {\nplayer.firstName = "Sam"\n}\n${NAME}\nexit`,
    errors: [],
    reports: false,
    waits: true,
  },
  {
    name: "the read of the property cannot run",
    source: `DEAD {\n${NAME}\n}\nexit`,
    errors: [],
    reports: true,
  },
  {
    name: "a read that runs has no property",
    source: `DEAD {\nsay "x", instant\n}\n${NAME}\nexit`,
    errors: ["TSV043"],
    reports: true,
    waits: true,
  },
  {
    name: "a read that cannot run and one that runs have no property",
    source: `DEAD {\n${NAME}\n}\n${NAME}\nexit`,
    errors: ["TSV043"],
    reports: true,
    waits: true,
  },
];

/** A row's script in one form with its 0-based lines that cannot run, and its twin. */
function written(source: string, form: (typeof FORMS)[number]) {
  const script = form.before.split("\n").slice(0, -1);
  const twin: string[] = [];
  const dead = new Set<number>();
  const open: ("DEAD" | "LIVE" | "own")[] = [];
  for (const line of source.split("\n")) {
    if (line === "DEAD {" || line === "LIVE {") {
      open.push(line === "DEAD {" ? "DEAD" : "LIVE");
      script.push(line === "DEAD {" ? form.dead : form.live);
      continue;
    }
    if (line === "OTHERWISE {") {
      open.splice(-1, 1, "LIVE");
      script.push(form.otherwise);
      continue;
    }
    const closed = line === "}" ? open.pop() : undefined;
    if (closed === "DEAD" || closed === "LIVE") {
      script.push(form.close);
      continue;
    }
    if (line.endsWith("{")) open.push("own");
    if (open.includes("DEAD")) dead.add(script.length);
    else twin.push(line);
    script.push(line);
  }
  return { script: script.join("\n"), dead, twin: twin.join("\n") };
}

/** The codes of a script's errors, and of its warnings outside the lines `dead`; whether some code never runs. */
function answers(source: string, side: string | undefined, dead: ReadonlySet<number> = new Set()) {
  const { diagnostics } = compileProject([
    { path: "main.tease", source },
    ...(side === undefined ? [] : [{ path: "side.tease", source: side }]),
  ]);
  const never = ({ code }: { readonly code: string }) => code === "TSV065" || code === "TSV066";
  const told = diagnostics.filter((diagnostic) => !never(diagnostic));
  const codes = (list: typeof told) => list.map(({ code }) => code).sort();
  return {
    errors: codes(told.filter(({ severity }) => severity === "error")),
    warnings: codes(
      told.filter(
        ({ severity, path, span }) =>
          severity === "warning" && !(path === "main.tease" && dead.has(span.start.line)),
      ),
    ),
    reports: diagnostics.some(never),
  };
}

/** The rows whose script or twin gets another answer, in the forms that `chosen` takes. */
function wrong(chosen: (row: Row, form: string) => boolean): string[] {
  return ROWS.flatMap((row) => {
    const forms = FORMS.filter(({ name }) => chosen(row, name));
    if (forms.length === 0) return [];
    const other = answers(written(row.source, FORMS[0]).twin, row.side);
    return forms.flatMap((form) => {
      const { script, dead } = written(row.source, form);
      const got = answers(script, row.side, dead);
      const right =
        [got, other].every(
          ({ errors, warnings }) =>
            errors.join() === row.errors.join() &&
            (row.warned ?? []).every((code) => warnings.includes(code)),
        ) &&
        got.warnings.join() === other.warnings.join() &&
        got.reports === row.reports;
      return right ? [] : [`${row.name}, by ${form.name}: ${JSON.stringify({ got, twin: other })}`];
    });
  });
}

const waits = (row: Row, form: string) => row.waits === true && form.includes("comparison");

test("the checks on the plan say of a script with code that cannot run what they say without it", () => {
  assert.deepEqual(
    wrong((row, form) => !waits(row, form)),
    [],
  );
});

test("they say so too where a comparison decides that the code cannot run", () => {
  assert.deepEqual(wrong(waits), []);
});
