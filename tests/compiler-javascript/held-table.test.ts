import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../src/compiler.js";
import {
  generateJavaScript,
  type GenerationOptions,
} from "../../src/compiler/javascript/generate.js";
import { PlaceRegistry, ProgramTable } from "../../src/compiler/javascript/places.js";
import type { GeneratedTable } from "../../src/plan/generated-table.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A generation whose table's writer made a mistake stops and names a wrong row: the reader's where the reader refuses the
// table, else the first one that a play would find wrong (#9441).

type Mutable<T> = { -readonly [K in keyof T]: Mutable<T[K]> };
type Table = Mutable<GeneratedTable>;
type Region = Pick<Table["facts"]["files"][number], "sites" | "slots">;

const MAIN = `function greet(title: string, name: string): string {
  return title + " " + name
}
function drawn(n: integer = randomInteger(1..=3)): integer {
  return n
}
function later {
  let first = 1
  let second = 2
  let ticking = timer async 1 s {
    say "\${first} \${second}", instant
  }
  ticking.remaining = 0 ms
  for each in [1, 2] {
    say "\${each}", 2 s
  }
}
label top
let music = playAudio async "music.mp3" {
  at 1 s {
    say "one", instant
  }
  at 2 s {
    say "two", instant
  }
}
say greet(name: "Lee", title: "Dr"), 2 s
let settings = load("settings", default: { volume: 1 })
later()
let photo: string? = null
photo = "\${takePhoto()} \${randomInteger(1..=9)}"
let left = [1]
while left[0] > 0 {
  left[0] = drawn()
}
if left[0] > 9 {
  say (
    "many"
  ), instant
}
call "side.tease"
exit`;
const { plan, diagnostics } = compileProject([
  { path: "main.tease", source: MAIN },
  { path: "side.tease", source: 'global score = 1\nsay "side ${score}", 2 s\nend' },
]);
assert.deepEqual(diagnostics, []);

function swap<Row>(rows: Row[], at: number): void {
  rows.splice(at, 2, rows[at + 1]!, rows[at]!);
}
const main = ({ facts }: Table) => facts.files[0]!;
const greet = (table: Table) => main(table).functions[0]!;
const later = (table: Table) => main(table).functions[2]!;
/** The first row of `kind` in `rows`. */
function first<Row extends { readonly kind: string }, Kind extends Row["kind"]>(
  rows: Row[],
  kind: Kind,
): Extract<Row, { kind: Kind }> {
  const found = rows.find((row): row is Extract<Row, { kind: Kind }> => row.kind === kind);
  assert.ok(found !== undefined, kind);
  return found;
}
const site = <Kind extends Region["sites"][number]["kind"]>({ sites }: Region, kind: Kind) =>
  first(sites, kind);

/** Each mistake, and what the generation names. */
type Mistakes = Readonly<Record<string, readonly [(table: Table) => void, RegExp]>>;
const EACH_FORM: Mistakes = {
  "a function's parameter slots": [
    (table) => swap(greet(table).slots, 0),
    /facts\.functions\[0\]/u,
  ],
  "a file left out of every list": [
    ({ facts, places, spanLines }) => {
      facts.files.pop();
      places.splice(2, 1);
      spanLines.pop();
    },
    /wrong table.*files\[0\]\.sites\[\d+\]\.declaredIn/u,
  ],
};
const MISTAKES: Mistakes = {
  ...EACH_FORM,
  "a file's name": [({ facts }) => (facts.files[1]!.path = "other.tease"), /facts\.files\[1\]/u],
  "the version": [
    ({ facts }) => (facts.release = { version: "2.0.0", updatedBySave: false }),
    /facts\.release/u,
  ],
  "two places": [({ places }) => swap(places, 3), /facts\.places\[3\]/u],
  "a variable's name": [
    ({ facts }) => (facts.variables.at(-1)!.name = "other"),
    /facts\.\w+\[\d+\]/u,
  ],
  "a place left out": [({ places }) => places.pop(), /wrong table/u],
  // (it is all that stands on that line, and it ends on another: only the column it starts at changes)
  "the line a statement starts on": [
    ({ spanLines }) => {
      const line = MAIN.split("\n").indexOf("  say (");
      spanLines[0]![line - 1]! += 1;
      spanLines[0]![line]! -= 1;
    },
    /facts\.\w+\[\d+\]\.span/u,
  ],
  "a value that need not be stored": [
    ({ facts }) => {
      const { type } = facts.storageTypes[0]!;
      assert.ok(type.kind === "object");
      type.properties[0]!.presence = "maybeAbsent";
    },
    /facts\.storageTypes\[0\]/u,
  ],
  "a declaration of another file": [
    (table) => (site(main(table), "declareGlobal").declaredIn = 0),
    /wrong table/u,
  ],
  "the source of an instruction": [
    (table) => (site(main(table), "loopStart").span[1] += 1),
    /facts\.sites\[\d+\]/u,
  ],
  "a boundary left out": [({ facts }) => facts.boundaries.shift(), /facts\.rows\.places/u],
  "where a while loop ends": [
    (table) => (first(main(table).sites, "loopStart").target -= 1),
    /facts\.sites\[\d+\]/u,
  ],
  "the file a call names": [
    (table) => (site(main(table), "transfer").destination = { kind: "file", file: 0 }),
    /facts\.sites\[\d+\]/u,
  ],
  "a label left out": [(table) => main(table).labels.pop(), /facts\.rows\.places/u],
  "a result held back": [({ facts }) => (facts.untaken = []), /facts\.rows\.untaken/u],
  "a boundary too many": [
    ({ facts }) => {
      const regions = facts.files.flatMap((file) => [file, ...file.functions]);
      facts.boundaries.push(regions.flatMap(({ sites }) => sites).length - 1);
    },
    /facts\.rows\.places/u,
  ],
  "a call of a file": [
    (table) => (site(main(table), "transfer").mode = "goto"),
    /facts\.sites\[\d+\]\.mode/u,
  ],
  "a play's handle": [
    (table) => (site(main(table), "playMedia").handle = null),
    /facts\.sites\[\d+\]\.handle/u,
  ],
  "two cues of a play": [
    (table) => swap(site(main(table), "playMedia").cues, 0),
    /facts\.sites\[\d+\]/u,
  ],
  "a cue made the finish of its play": [
    (table) => {
      const play = site(main(table), "playMedia");
      play.finish = play.cues.pop()!.block;
    },
    /facts\.sites\[\d+\]/u,
  ],
  "the order of a call's arguments": [
    (table) => site(main(table), "callFunction").arguments.reverse(),
    /facts\.sites\[\d+\]/u,
  ],
  "a call's arguments": [
    (table) => site(main(table), "callFunction").arguments.pop(),
    /facts\.sites\[\d+\]\.arguments/u,
  ],
  "the variables a block shares": [
    (table) => site(later(table), "startTimer").captures.reverse(),
    /facts\.functions\[\d+\]\.captured/u,
  ],
  "a loop's end": [
    (table) => (site(later(table), "loopStart").target -= 1),
    /facts\.functions\[2\]\.slots\.sources/u,
  ],
  "what a slot holds": [
    (table) => {
      const slot = main(table).slots.find(
        (row) => row.kind === "temporary" && row.holds.kind === "preparedReference",
      );
      assert.ok(slot?.kind === "temporary");
      slot.holds = { kind: "value" };
    },
    /facts\.files\[0\]\.slots/u,
  ],
  "a block's level": [
    (table) => (main(table).functions[3]!.higherLevel = true),
    /facts\.functions\[3\]\.higherLevel/u,
  ],
  "a draw left out": [({ facts }) => facts.draws.pop(), /facts\.draws/u],
};
/** Those of the debug form's own rows. */
const DEBUG_MISTAKES: Mistakes = {
  "no Debug rows": [(table) => delete table.debug, /its debug /u],
  "the instructions of two marks": [
    ({ debug }) => {
      const [one, other] = debug!.marks.filter((row) => row.kind === "statement");
      [one!.instruction, other!.instruction] = [other!.instruction, one!.instruction];
    },
    /debug\.marks\[0\]/u,
  ],
  "Debug's last mark left out": [({ debug }) => debug!.marks.pop(), /debug\.marks\[\d+\]/u],
  "the source of a mark": [({ debug }) => (debug!.marks[0]!.span[1] -= 1), /debug\.marks\[0\]/u],
  "the mark of a while's test": [
    ({ debug }) => {
      const mark = debug!.marks.find((row) => row.kind === "test" && row.inside);
      assert.ok(mark?.kind === "test");
      mark.inside = false;
    },
    /debug\.marks\[\d+\]/u,
  ],
  "a test's mark as a statement's": [
    ({ debug }) => {
      const at = debug!.marks.findIndex((row) => row.kind === "test" && !row.inside);
      const { instruction, span, unit } = first(debug!.marks.slice(at), "test");
      debug!.marks[at] = { kind: "statement", instruction, span, unit };
    },
    /debug\.marks\[\d+\]/u,
  ],
  "Debug's unit rows": [({ debug }) => debug!.units.reverse(), /debug\.units\[0\]/u],
  "Debug's last unit row left out": [({ debug }) => debug!.units.pop(), /debug\.units\[\d+\]/u],
  "Debug's events": [({ debug }) => debug!.events.reverse(), /debug\.events\[\d+\]/u],
  "the hold at a boundary": [
    ({ debug }) => (debug!.events.find(({ role }) => role === "boundary")!.resume += 2),
    /debug\.events\[\d+\]/u,
  ],
  "the hold at an await": [
    ({ debug }) => (debug!.events.find(({ role }) => role === "await")!.resume += 2),
    /debug\.events\[\d+\]/u,
  ],
  "a hold only the driver takes": [
    ({ debug }) =>
      (debug!.events.find(({ role }) => role === "await")!.trigger = "transferCleanup"),
    /debug\.events\[\d+\]/u,
  ],
};
const FORMS: Readonly<Record<string, readonly [GenerationOptions, Mistakes]>> = {
  release: [{}, MISTAKES],
  debug: [{ form: "debug" }, { ...EACH_FORM, ...DEBUG_MISTAKES }],
  counted: [{ form: "counted" }, EACH_FORM],
};

for (const [form, [options, mistakes]] of Object.entries(FORMS))
  test(`the ${form} form gives out no table that says something else than the plan and the numbers given`, (t) => {
    let mistake: (table: Table) => void = () => {};
    const { table: write } = ProgramTable.prototype;
    t.mock.method(
      ProgramTable.prototype,
      "table",
      function (this: ProgramTable, ...given: Parameters<typeof write>): GeneratedTable {
        const written: Table = JSON.parse(JSON.stringify(write.apply(this, given)));
        mistake(written);
        return written;
      },
    );
    assert.equal(generateJavaScript(plan!, options).table.facts.files.length, 2);
    for (const [name, [plant, row]] of Object.entries(mistakes)) {
      // (the debug form's writer takes over the facts of the release table written first)
      let planted = false;
      mistake = (table) => {
        if (planted || (name in DEBUG_MISTAKES && table.debug === undefined)) return;
        planted = true;
        plant(table);
      };
      assert.throws(() => generateJavaScript(plan!, options), row, name);
    }
  });

test("a place that the table's writer changes is not the one its number was given for", (t) => {
  const source = "let xs = [1]\nsay (\n  xs[5]\n), instant\nexit";
  const compiled = compileProject([{ path: "main.tease", source }]).plan!;
  const operand = source.indexOf("xs[5]");
  const { list } = PlaceRegistry.prototype;
  t.mock.method(PlaceRegistry.prototype, "list", function (this: PlaceRegistry) {
    const places = list.call(this);
    for (const [at, { instruction, span }] of places.entries())
      if (span.so >= operand && span.so < source.indexOf("\n", operand))
        places[at] = { instruction, span: { ...span, sc: span.sc - 1, ec: span.ec - 1 } };
    return places;
  });
  assert.throws(() => generateJavaScript(compiled), /facts\.places\[\d+\]/u);
});

test("a fixed value's place in the table is the one its code names", (t) => {
  const source = "enum E { a { n: [1, 2][0] } }\nsay E.a.n, instant\nexit";
  const compiled = compileProject([{ path: "main.tease", source }]).plan!;
  const { table: write } = ProgramTable.prototype;
  t.mock.method(
    ProgramTable.prototype,
    "table",
    function (this: ProgramTable, ...given: Parameters<typeof write>): GeneratedTable {
      const table = write.apply(this, given);
      return { ...table, fixed: table.fixed.toReversed() };
    },
  );
  assert.throws(() => generateJavaScript(compiled), /at its fixed\[0\]/u);
});

test("the check and Debug's numbers ask the registry that gave them, not one the table's writer puts in its place", (t) => {
  const { table: write } = ProgramTable.prototype;
  let replaced = false;
  t.mock.method(
    ProgramTable.prototype,
    "table",
    function (this: ProgramTable, ...given: Parameters<typeof write>): GeneratedTable {
      if (!replaced) {
        const [places, others] = [new PlaceRegistry(), this.places.list()];
        swap(others, 3);
        for (const { instruction, span } of others) places.place(instruction, span);
        Object.assign(this, { places });
      }
      replaced = true;
      return write.apply(this, given);
    },
  );
  for (const options of [{}, { form: "debug" }] as const) {
    replaced = false;
    // (one of the two is the place of the played file's name)
    assert.throws(() => generateJavaScript(plan!, options), /facts\.sites\[\d+\]\.file/u);
  }
});
