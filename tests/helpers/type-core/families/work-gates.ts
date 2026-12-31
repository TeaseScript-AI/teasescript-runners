import type { SourceFile } from "../../type-core-analysis.js";
import { type WorkFamily, rows, lines, fields, file, main } from "./builders.js";

function w2(k: number, amount: string): string {
  return lines(
    rows(k, (i) => `global stat${i} = 0`),
    rows(k, (i) => `function raise${i}(amount) { stat${i} += amount }`),
    "function addStat(name: string, amount) {",
    rows(k, (i) => `if name == "stat${i}" { raise${i}(amount) }`),
    "}",
    rows(k, (i) => `function scene${i} {\nsay "Scene ${i}"\naddStat("stat${i}", ${amount})\n}`),
    rows(k, (i) => `scene${i}()`),
    rows(k, (i) => `repeat stat${i} { say "tick" }`),
    "exit",
  );
}

function w12(k: number, variant: "ladder" | "chain" | "diamonds"): string {
  if (variant === "ladder")
    return lines(
      "let level = 1",
      "function change0 { level = 1.5 }",
      rows(k - 1, (i) => `function change${i + 1} { change${i}() }`),
      rows(k, (i) => `if flagHost { change${i}() }`),
      "let shown: integer = level",
      "exit",
    );
  if (variant === "chain")
    return lines(
      "let level = 1",
      "function wrap0 { level = 2 }",
      rows(k - 1, (i) => `function wrap${i + 1} { wrap${i}() }`),
      `wrap${k - 1}()`,
      rows(k, (i) => `let shown${i}: integer = level`),
      "exit",
    );
  return lines(
    "let level = 1",
    rows(
      k,
      (i) =>
        `if flagHost { level = ${i} } else { level = ${i + 1} }\nlet shown${i}: integer = level`,
    ),
    "exit",
  );
}

/** A registration at the far end of an adversely ordered chain of k calls and transfers (H6). */
function w14(k: number, variant: "calls" | "goto" | "mixed" | "functions"): readonly SourceFile[] {
  if (variant === "functions")
    return main(
      lines(
        "let n = 1",
        rows(k, (i) =>
          i > 0
            ? `function step${k - 1 - i} { step${k - i}() }`
            : `function step${k - 1} { showPermanentButton "x" { n = 1.5 } }`,
        ),
        "step0()",
        "wait 1 s",
        "let shown: integer = n",
        "exit",
      ),
    );
  const hop = (i: number): string => {
    const next = `"f${i + 1}.tease"`;
    const kind = variant !== "mixed" ? variant : (["calls", "goto", "function"] as const)[i % 3];
    if (kind === "calls") return `call ${next}\nend`;
    if (kind === "goto") return `goto ${next}`;
    return `function hop${i} { call ${next} }\nhop${i}()\nend`;
  };
  return [
    file(
      "main.tease",
      lines("global n = 1", 'call "f0.tease"', "wait 1 s", "let shown: integer = n", "exit"),
    ),
    ...Array.from({ length: k }, (_, j) => k - 1 - j).map((i) =>
      file(`f${i}.tease`, i < k - 1 ? hop(i) : 'showPermanentButton "x" { n = 1.5 }\nend'),
    ),
  ];
}

function w18(k: number, variant: "wrapped" | "quiet" | "number" | "valid"): string {
  if (variant === "wrapped" || variant === "quiet") {
    const parts = [
      `let original = {${fields(k, () => "1", "v")}}`,
      rows(k, (i) => `let frozen${i} = original`),
      `let archive = [${Array.from({ length: k }, (_, i) => (variant === "wrapped" ? `{data: frozen${i}}` : `frozen${i}`)).join(", ")}]`,
      ...(variant === "wrapped" ? [rows(k, (i) => `original.v${i} = 1.5`)] : []),
    ];
    const path = variant === "wrapped" ? "archive.first.data" : "archive.first";
    return lines(
      ...parts,
      rows(k, (i) => `let checked${i}: integer = ${path}.v${i}`),
      "exit",
    );
  }
  return lines(
    `let seed = {${fields(k, (i) => (variant === "number" ? `${i}.0` : `${i}`))}}`,
    rows(k, (i) => `let copy${i} = seed`),
    `let packed = [${Array.from({ length: k }, (_, i) => `{payload: copy${i}}`).join(", ")}]`,
    ...(variant === "valid" ? [rows(k, (i) => `seed.f${i} = ${i}.5`)] : []),
    rows(k, (i) => `let out${i}: integer = packed.first.payload.f${i}`),
    "exit",
  );
}

function w19(k: number, variant: "sources" | "record"): string {
  if (variant === "sources")
    return lines(
      `let seed = {${fields(k, (i) => `${i}`)}}`,
      "if seed != null {",
      rows(k, (i) => `let snap${i} = seed`),
      `let packed = [${Array.from({ length: k }, (_, i) => `{node: snap${i}}`).join(", ")}]`,
      rows(k, (i) => `seed.f${i} = ${i}.5`),
      rows(k, (i) => `let need${i}: integer = packed.last.node.f${i}`),
      "}",
      "exit",
    );
  return lines(
    `let source = {${fields(k, () => "1")}}`,
    "if source.f0 is integer {",
    rows(k, (i) => `let snapshot${i} = source`),
    `let archive = [${Array.from({ length: k }, (_, i) => `{payload: snapshot${i}}`).join(", ")}]`,
    rows(k, (i) => `let checked${i}: integer = archive.first.payload.f${i}`),
    "}",
    "exit",
  );
}

function w21(k: number, variant: "fields" | "roots" | "same"): string {
  const parts =
    variant === "roots"
      ? [rows(k, (i) => `let value${i} = 1`)]
      : [`let box = {${fields(k, () => "1")}}`];
  const tested = (i: number): string =>
    variant === "roots" ? `value${i}` : variant === "same" ? "box.f0" : `box.f${i}`;
  return lines(
    ...parts,
    rows(k, (i) => `if ${tested(i)} is integer and ${tested(i)} > 0 { say "ok" }`),
    "exit",
  );
}

function w23(k: number, variant: "calls" | "changed" | "hoisted"): string {
  return lines(
    `global seed = {${fields(k, () => "1")}}`,
    "function snapshot { return seed }",
    ...(variant === "hoisted"
      ? [
          "let result = snapshot()",
          `let archive = [${Array.from({ length: k }, () => "result").join(", ")}]`,
        ]
      : [`let archive = [${Array.from({ length: k }, () => "snapshot()").join(", ")}]`]),
    ...(variant === "changed" ? [rows(k, (i) => `seed.f${i} = 1.5`)] : []),
    rows(k, (i) => `let value${i}: integer = archive.first.f${i}`),
    "exit",
  );
}

const W24_VARIANTS = [
  "siblings",
  "exit",
  "changed",
  "result",
  "result-object",
  "same-child",
  "varied",
  "wrapper-varied",
  "wrapper-same",
  "outside",
  "alias-group",
  "alias-chain",
] as const;

/** Guard scope is not identity: k guarded copies of one record read at k fields. */
function w24(k: number, variant: (typeof W24_VARIANTS)[number]): string {
  const record = fields(k, () => "1");
  const reads = (value: string): string => rows(k, (i) => `let n${i}: integer = ${value}.f${i}`);
  switch (variant) {
    case "siblings":
    case "changed":
      return lines(
        `let seed = {${record}}`,
        "let picked = seed",
        rows(k, (i) => `if seed.f${i} is integer { picked = seed }`),
        ...(variant === "changed" ? [rows(k, (i) => `seed.f${i} = 1.5`)] : []),
        reads("picked"),
        "exit",
      );
    case "exit":
      return lines(
        `let seed = {${record}}`,
        rows(k, (i) => `if seed.f${i} is not integer { exit }\nlet s${i} = seed`),
        `let archive = [{layer: [${Array.from({ length: k }, (_, i) => `s${i}`).join(", ")}]}]`,
        reads("archive.first.layer.first"),
        "exit",
      );
    case "result":
    case "result-object":
      return lines(
        `function chooseValue${variant === "result-object" ? ": object" : ""} {`,
        `let row = {${record}}`,
        rows(k, (i) => `if row.f${i} is integer { return row }`),
        "return row",
        "}",
        "let archive = [{layer: [chooseValue(), chooseValue()]}]",
        reads("archive.first.layer.first"),
        "exit",
      );
    case "same-child":
      return lines(
        `let seed = {${record}}`,
        "let saved = seed",
        rows(k, () => "if seed.f0 is integer { saved = seed }"),
        "let archive = [saved]",
        reads("archive.first"),
        "exit",
      );
    case "varied":
      return lines(
        `let seed = {${record}}`,
        rows(k, (i) => `let copy${i} = seed\nif seed.f${i} is integer { copy${i} = seed }`),
        `let archive = [${Array.from({ length: k }, (_, i) => `copy${i}`).join(", ")}]`,
        reads("archive.first"),
        "exit",
      );
    case "wrapper-varied":
    case "wrapper-same":
      return lines(
        `let seed = {${record}}`,
        "let picked = {layer: [seed]}",
        rows(
          k,
          (i) =>
            `if seed.f${variant === "wrapper-varied" ? i : 0} is integer { picked = {layer: [seed]} }`,
        ),
        reads("picked.layer.first"),
        "exit",
      );
    case "outside":
      return lines(
        `let seed = {${record}}`,
        'if seed.f0 is integer { say "ok" }',
        "let bundle = {wrap: [seed]}",
        rows(k, () => "if flagHost { bundle = {wrap: [seed]} }"),
        reads("bundle.wrap.first"),
        "exit",
      );
    case "alias-group":
      return lines(
        `let seed = {n0: 1, ${record}}`,
        rows(
          k,
          (i) => `let a${i} = seed\nlet b${i} = a${i}\nif a${i}.n0 is integer { b${i} = a${i} }`,
        ),
        `let bundle = [${Array.from({ length: k }, (_, i) => `b${i}`).join(", ")}]`,
        reads("bundle.first"),
        "exit",
      );
    case "alias-chain":
      return lines(
        "let seed = {n0: 1, n1: 1}",
        "let a0 = seed",
        "if a0.n0 is not integer { exit }",
        rows(k - 1, (i) => `let a${i + 1} = a${i}\nif a${i + 1}.n0 is not integer { exit }`),
        `let out: integer = a${k - 1}.n1`,
        "exit",
      );
  }
}

function w25(k: number, variant: "stores" | "nested" | "changed" | "aliases"): string {
  const head = [`global seed = {${fields(k, () => "1")}}`, "function snapshot { return seed }"];
  let body: string[];
  let value = "archive";
  if (variant === "stores" || variant === "changed")
    body = [
      "let archive = snapshot()",
      rows(k, () => "if flagHost { archive = snapshot() }"),
      ...(variant === "changed" ? [rows(k, (i) => `seed.f${i} = 1.5`)] : []),
    ];
  else if (variant === "nested") {
    body = [
      "let archive = {layer: [snapshot()]}",
      rows(k, () => "if flagHost { archive = {layer: [snapshot()]} }"),
    ];
    value = "archive.layer.first";
  } else
    body = [
      "let archive = snapshot()",
      rows(k, (i) => `let s${i} = snapshot()\nif flagHost { archive = s${i} }`),
    ];
  return lines(
    ...head,
    ...body,
    rows(k, (i) => `let n${i}: integer = ${value}.f${i}`),
    "exit",
  );
}

function w26(k: number, variant: "repeated" | "scope" | "hoisted"): string {
  if (variant === "hoisted")
    return lines(
      `global seed = {${fields(k, () => "1")}}`,
      "function snapshot { return seed }",
      "let saved = snapshot()",
      "let shared = snapshot()",
      rows(k, () => "if flagHost { saved = shared }"),
      rows(k, (i) => `let n${i}: integer = saved.f${i}`),
      "exit",
    );
  return lines(
    "let seed = {a: 1}",
    "let picked = seed",
    ...(variant === "scope"
      ? ["if seed.a is integer {", rows(k, () => "picked = seed"), "}"]
      : [rows(k, () => "if flagHost { picked = seed }")]),
    "let n: integer = picked.a",
    "exit",
  );
}

/** A `goto` chain of k files each of which is also called, a registration behind it or none. */
function w35(k: number, registration: boolean): readonly SourceFile[] {
  const tail = registration ? 'showPermanentButton "x" { n = 1.5 }\nend' : "n = 2\nend";
  return [
    file(
      "main.tease",
      lines(
        "global n = 1",
        rows(k, (i) => `call "f${i}.tease"`),
        "wait 1 s",
        "let shown: integer = n",
        "exit",
      ),
    ),
    ...Array.from({ length: k }, (_, j) => k - 1 - j).map((i) =>
      file(`f${i}.tease`, i < k - 1 ? `goto "f${i + 1}.tease"` : tail),
    ),
  ];
}

/** k guarded projected aliases of one source stored into one place, read at k siblings. */
function w36(k: number, variant: "inside" | "varied" | "wrapper" | "extra-alias"): string {
  const wrapped = variant === "wrapper" || variant === "extra-alias";
  const stores = rows(k, (i) => {
    const tested = variant === "varied" ? `p${i}` : "flag";
    const body =
      variant === "extra-alias"
        ? `let a${i} = root.wrap\nlet b${i} = a${i}\npicked = {one: [{two: b${i}}]}`
        : variant === "wrapper"
          ? `let a${i} = root.wrap\npicked = {one: [{two: a${i}}]}`
          : `let a${i} = root.wrap\npicked = a${i}`;
    return `if root.wrap.${tested} is integer { ${body} }`;
  });
  const path = wrapped ? "picked.one.first.two" : "picked";
  return lines(
    `let root = {wrap: {flag: 2.0, ${fields(k, () => "2.0", "p")}}}`,
    wrapped ? "let picked = {one: [{two: root.wrap}]}" : "let picked = root.wrap",
    stores,
    rows(k, (i) => `let got${i}: number = ${path}.p${i}`),
    "exit",
  );
}

function w37(k: number, hoisted: boolean): string {
  return lines(
    "let seed = {n0: 3, n1: 3}",
    "let selected = seed",
    rows(k, () => "if seed.n0 is integer { selected = seed }"),
    ...(hoisted
      ? [
          "let w = {shell: [{payload: selected}]}",
          `let bag = [${Array.from({ length: k }, () => "w").join(", ")}]`,
        ]
      : [
          rows(k, (i) => `let w${i} = {shell: [{payload: selected}]}`),
          `let bag = [${Array.from({ length: k }, (_, i) => `w${i}`).join(", ")}]`,
        ]),
    "repeat bag.first.shell.first.payload.n1 {}",
    "exit",
  );
}

function w38(k: number): string {
  return lines(
    `let seed = {${fields(k + 1, () => "3", "n")}}`,
    "let merged = seed",
    rows(
      k,
      (i) =>
        `let a${i} = seed\nif a${i}.n0 is not integer { exit }\nlet b${i} = a${i}\nif b${i}.n0 is not integer { exit }\nlet c${i} = b${i}\nif flagHost { merged = c${i} }`,
    ),
    rows(k, (j) => `repeat merged.n${j + 1} {}`),
    "exit",
  );
}

/** f_i optionally calls g_i then goes to f_(i+1), the last f ends; g_i calls g_(i+1) then ends, the last exits. */
function w39(k: number, registration: boolean): readonly SourceFile[] {
  const last = `${registration ? 'showPermanentButton "change" { n = 1.5 }\n' : ""}end`;
  return [
    file(
      "main.tease",
      lines(
        "global n = 1",
        'call "f0.tease"',
        ...(registration ? ["wait 1 s"] : []),
        "let checked: integer = n",
        "exit",
      ),
    ),
    ...Array.from({ length: k }, (_, j) => k - 1 - j).map((i) =>
      file(
        `f${i}.tease`,
        `if flagHost { call "g${i}.tease" }\n${i < k - 1 ? `goto "f${i + 1}.tease"` : last}`,
      ),
    ),
    ...Array.from({ length: k }, (_, j) => k - 1 - j).map((i) =>
      file(`g${i}.tease`, i < k - 1 ? `call "g${i + 1}.tease"\nend` : "exit"),
    ),
  ];
}

/** k callables or named files each testing a different field of one record and copying it into one place. */
function w40(k: number, files: boolean): readonly SourceFile[] {
  const record = fields(k, () => '"x"');
  const asks = rows(k, (i) => `say picked.f${i} + 1`);
  if (!files)
    return main(
      lines(
        `let root = {wrap: {${record}}}`,
        "let picked = root.wrap",
        rows(
          k,
          (i) =>
            `function contribute${i} { if root.wrap.f${i} is integer { picked = root.wrap } }\ncontribute${i}()`,
        ),
        asks,
        "exit",
      ),
    );
  return [
    file(
      "main.tease",
      lines(
        `global root = {wrap: {${record}}}`,
        "global picked = root.wrap",
        rows(k, (i) => `call "part${i}.tease"`),
        asks,
        "exit",
      ),
    ),
    ...Array.from({ length: k }, (_, i) =>
      file(`part${i}.tease`, `if root.wrap.f${i} is integer { picked = root.wrap }\nend`),
    ),
  ];
}

function w40l(k: number, variant: "logical" | "operands"): string {
  if (variant === "logical")
    return lines(
      `let root = {${fields(k, () => '"bad"')}}`,
      "let chosen = root",
      rows(k, (i) => `function pick${i} { chosen = root }\npick${i}()`),
      rows(
        k,
        (i) =>
          `say root.f${i} is integer and flagHost\nif chosen.f${i} is integer { repeat chosen.f${i} {} }`,
      ),
      "exit",
    );
  return lines(
    `let root = {wrap: {${fields(k, () => '"x"')}}}`,
    "let picked = root.wrap",
    rows(
      k,
      (i) =>
        `function take${i} {\nlet checked${i} = root.wrap.f${i} is integer and root.wrap.f${i} == 1\npicked = root.wrap\n}\ntake${i}()`,
    ),
    rows(k, (i) => `say picked.f${i} + "tail"`),
    "exit",
  );
}

/** k named files each calling the first of a chain of k global functions. */
function w41(k: number, terminal: "return" | "exit" | "end"): readonly SourceFile[] {
  return [
    file(
      "main.tease",
      lines(
        rows(k, (i) => `global function hop${i} { ${i + 1 < k ? `hop${i + 1}()` : terminal} }`),
        rows(k, (i) => `call "leaf${i}.tease"`),
        "exit",
      ),
    ),
    ...Array.from({ length: k }, (_, i) => file(`leaf${i}.tease`, "hop0()\nend")),
  ];
}

/**
 * One root with k sibling fields, each stored, projected into its own variable and read through it (#1026): a record's
 * fields, a dict's values under computed keys, or fields stored and read two steps below the projection.
 */
function w44(k: number, variant: "fields" | "dict" | "deep"): string {
  const below = variant === "deep" ? ".g.v" : ".v";
  const field = (i: number): string => (variant === "dict" ? `[key${i}]` : `.f${i}`);
  return lines(
    variant === "dict"
      ? `let root = dict{${fields(k, () => "{v: 1}")}}`
      : `let root = {${fields(k, () => (variant === "deep" ? "{g: {v: 1}}" : "{v: 1}"))}}`,
    ...(variant === "dict" ? [rows(k, (i) => `let key${i} = "f${i}"`)] : []),
    rows(k, (i) => `root${field(i)}${below} = 2`),
    rows(k, (i) => `let p${i} = root${field(i)}\nrepeat p${i}${below} {}`),
    "exit",
  );
}

/**
 * k destinations that each copy one source and then store another, both with k stored fields, each read at its own
 * field (#1026): the same two roots under a flag or unconditionally, k small first sources beside one
 * wide second, or one wide first beside k small seconds.
 */
function w45(k: number, variant: "flag" | "plain" | "firsts" | "seconds"): string {
  const wide = (name: string): string =>
    lines(
      `let ${name} = {${fields(k, () => "1")}}`,
      rows(k, (i) => `${name}.f${i} = 2`),
    );
  const small = (name: string, i: number): string =>
    lines(`let ${name}${i} = {f${i}: 1}`, `${name}${i}.f${i} = 2`);
  const first = (i: number): string => (variant === "firsts" ? `a${i}` : "a");
  const second = (i: number): string => (variant === "seconds" ? `b${i}` : "b");
  return lines(
    'let flag = askBoolean "pick"',
    variant === "firsts" ? rows(k, (i) => small("a", i)) : wide("a"),
    variant === "seconds" ? rows(k, (i) => small("b", i)) : wide("b"),
    rows(
      k,
      (i) =>
        `let d${i} = ${first(i)}\n${variant === "plain" ? `d${i} = ${second(i)}` : `if flag { d${i} = ${second(i)} }`}\nrepeat d${i}.f${i} {}`,
    ),
    "exit",
  );
}

export const WORK_FAMILIES: readonly WorkFamily[] = [
  {
    name: "W1",
    measures: "k chapters calling a shared function that updates k scores",
    program: (k) =>
      main(
        lines(
          rows(k, (i) => `global score${i} = 0`),
          "function advanceDay {",
          rows(k, (i) => `score${i} += 1`),
          "}",
          rows(k, (i) => `function chapter${i} {\nsay "Chapter ${i}"\nadvanceDay()\n}`),
          rows(k, (i) => `chapter${i}()`),
          rows(k, (i) => `let shown${i}: integer = score${i}`),
          "exit",
        ),
      ),
  },
  {
    name: "W2-integer",
    measures: "X6: the dispatcher, one global site list",
    program: (k) => main(w2(k, "1")),
  },
  {
    name: "W2-fractional",
    measures: "X6: the dispatcher, one global site list",
    program: (k) => main(w2(k, "1.5")),
  },
  {
    name: "W3",
    measures: "F6: k inventories cleared and refilled",
    program: (k) =>
      main(
        lines(
          rows(k, (i) => `let inventory${i} = ["map"]`),
          'let pick = askChoice ["keep", "reset"]',
          rows(
            k,
            (i) =>
              `if pick == "reset" {\ninventory${i}.clear()\nrepeat 2 { inventory${i}.add("key") }\n}`,
          ),
          rows(k, (i) => `let item${i}: string = inventory${i}.first`),
          "exit",
        ),
      ),
  },
  {
    name: "W4",
    measures: "F12: a list of records with k counters, k presets and a reset loop",
    program: (k) =>
      main(
        lines(
          `let seed = {${fields(k, () => "0", "c")}}`,
          "let party = [seed, seed]",
          rows(k, (i) => `let preset${i} = seed\npreset${i}.c${i} = 1`),
          rows(k, (i) => `if flagHost { party[0] = preset${i} }`),
          "for member in party {",
          rows(k, (i) => `member.c${i} = 0`),
          "}",
          rows(k, (i) => `let shown${i}: integer = party[0].c${i}`),
          "exit",
        ),
      ),
  },
  {
    name: "W5",
    measures: "contract: one text-valued preset over k numeric fields",
    program: (k) =>
      main(
        lines(
          `let state = {${fields(k, () => "0")}}`,
          `let preset = {${fields(k, () => '"none"')}}`,
          "function restore { if flagHost { state = preset } }",
          rows(k, (i) => `function chapter${i} {\nrestore()\nlet shown${i} = state.f${i}\n}`),
          rows(k, (i) => `chapter${i}()`),
          "exit",
        ),
      ),
  },
  {
    name: "W6",
    measures: "F11: k fields replaced by k presets",
    program: (k) =>
      main(
        lines(
          `let seed = {${fields(k, () => "0")}}`,
          "let state = seed",
          rows(k, (i) => `let preset${i} = seed\npreset${i}.f${i} = ${i % 4 === 0 ? "1.5" : "1"}`),
          rows(k, (i) => `if flagHost { state = preset${i} }`),
          rows(k, (i) => `let shown${i}: integer = state.f${i}`),
          "exit",
        ),
      ),
  },
  {
    name: "W7",
    measures: "X4: k labels with backedges",
    program: (k) =>
      main(
        lines(
          "let n = 1",
          rows(
            k,
            (i) => `label l${i}\nlet r${i}: integer = n\nn = ${i}\nif flagHost { goto l${i} }`,
          ),
          "exit",
        ),
      ),
  },
  {
    name: "W9",
    measures: "contract: k aliases of one preset",
    program: (k) =>
      main(
        lines(
          'let preset = {score: 1, name: "a"}',
          rows(k, (i) => `let alias${i} = preset`),
          "if flagHost { preset.score = 1.5 }",
          rows(k, (i) => `let shown${i}: integer = alias${i}.score`),
          "exit",
        ),
      ),
  },
  {
    name: "W10",
    measures: "contract: a list literal of k copies of one record",
    program: (k) =>
      main(
        lines(
          `let seed = {${fields(k, () => "0")}}`,
          `let all = [${Array.from({ length: k }, () => "seed").join(", ")}]`,
          "if flagHost { all[0].f0 = 1.5 }",
          rows(k, (i) => `let shown${i}: integer = all.first.f${i}`),
          "exit",
        ),
      ),
  },
  {
    name: "W11",
    measures: "X6: k functions storing one key, k reads before their calls",
    program: (k) =>
      main(
        lines(
          "let count = 1",
          rows(k, (i) => `function set${i} { count = 1.5 }`),
          rows(k, (i) => `let shown${i}: integer = count\nset${i}()`),
          "exit",
        ),
      ),
  },
  { name: "W12-ladder", measures: "X6: a fan-in ladder", program: (k) => main(w12(k, "ladder")) },
  {
    name: "W12-chain",
    measures: "X6: a chain of single-caller wrappers",
    program: (k) => main(w12(k, "chain")),
  },
  {
    name: "W12-diamonds",
    measures: "X6: k nested diamonds",
    program: (k) => main(w12(k, "diamonds")),
  },
  ...(["calls", "goto", "mixed", "functions"] as const).map((variant) => ({
    name: variant === "calls" ? "W14" : `W14-${variant}`,
    measures: "X7, H6: a registration behind an adversely ordered chain",
    program: (k: number) => w14(k, variant),
  })),
  {
    name: "W15",
    measures: "contract: k presets of one seed, each changing sparse fields",
    program: (k) =>
      main(
        lines(
          `let seed = {${fields(k, () => "0")}}`,
          "let state = seed",
          rows(
            k,
            (i) =>
              `let preset${i} = seed\npreset${i}.f${i} = 1\npreset${i}.f${(i * 7 + 3) % k} = 2`,
          ),
          rows(k, (i) => `if flagHost { state = preset${i} }`),
          rows(k, (i) => `let shown${i}: integer = state.f${i}`),
          "exit",
        ),
      ),
  },
  {
    name: "W16",
    measures: "X6: the per-prefix lists",
    program: (k) =>
      main(
        lines(
          `let first = {${fields(k, () => "0")}}`,
          `let second = {${fields(k, () => "1")}}`,
          "let state = first",
          rows(k, (i) => `state.f${i} = 2`),
          rows(k, (i) => `if flagHost { state = ${i % 2 === 1 ? "first" : "second"} }`),
          rows(k, (i) => `let shown${i}: integer = state.f${i} / 2`),
          "exit",
        ),
      ),
  },
  ...([1, 2] as const).map((depth) => ({
    name: depth === 1 ? "W17-one" : "W17-two",
    measures: "literal index: k records with distinct fields below shared properties",
    program: (k: number) =>
      main(
        lines(
          `let x = [${Array.from({ length: k }, (_, i) => `{child: ${depth === 1 ? `{p${i}: ${i}}` : `{inner: {p${i}: ${i}}}`}}`).join(", ")}]`,
          "x = []",
          "exit",
        ),
      ),
  })),
  ...(["wrapped", "quiet", "number", "valid"] as const).map((variant) => ({
    name: `W18-${variant}`,
    measures: "F12: k copies of one record inside a literal",
    program: (k: number) => main(w18(k, variant)),
  })),
  ...(["sources", "record"] as const).map((variant) => ({
    name: `W19-${variant}`,
    measures: "k guarded copies of one record inside a literal",
    program: (k: number) => main(w19(k, variant)),
  })),
  ...([true, false] as const).map((changed) => ({
    name: changed ? "W20-changed" : "W20-quiet",
    measures: "two element steps over k copies",
    program: (k: number) =>
      main(
        lines(
          `let source = [{${fields(k, () => "1")}}]`,
          rows(k, (i) => `let snapshot${i} = source`),
          `let archive = [${Array.from({ length: k }, (_, i) => `snapshot${i}`).join(", ")}]`,
          ...(changed ? [rows(k, (i) => `source[0].f${i} = 1.5`)] : []),
          rows(k, (i) => `let checked${i}: integer = archive.first.first.f${i}`),
          "exit",
        ),
      ),
  })),
  ...(["fields", "roots", "same"] as const).map((variant) => ({
    name: `W21-${variant}`,
    measures: "the guard index per tested key",
    program: (k: number) => main(w21(k, variant)),
  })),
  ...([true, false] as const).map((chained) => ({
    name: chained ? "W22-and" : "W22-separate",
    measures: "one `and` of k tests",
    program: (k: number) =>
      main(
        lines(
          `let box = {${fields(k, () => "1")}}`,
          chained
            ? `if ${Array.from({ length: k }, (_, i) => `box.f${i} is integer`).join(" and ")} and box.f${k - 1} > 0 { say "ok" }`
            : rows(k, (i) => `if box.f${i} is integer { say "ok" }`),
          "exit",
        ),
      ),
  })),
  ...(["calls", "changed", "hoisted"] as const).map((variant) => ({
    name: `W23-${variant}`,
    measures: "one source identity per callee result",
    program: (k: number) => main(w23(k, variant)),
  })),
  ...W24_VARIANTS.map((variant) => ({
    name: `W24-${variant}`,
    measures: "one identity function, guard scope no identity",
    program: (k: number) => main(w24(k, variant)),
  })),
  ...(["stores", "nested", "changed", "aliases"] as const).map((variant) => ({
    name: `W25-${variant}`,
    measures: "one identity function on the store path",
    program: (k: number) => main(w25(k, variant)),
  })),
  ...(["repeated", "scope", "hoisted"] as const).map((variant) => ({
    name: `W26-${variant}`,
    measures: "provenance as a charged set",
    program: (k: number) => main(w26(k, variant)),
  })),
  ...([true, false] as const).map((registration) => ({
    name: registration ? "W35-registration" : "W35-plain",
    measures: "G1: returnability shared per file",
    program: (k: number) => w35(k, registration),
  })),
  ...(["inside", "varied", "wrapper", "extra-alias"] as const).map((variant) => ({
    name: `W36-${variant}`,
    measures: "one mark holder per (source, projection)",
    program: (k: number) => main(w36(k, variant)),
  })),
  ...([false, true] as const).map((hoisted) => ({
    name: hoisted ? "W37-hoisted" : "W37",
    measures: "mark references compose, never copy",
    program: (k: number) => main(w37(k, hoisted)),
  })),
  { name: "W38", measures: "an alias forest merged into one place", program: (k) => main(w38(k)) },
  ...([true, false] as const).map((registration) => ({
    name: registration ? "W39-registration" : "W39-plain",
    measures: "G1: the returnability worklist",
    program: (k: number) => w39(k, registration),
  })),
  ...([false, true] as const).map((files) => ({
    name: files ? "W40-files" : "W40-functions",
    measures: "the holder's groups indexed by the tested path",
    program: (k: number) => w40(k, files),
  })),
  ...(["logical", "operands"] as const).map((variant) => ({
    name: `W40-${variant}`,
    measures: "logical-operand tests indexed at their callable",
    program: (k: number) => main(w40l(k, variant)),
  })),
  ...(["return", "exit", "end"] as const).map((terminal) => ({
    name: `W41-${terminal}`,
    measures: "G1: no function × calling-file closure",
    program: (k: number) => w41(k, terminal),
  })),
  {
    name: "W42",
    measures: "G1: one block-end fact per running file",
    program: (k) => [
      file(
        "main.tease",
        lines(
          rows(k, (i) => `showPermanentButton "b${i}" { end }`),
          rows(k, (i) => `call "leaf${i}.tease"`),
          "exit",
        ),
      ),
      ...Array.from({ length: k }, (_, i) => file(`leaf${i}.tease`, "wait 1 s\nend")),
    ],
  },
  {
    name: "W43",
    measures: "G1: edges as a set",
    program: (k) => [
      file(
        "main.tease",
        lines(
          rows(k, (i) => `call "leaf${i}.tease"`),
          "exit",
        ),
      ),
      ...Array.from({ length: k }, (_, i) => file(`leaf${i}.tease`, 'goto "tail.tease"')),
      file("tail.tease", "end"),
    ],
  },
];

/** W45: a destination's second copied source is referenced, never flattened into it per destination. */
export const W45_VARIANTS: readonly WorkFamily[] = (
  ["flag", "plain", "firsts", "seconds"] as const
).map((variant) => ({
  name: `W45-${variant}`,
  measures: "a joined copy's sources referenced once per destination",
  program: (k: number) => main(w45(k, variant)),
}));

/**
 * W44: the width axis of one root's keys under projected copies, gated in both orders as W34 is; and k
 * copies of an object's own property named as a dict's list, read at k fields below it (#1026).
 */
export const W44_VARIANTS: readonly WorkFamily[] = [
  ...(["fields", "dict", "deep"] as const).map((variant) => ({
    name: `W44-${variant}`,
    measures: "a projected copy's stores found below its path alone",
    program: (k: number) => main(w44(k, variant)),
  })),
  {
    name: "W44-own-values",
    measures: "r4.15: copies of an object's own `values` are one source",
    program: (k) =>
      main(
        lines(
          `let root = {values: {${fields(k, () => "7")}}}`,
          `let many = [${Array.from({ length: k }, () => "root.values").join(", ")}]`,
          rows(k, (i) => `repeat many.first.f${i} {}`),
          "exit",
        ),
      ),
  },
];
