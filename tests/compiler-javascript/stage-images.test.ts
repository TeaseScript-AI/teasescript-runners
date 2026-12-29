import assert from "node:assert/strict";
import baseTest from "node:test";
import { compileProject } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import type { SerializableRuntimeValue } from "../../src/values/value-shapes.js";
import { loadPlay, playTrace } from "../helpers/expected-play/trace.js";
import { list } from "../helpers/expected-play/expected-state.js";
import { closing, Compared, type Expected, fault, says, wrongTrace } from "./played.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The Stage image and tag queries in main.tease's root region (V30 §22, §41), each program played on generated code over
// a package's tagged images and scripts, the host's `h` giving a value the compiler cannot see. A query gives the
// package's images in path order, and a script shows as the call that makes it (V30 §29); `showImage` and a tagged pick
// leave only the Stage's state, which `hideImage` clears.

const IMAGES = [
  { path: "images/hall.jpg", keywords: ["hall"] },
  { path: "images/bedroom-soft.jpg", keywords: ["bedroom", "punishment: 1"] },
  { path: "images/bedroom-strict.jpg", keywords: ["bedroom", "punishment: 4"] },
  { path: "images/garden.jpg", keywords: ["bedroom", "outdoor", "punishment: 5"] },
];

/** Tagged scripts beside `main.tease`, which no program enters. */
const SCRIPTS = [
  { path: "soft.tease", source: "---\ntags: punishment: 1\n---\nexit\n" },
  { path: "strict.tease", source: '---\ntags: "chastity", punishment: 4\n---\nexit\n' },
];

/**
 * A program, to which the test appends `exit`: whether the package holds `SCRIPTS`, the host's `h`, its lines, and its
 * variables at its end.
 */
type Program = readonly [
  source: string,
  scripts: boolean,
  h: SerializableRuntimeValue,
  lines: readonly Expected[],
  variables: Readonly<Record<string, unknown>>,
];

const PROGRAMS: readonly Program[] = [
  [
    [
      "let minimum = 2",
      'showImage "images/hall.jpg"',
      'showImage tagged "bedroom", "punishment" > minimum, none: ["outdoor"]',
      'say findImages(any: ["hall", "garden"]), instant',
      'let found = findImages(where: "punishment" > 9)',
      'say "${found.length}", instant',
      "hideImage",
      'say findScripts(where: "punishment" > 2), instant',
      'say findScripts(all: ["chastity"], from: "s*.tease"), instant',
    ].join("\n"),
    true,
    null,
    [
      ...says('["images/hall.jpg"]', "0", '[script("strict.tease")]', '[script("strict.tease")]'),
      closing(),
    ],
    // No image's punishment is over 9.
    { minimum: 2, found: list() },
  ],
  // An image that is neither text nor `null` (V30 §22, TSR050).
  ["showImage h", false, 3, [fault("TSR050", "command", "showImage h")], {}],
  // A bound that is no number, at its operand's place (V30 §41, TSR080).
  ['showImage tagged "punishment" > h', false, "x", [fault("TSR080", "bound", "> «h»")], {}],
];

test("each Stage image and tag query gives on generated code what V30 gives it", async () => {
  const wrong: string[] = [];
  const compared = new Compared(PROGRAMS.map((program) => [program, program[0]] as const));
  for (const program of PROGRAMS) {
    const [body, scripts, h, lines, variables] = program;
    const source = `${body}\nexit`;
    const files = [{ path: "main.tease", source }, ...(scripts ? SCRIPTS : [])];
    const result = compileProject(files, { globals: ["h"], images: IMAGES });
    if (result.plan === null || result.diagnostics.some(({ severity }) => severity === "error")) {
      wrong.push(`${body}: does not compile`);
      continue;
    }
    const trace = playTrace({
      build: await loadPlay(result.plan, generateJavaScript(result.plan)),
      fresh: { seed: 7, globals: { h } },
      operations: [{ kind: "run" }],
    });
    const message = wrongTrace(
      trace,
      Object.fromEntries(files.map((file) => [file.path, file.source])),
      lines,
      { way: "plain", variables },
    );
    if (message !== null) wrong.push(`${body} (h ${JSON.stringify(h)}): ${message}`);
    compared.add(program);
  }
  assert.deepEqual(wrong, []);
  assert.equal(compared.wrong(), null);
});
