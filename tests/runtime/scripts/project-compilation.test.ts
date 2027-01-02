import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject, compileSource, type ProjectSourceFile } from "../../../src/compiler.js";
import { MAX_INTERACTION_AGGREGATE_UTF8_BYTES } from "../../../src/interaction-limits.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import { playValid } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/**
 * The plan of a project whose only diagnostics are the TSV065 warnings of the files in `unstarted`, which nothing
 * starts.
 */
function compiledPlan(
  files: readonly ProjectSourceFile[],
  unstarted: readonly string[] = [],
): InstructionPlan {
  const result = compileProject(files);
  assert.deepEqual(
    result.diagnostics.map((diagnostic) => [diagnostic.path, diagnostic.code]),
    unstarted.map((path) => [path, "TSV065"]),
  );
  assert.notEqual(result.plan, null);
  return result.plan!;
}

function diagnostics(files: readonly ProjectSourceFile[]): [string, string, string][] {
  return compileProject(files).diagnostics.map((diagnostic) => [
    diagnostic.path,
    diagnostic.code,
    diagnostic.message,
  ]);
}

const twoFiles = [
  { path: "rooms/hall.tease", source: 'function greet { say "hall" }\ngreet()\nexit' },
  { path: "main.tease", source: 'function greet { say "main" }\ngreet()\nexit' },
  { path: "intro.tease", source: 'let visits = 1\nsay "intro ${visits}"\nexit' },
] as const;

test("a project compiles into one plan: main.tease first, then the other files by path", () => {
  const result = compileProject(twoFiles);
  // main.tease starts neither other file, so their code never runs.
  assert.deepEqual(
    result.diagnostics.map((diagnostic) => [
      diagnostic.path,
      diagnostic.span.start.line,
      diagnostic.code,
      diagnostic.message,
    ]),
    ["intro.tease", "rooms/hall.tease"].map((path) => [
      path,
      path === "intro.tease" ? 0 : 1,
      "TSV065",
      `The code of '${path}' never runs, because no 'goto' or 'call' that can run starts the file. Remove the file, or start the file with a 'goto' or 'call'.`,
    ]),
  );
  assert.deepEqual(
    result.files.map((file) => file.path),
    ["main.tease", "intro.tease", "rooms/hall.tease"],
  );
  const plan = result.plan!;
  assert.deepEqual(
    plan.files.map((file) => file.path),
    ["main.tease", "intro.tease", "rooms/hall.tease"],
  );
  // Each file is one block: its root region, then its own functions.
  plan.files.forEach((file, index) => {
    assert.equal(file.startInstruction, index === 0 ? 0 : plan.files[index - 1]!.endInstruction);
    const functions = plan.functions.filter(
      (definition) =>
        definition.entryInstruction >= file.startInstruction &&
        definition.endInstruction <= file.endInstruction,
    );
    assert.deepEqual(
      functions.map((definition) => definition.name),
      file.path === "intro.tease" ? [] : ["greet"],
    );
    assert.ok(
      functions.every((definition) => definition.entryInstruction >= file.rootEndInstruction),
    );
  });
  assert.equal(plan.files.at(-1)!.endInstruction, plan.instructions.length);
  assert.equal(validateInstructionPlan(plan).valid, true);

  // A single source is the main.tease of a one-file project.
  const single = compileSource('say "hi"\nexit').plan!;
  assert.deepEqual(
    single.files.map((file) => [file.path, file.startInstruction, file.endInstruction]),
    [["main.tease", 0, single.instructions.length]],
  );
});

test("functions and top-level variables belong to their file", () => {
  assert.deepEqual(
    diagnostics([
      { path: "main.tease", source: "say visits\nexit" },
      { path: "intro.tease", source: "let visits = 1\ngreet()\nexit" },
      { path: "rooms/hall.tease", source: 'function greet { say "hall" }\nexit' },
    ]).map(([path, code]) => [path, code]),
    [
      ["main.tease", "TSV002"],
      ["intro.tease", "TSV018"],
    ],
  );
});

test("each diagnostic names its file, and an error in any file leaves no plan", () => {
  const result = compileProject([
    { path: "main.tease", source: 'say "fine"\nexit' },
    { path: "rooms/hall.tease", source: "say (\nexit" },
  ]);
  assert.equal(result.plan, null);
  assert.deepEqual(result.files[0]!.diagnostics, []);
  assert.ok(result.diagnostics.length > 0);
  assert.ok(result.diagnostics.every((diagnostic) => diagnostic.path === "rooms/hall.tease"));
  assert.deepEqual(
    result.files[1]!.diagnostics,
    result.diagnostics.map(({ path: _path, name: _name, ...rest }) => rest),
  );
});

test("the session starts in main.tease and never runs into the next file", () => {
  const finished = playValid(
    [
      { path: "main.tease", source: 'say "main"\nexit' },
      { path: "after.tease", source: 'say "after"\nexit' },
    ],
    { warnings: ["TSV065"] },
  );
  assert.deepEqual(finished.said, ["main"]);
  assert.equal(finished.status, "halted");
});

test("the file list needs main.tease and unique package paths", () => {
  const source = 'say "x"\nexit';
  assert.deepEqual(
    diagnostics([
      { path: "rooms/hall.tease", source },
      { path: "rooms/hall.tease", source },
      { path: "rooms/hall.tease", source },
      { path: "/abs.tease", source },
      { path: "a//b.tease", source },
      { path: "../up.tease", source },
      { path: "./main.tease", source },
      { path: "a\\b.tease", source },
      { path: "star*.tease", source },
      { path: "notes.txt", source },
      { path: "rooms/.tease", source },
      { path: "bad\u0007.tease", source },
    ]).map(([path, code, message]) => [path, code, message]),
    [
      ["rooms/hall.tease", "TSC009", "The project has more than one file 'rooms/hall.tease'."],
      [
        "/abs.tease",
        "TSC009",
        "'/abs.tease' is not a package file path: the path has an empty folder name. Separate folders with a single '/'.",
      ],
      [
        "a//b.tease",
        "TSC009",
        "'a//b.tease' is not a package file path: the path has an empty folder name. Separate folders with a single '/'.",
      ],
      [
        "../up.tease",
        "TSC009",
        "'../up.tease' is not a package file path: paths start at the package root and use no '.' or '..'.",
      ],
      [
        "./main.tease",
        "TSC009",
        "'./main.tease' is not a package file path: paths start at the package root and use no '.' or '..'.",
      ],
      [
        "a\\b.tease",
        "TSC009",
        "'a\\b.tease' is not a package file path: folders are separated with '/', not '\\'.",
      ],
      [
        "star*.tease",
        "TSC009",
        "'star*.tease' is not a package file path: '*' is only allowed in a glob.",
      ],
      [
        "notes.txt",
        "TSC009",
        "'notes.txt' is not a package file path: the path does not name a .tease file.",
      ],
      [
        "rooms/.tease",
        "TSC009",
        "'rooms/.tease' is not a package file path: the path does not name a .tease file.",
      ],
      [
        "bad\u0007.tease",
        "TSC009",
        "'bad\u0007.tease' is not a package file path: the path contains a control character.",
      ],
      ["main.tease", "TSC009", "The project has no main.tease. Every session starts there."],
    ],
  );
  // The remaining valid file is still checked.
  assert.deepEqual(
    compileProject([{ path: "rooms/hall.tease", source: "say (" }]).files.map((file) => [
      file.path,
      file.diagnostics.length > 0,
    ]),
    [["rooms/hall.tease", true]],
  );
});

test("plan validation checks the file table and keeps calls inside their file", () => {
  const plan = compiledPlan(twoFiles, ["intro.tease", "rooms/hall.tease"]);
  const errors = (changed: unknown): string[] =>
    validateInstructionPlan(changed).errors.map((error) => `${error.path} ${error.message}`);
  const files = plan.files;

  const outOfOrder =
    "Plan file paths must be package paths: main.tease first, then the others in order.";
  assert.ok(
    errors({ ...plan, files: [files[1], files[0], files[2]] }).includes(
      `$.files[0].path ${outOfOrder}`,
    ),
  );
  assert.ok(
    errors({ ...plan, files: [files[0], files[2], files[1]] }).includes(
      `$.files[2].path ${outOfOrder}`,
    ),
  );
  assert.equal(
    errors({ ...plan, files: [files[0], files[1]] })[0],
    "$.files Plan files do not cover the instruction stream.",
  );
  assert.equal(errors({ ...plan, files: [] })[0], "$.files Plan files must be a non-empty array.");
  assert.deepEqual(errors({ ...plan, files: [{ ...files[0]!, extra: 1 }, files[1], files[2]] }), [
    "$.files[0].extra Field is not defined by the current instruction-plan version.",
  ]);

  // main's greet() becomes a call of the hall's greet.
  const mainCall = plan.instructions.findIndex(
    (instruction) => instruction.kind === "callFunction",
  );
  const hallGreet = plan.functions.find(
    (definition) => definition.entryInstruction >= files[2]!.startInstruction,
  )!;
  const instructions = plan.instructions.map((instruction, index) =>
    index === mainCall ? { ...instruction, functionId: hallGreet.id } : instruction,
  );
  assert.deepEqual(errors({ ...plan, instructions }), [
    `$.instructions[${mainCall}] An instruction refers to a function of another file.`,
  ]);
});

test("a plan that validation refuses gives its error at the refused statement, in that statement's file", () => {
  // Only plan validation refuses a button's label that is over its size.
  const label = "x".repeat(MAX_INTERACTION_AGGREGATE_UTF8_BYTES + 1);
  const { plan, diagnostics: found } = compileProject([
    { path: "main.tease", source: 'call "part2.tease"\nexit' },
    { path: "part2.tease", source: `say "a", instant\nshowButton "${label}"\nend` },
  ]);
  assert.equal(plan, null);
  assert.deepEqual(
    found.map(({ code, path, span }) => [code, path, span.start.line, span.start.column]),
    [["TSC006", "part2.tease", 1, 0]],
  );
});

test("a host stack failure while the finished plan is validated is still TSC007", () => {
  const original = Object.keys;
  // Fails only where the finished, frozen plan is validated, as a host stack failure would.
  Object.keys = (value: Parameters<typeof original>[0]): string[] => {
    if (
      Object.isFrozen(value) &&
      "format" in value &&
      value.format === "teasescript-instruction-plan"
    ) {
      throw new RangeError("Maximum call stack size exceeded");
    }
    return original(value);
  };
  const source = "let value = 1\nexit";
  let result: ReturnType<typeof compileSource>;
  try {
    result = compileSource(source);
  } finally {
    Object.keys = original;
  }
  assert.equal(result.plan, null);
  assert.deepEqual(
    result.diagnostics.map((diagnostic) => [
      diagnostic.code,
      diagnostic.span.start.offset,
      diagnostic.span.end.offset,
    ]),
    [["TSC007", 0, source.length]],
  );
});

test("a package file the host could not load is an error where a path written out names it, else a warning", () => {
  const broken = {
    path: "scenes/broken.tease",
    reason:
      "The text of 'scenes/broken.tease' uses a character encoding the Playroom cannot read. Save the file as UTF-8 in your text editor.",
  };
  const locked = { path: "images/locked.jpg", reason: "'images/locked.jpg' cannot be opened." };
  const bell = {
    path: "sounds/bell*.mp3",
    reason: "The name of 'sounds/bell*.mp3' is not usable.",
  };
  const attic = { path: "attic", folder: true, reason: "The folder 'attic' cannot be opened." };
  const unreadableFiles = [broken, locked, bell, attic];
  const compile = (main: string) =>
    compileProject([{ path: "main.tease", source: main }], { unreadableFiles });
  // Where nothing names them, each is a warning at itself with the host's reason, and the script compiles. A file or
  // folder that no code which can run uses never runs (#595).
  const clean = compile("exit");
  assert.notEqual(clean.plan, null);
  assert.deepEqual(
    clean.diagnostics.map(({ path, span, severity, code, message }) => [
      path,
      span.start.line,
      severity,
      code,
      message,
    ]),
    [
      [
        broken.path,
        0,
        "warning",
        "TSV065",
        `The code of 'scenes/broken.tease' never runs, because no 'goto' or 'call' that can run starts the file. Remove the file, or start the file with a 'goto' or 'call' once the Playroom can read the file. ${broken.reason}`,
      ],
      [locked.path, 0, "warning", "TSC011", locked.reason],
      [bell.path, 0, "warning", "TSC011", bell.reason],
      [
        attic.path,
        0,
        "warning",
        "TSV065",
        `No code that can run uses a file in the folder 'attic'. Remove the folder, or use the files of 'attic' once the Playroom can read the folder. ${attic.reason}`,
      ],
    ],
  );
  // A path or glob written out that names one is an error there instead, also where it never runs.
  for (const [main, file] of [
    ['goto "scenes/broken.tease"', broken],
    ['call "scenes/broken.tease"\nexit', broken],
    ['let next = script("scenes/broken.tease")\nexit', broken],
    ['if false {\n    goto "scenes/*.tease"\n}\nexit', broken],
    ['let found = findScripts(from: "scenes/*.tease")\nexit', broken],
    ['showImage "images/locked.jpg"\nexit', locked],
    ['playAudio async "sounds/bell*.mp3"\nexit', bell],
    // A folder may hold the file that a path or glob names.
    ['goto "attic/old.tease"', attic],
    ['call "*/old.tease"\nexit', attic],
    ['showImage "attic/photos/old.jpg"\nexit', attic],
  ] as const) {
    const result = compile(main);
    assert.equal(result.plan, null, main);
    assert.deepEqual(
      result.diagnostics.map(({ path, severity, code, message }) => [
        path,
        severity,
        code,
        message,
      ]),
      [
        ...unreadableFiles
          .filter((other) => other !== file)
          .map(({ path, reason }) => [path, "warning", "TSC011", reason]),
        ["main.tease", "error", "TSC011", file.reason],
      ],
      main,
    );
  }
  // A media path is not a glob, and a glob names only the files it matches.
  assert.deepEqual(
    compile('playAudio async "sounds/bell.mp3"\nshowImage "images/*.jpg"\nexit').diagnostics.map(
      ({ path, code }) => `${path} ${code}`,
    ),
    clean.diagnostics.map(({ path, code }) => `${path} ${code}`),
  );
  // Every session starts at main.tease, so a main.tease the host could not load is an error, also in a folder it could
  // not read.
  for (const main of [
    { path: "main.tease", reason: "The text of 'main.tease' cannot be read." },
    { path: ".", folder: true, reason: "The package folder cannot be opened." },
  ])
    assert.deepEqual(
      compileProject([], { unreadableFiles: [main] }).diagnostics.map(
        ({ path, severity, code, message }) => [path, severity, code, message],
      ),
      [["main.tease", "error", "TSC011", main.reason]],
    );
});

test("a file or folder the host could not load keeps its warning only where code that can run may use it", () => {
  // A path written out that names one is an error (see above), so only a target or a media file known when the script
  // runs may use one: by a script reference that a computed target which can run uses, or as a media file, whichever
  // code it stands in.
  const unreadableFiles = [
    { path: "rooms/b.tease", reason: "The text of 'rooms/b.tease' cannot be read." },
    { path: "rooms/old", folder: true, reason: "The folder 'rooms/old' cannot be opened." },
    { path: "rooms/b.jpg", reason: "'rooms/b.jpg' cannot be opened." },
  ];
  const readable = {
    "halls/a.tease": 'say "A"\nend',
    "halls/t.tease": '---\ntags: "hall"\n---\nsay "T"\nend',
    "rooms/r.tease": 'say "R"\nend',
  };
  // Each form with what it may use: `start` by a computed target, `media` as a media file.
  const forms: readonly (readonly [string, { start?: string[]; media?: string[] }])[] = [
    ['say "none"', {}],
    ['call script("rooms/${choice}.tease")', { start: ["rooms/b.tease", "rooms/old"] }],
    ['call script("rooms/old/${choice}.tease")', { start: ["rooms/old"] }],
    ['call script("halls/${choice}.tease")', {}],
    // A reference that no computed target uses starts nothing.
    ['let next = script("rooms/${choice}.tease")', {}],
    ["call script(choice)", { start: ["rooms/b.tease", "rooms/old"] }],
    [
      'let next = load "next", default: script("halls/a.tease")\ncall (next)',
      { start: ["rooms/b.tease", "rooms/old"] },
    ],
    ['let next = script("halls/a.tease")\ncall (next)', {}],
    ['let pool = findScripts(from: "halls/*.tease")\ncall (pool[0])', {}],
    ['call tagged "hall"', {}],
    ['showImage "rooms/old/${choice}.jpg"', { media: ["rooms/old"] }],
    ['showImage "photos/${choice}.jpg"', {}],
    ["showImage (choice)", { media: ["rooms/old"] }],
    ['showImage tagged "photo"', {}],
  ];
  const reported = (result: ReturnType<typeof compileProject>) =>
    result.diagnostics.flatMap(({ path, code }) =>
      unreadableFiles.some((file) => file.path === path) ? [`${path} ${code}`] : [],
    );
  const compile = (main: string, side: string | null) =>
    compileProject(
      Object.entries({
        "main.tease": main,
        ...readable,
        ...(side === null ? {} : { "side.tease": side }),
      }).map(([path, source]) => ({ path, source })),
      { unreadableFiles },
    );
  for (const [form, uses] of forms) {
    const code = `let choice = askText "Which?"\n${form}`;
    // In main.tease, which runs, and in a file that nothing starts.
    for (const [main, side, runs] of [
      [`${code}\nexit`, null, true],
      ["exit", `${code}\nend`, false],
    ] as const) {
      const result = compile(main, side);
      assert.notEqual(result.plan, null, form);
      const used = new Set([...(runs ? (uses.start ?? []) : []), ...(uses.media ?? [])]);
      assert.deepEqual(
        reported(result),
        unreadableFiles.map(
          ({ path }) => `${path} ${path.endsWith(".jpg") || used.has(path) ? "TSC011" : "TSV065"}`,
        ),
        `${form} ${runs ? "in main.tease" : "in a file nothing starts"}`,
      );
    }
  }
  // A host value may give a reference to any file.
  assert.deepEqual(
    reported(
      compileProject(
        [
          { path: "main.tease", source: 'let next = script("halls/a.tease")\ncall (next)\nexit' },
          { path: "halls/a.tease", source: readable["halls/a.tease"] },
        ],
        { unreadableFiles, globals: ["host"] },
      ),
    ),
    unreadableFiles.map(({ path }) => `${path} TSC011`),
  );
  // A computed target in a project of main.tease alone may start them too.
  assert.deepEqual(
    reported(
      compileProject(
        [
          {
            path: "main.tease",
            source: 'let choice = askText "Which?"\ncall script("rooms/${choice}.tease")\nexit',
          },
        ],
        { unreadableFiles },
      ),
    ),
    unreadableFiles.map(({ path }) => `${path} TSC011`),
  );
});
