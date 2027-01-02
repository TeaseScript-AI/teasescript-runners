import assert from "node:assert/strict";
import test from "node:test";

import {
  compileProject,
  compileSource,
  type CompileOptions,
  type InstructionPlan,
  languageProjectOverview,
  parse,
  type ProjectSourceFile,
  validateSemantics,
} from "../../src/index.js";
import { readPackagePath } from "../../src/project-paths.js";
import { createSourceDebugSidecar } from "../../src/source-debug-sidecar.js";

// A file and a folder with a lasting ID in their names, which a script calls by the names without it (V30 §29).

const files = (sources: Readonly<Record<string, string>>): ProjectSourceFile[] =>
  Object.entries(sources).map(([path, source]) => ({ path, source }));

/** Each error of the project by its path, code and place, with its message. */
function told(sources: Readonly<Record<string, string>>, options: CompileOptions = {}) {
  return compileProject(files(sources), options)
    .diagnostics.filter(({ severity }) => severity === "error")
    .map(({ path, code, message, span: { start, end } }) => ({
      at: `${path} ${code} ${(sources[path] ?? "").slice(start.offset, end.offset)}`.trimEnd(),
      message,
    }));
}

const errors = (sources: Readonly<Record<string, string>>, options?: CompileOptions) =>
  told(sources, options).map(({ at }) => at);

const ROOM = '---\ntags: "room"\n---\nsay "A room."\nend\n';
const MAIN = `call "rooms/hall.tease"
let next = script("rooms/hall2.tease")
call (next)
call "rooms/*.tease"
call tagged "room", from: "rooms/*.tease"
say "\${findScripts(from: "rooms/*.tease").length} rooms and \${second}"
showImage "rooms/hall.jpg"
showImage tagged "bedroom"
exit
`;

/** One project, whose names have the IDs that `id` gives. */
function project(id: (name: string) => string) {
  const rooms = id("rooms~h2v7d");
  return {
    files: files({
      [`${id("main~k3x9m")}.tease`]: MAIN,
      // (with the IDs 'hall2' stands before 'hall', and without them behind it)
      [`${rooms}/${id("hall2~a7k2p")}.tease`]: `${ROOM}global second = first + 1\n`,
      [`${rooms}/${id("hall~m4q8t")}.tease`]: `${ROOM}global first = 1\n`,
    }),
    images: [id("hall2~w5n3c"), id("hall~9c2ex")].map((name) => ({
      path: `${rooms}/${name}.jpg`,
      keywords: ["bedroom"],
    })),
  };
}

function planOf({ files: sources, images }: ReturnType<typeof project>): InstructionPlan {
  const { plan, diagnostics } = compileProject(sources, { images });
  assert.deepEqual(diagnostics, []);
  return plan!;
}

const idsOf = (rows: InstructionPlan["files"] | InstructionPlan["images"]) =>
  rows.map(({ path, lastingId }) => [path, lastingId]);

test("a project with lasting IDs in its paths is the project without them, and its plan has the IDs", () => {
  const plan = planOf(project((name) => name));
  assert.deepEqual(idsOf(plan.files), [
    ["main.tease", "k3x9m"],
    ["rooms/hall.tease", "m4q8t"],
    ["rooms/hall2.tease", "a7k2p"],
  ]);
  assert.deepEqual(idsOf(plan.images), [
    ["rooms/hall.jpg", "9c2ex"],
    ["rooms/hall2.jpg", "w5n3c"],
  ]);
  const without = ({ lastingId: _, ...row }: { readonly lastingId?: string }) => row;
  assert.deepEqual(
    { ...plan, files: plan.files.map(without), images: plan.images.map(without) },
    planOf(project((name) => name.split("~")[0]!)),
  );
});

test("a lasting ID stands at the end of a folder's name, and of a file's before its extension", () => {
  for (const [given, name, ids] of [
    ["rooms~h2v7d/corner~9c2ex.tease", "rooms/corner.tease", ["h2v7d", "9c2ex"]],
    ["v1.2~h2v7d/corner.tease", "v1.2/corner.tease", ["h2v7d"]],
    ["night~beach~k3x9m.tease", "night~beach.tease", ["k3x9m"]],
    ["rooms~h2v7d/*~9c2ex.tease", "rooms/*.tease", ["h2v7d", "9c2ex"]],
  ] as const) {
    const read = readPackagePath(given);
    assert.deepEqual([read.name, read.ids.map(({ id }) => id)], [name, ids]);
  }
  // A copy that Windows or a browser names, another form, no name before the ID, and a folder's ID that is not at its end.
  for (const name of [
    "corner~9c2ex - Copy.tease",
    "corner~9c2ex (1).tease",
    "corner~9C2EX.tease",
    "corner~9c2e.tease",
    "~9c2ex.tease",
    "corner~9c2ex.old.tease",
    "rooms~h2v7d.old/corner.tease",
  ])
    assert.deepEqual(readPackagePath(name), { given: name, name, ids: [] });
  assert.equal(readPackagePath("v1.2~h2v7d", true).name, "v1.2");
});

test("two files with one name for a script are an error at each, and two folders with one name are one folder", () => {
  const main = { "main.tease": 'call "rooms/hall.tease"\nexit' };
  const twice = told({ ...main, "rooms~h2v7d/hall~m4q8t.tease": ROOM, "rooms/hall.tease": ROOM });
  assert.deepEqual(twice, [
    {
      at: "rooms~h2v7d/hall~m4q8t.tease TSC009",
      message: `A script calls both 'rooms~h2v7d/hall~m4q8t.tease' and 'rooms/hall.tease' "rooms/hall.tease": a lasting ID is no part of the name. Give one of them another name.`,
    },
    {
      at: "rooms/hall.tease TSC009",
      message: `A script calls both 'rooms/hall.tease' and 'rooms~h2v7d/hall~m4q8t.tease' "rooms/hall.tease": a lasting ID is no part of the name. Give one of them another name.`,
    },
  ]);
  const image = (path: string) => ({ path, keywords: [] });
  assert.deepEqual(
    errors({ "main.tease": "exit" }, { images: [image("a~m4q8t.jpg"), image("a~a7k2p.jpg")] }),
    ["a~m4q8t.jpg TSC009", "a~a7k2p.jpg TSC009"],
  );
  assert.deepEqual(
    errors({ "main.tease": "exit" }, { media: ["a~m4q8t.mp3", "a~a7k2p.mp3", "b~m4q8t.wav"] }),
    ["a~m4q8t.mp3 TSC009", "a~a7k2p.mp3 TSC009", "a~m4q8t.mp3 TSV084", "b~m4q8t.wav TSV084"],
  );
  assert.deepEqual(
    errors({
      ...main,
      "rooms~h2v7d/hall.tease": ROOM,
      "rooms~a7k2p/attic.tease": ROOM,
      "rooms/corner.tease": ROOM,
    }),
    [],
  );
});

test("one lasting ID on two files, folders or names is an error that names both", () => {
  const main = { "main.tease": 'call "a/one.tease"\nexit' };
  const [first, second] = told({ ...main, "a/one~9c2ex.tease": ROOM, "a/two~9c2ex.tease": ROOM });
  assert.equal(
    first!.message,
    "'~9c2ex' stands on 'a/one~9c2ex.tease' and on 'a/two~9c2ex.tease', and it can be of one thing only. What had this ID in your previous version? Leave it there and take it out of the other name.",
  );
  assert.equal(second!.at, "a/two~9c2ex.tease TSV084");
  assert.deepEqual(errors({ ...main, "a~h2v7d/one.tease": ROOM, "b~h2v7d/two.tease": ROOM }), [
    "a~h2v7d TSV084",
    "b~h2v7d TSV084",
  ]);
  const [praise] = told({
    "main.tease": 'function praise~9c2ex { say "Good." }\npraise()\ncall "one.tease"\nexit',
    "one~9c2ex.tease": ROOM,
  });
  assert.equal(praise!.at, "main.tease TSV084 ~9c2ex");
  assert.match(
    praise!.message,
    /^'~9c2ex' stands on the function 'praise' on line 1 and on 'one~9c2ex\.tease'/u,
  );
});

const FILE = "For example, a file named 'hall~9c2ex.tease' is 'hall.tease' in a script.";
const FOLDER = "For example, a folder named 'rooms~h2v7d' is 'rooms' in a script.";

test("a path in a script leaves out the lasting IDs, and the message says which", () => {
  const rooms = { "rooms~h2v7d/up~a7k2p/corner~9c2ex.tease": ROOM };
  const options = { images: [{ path: "rooms~h2v7d/hall~m4q8t.jpg", keywords: [] }] };
  for (const [before, path, after, message] of [
    [
      "call ",
      "rooms~h2v7d/up~a7k2p/corner~9c2ex.tease",
      "",
      `Leave the lasting IDs out of this path: '~h2v7d' on folder 1, '~a7k2p' on folder 2 and '~9c2ex' on the file. ${FILE}`,
    ],
    [
      "goto ",
      "rooms/up/corner~9c2ex.tease",
      "",
      `Leave the lasting ID '~9c2ex' off the file name in this path. ${FILE}`,
    ],
    [
      "call script(",
      "rooms/up~a7k2p/corner.tease",
      ")",
      `Leave the lasting ID '~a7k2p' off folder 2 in this path. ${FOLDER}`,
    ],
    [
      "call ",
      "rooms~h2v7d/*.tease",
      "",
      `Leave the lasting ID '~h2v7d' off the folder name in this path. ${FOLDER}`,
    ],
    [
      "say findScripts(from: ",
      "rooms~h2v7d/up/*.tease",
      ").length",
      `Leave the lasting ID '~h2v7d' off folder 1 in this path. ${FOLDER}`,
    ],
    [
      "showImage ",
      "rooms/hall~m4q8t.jpg",
      "",
      `Leave the lasting ID '~m4q8t' off the file name in this path. ${FILE}`,
    ],
  ] as const) {
    const source = `${before}"${path}"${after}\nexit`;
    assert.deepEqual(
      told({ "main.tease": source, ...rooms }, options),
      [{ at: `main.tease TSV093 "${path}"`, message }],
      source,
    );
  }
  // The script may have the only copy of an ID that got lost in a name.
  const [lost] = told({ "main.tease": 'call "a~w5n3c.tease"\nexit', "a.tease": ROOM });
  assert.equal(
    lost!.message,
    `None of the listed files or folders has '~w5n3c'. If one had it in your previous version, put it back on that name first. Then leave the lasting ID '~w5n3c' off the file name in this path. ${FILE}`,
  );
  // A picture may be from elsewhere.
  assert.deepEqual(errors({ "main.tease": 'showImage "photo~beach.jpg"\nexit' }, options), []);
});

test("a lasting ID in the path of a speaker's picture is an error wherever the receiver is a speaker for certain", () => {
  const images = [{ path: "faces~h2v7d/face~m4q8t.svg", keywords: [] }];
  const path = '"faces/face~m4q8t.svg"';
  const guide = 'speaker guide { avatar: "old.svg" }\n';
  const record = '{ avatar: "old.svg" }';
  const lines = (source: string, others: Readonly<Record<string, string>> = {}) => {
    const main = `${source}\nexit\n`;
    const { plan, diagnostics } = compileProject(files({ "main.tease": main, ...others }), {
      images,
    });
    const found = diagnostics.filter(({ code }) => code === "TSV093");
    // (nothing else refuses a source here, which would say nothing of this check)
    assert.equal(plan === null, found.length > 0, source);
    return found.map(({ path: at, span }) => `${at} ${span.start.line + 1}`);
  };
  const sides = `speaker helper { side: guide }\nspeaker other { side: ${record} }\n`;
  const dress = `${sides}function dress(who) { who.side.avatar = ${path} }\n`;
  for (const [source, expected] of [
    // (the error at a block or at the speaker's own name does not hide the next)
    [`speaker helper { avatar: ${path} }\nlet a = helper\na.avatar = ${path}`, [2, 4]],
    [`guide.avatar = ${path}\nlet a = guide\na.avatar = ${path}`, [2, 4]],
    [`function dress(who) { who.avatar = ${path} }\ndress(guide)`, [2]],
    [`if false { [guide][0].avatar = ${path} }`, [2]],
    // What may be an ordinary record is no error, nor is a text on its way to the field.
    [`${dress}dress(helper)\ndress(other)`, []],
    [`${dress}dress(other)\ndress(helper)`, []],
    [`speaker helper { side: guide }\nhelper.side.avatar = ${path}`, []],
    [`speaker helper { side: ${record} }\nhelper.side.avatar = ${path}`, []],
    [`guide.displayName = ${path}`, []],
    [`guide.avatar += ${path}`, []],
    [`let photo = ${path}\nguide.avatar = photo`, []],
    [`guide.avatar = "\${"faces"}/face~m4q8t.svg"`, []],
  ] as const)
    assert.deepEqual(
      lines(guide + source),
      expected.map((line) => `main.tease ${line}`),
      source,
    );
  // The same place in two files, where one receiver is the speaker and the other a record.
  const store = (who: string) => `let who = ${who.padEnd(record.length)}\nwho.avatar = ${path}\n`;
  for (const [main, other, found] of [
    ["guide", record, "main.tease 2"],
    [record, "guide", "other.tease 2"],
  ] as const)
    assert.deepEqual(
      lines(`${store(main)}call "other.tease"`, { "other.tease": `${store(other)}${guide}end\n` }),
      [found],
    );
});

test("signs like a lasting ID in a name of the package belong to the name", () => {
  const stored = {
    "sea~beach~9c2ex/day~k3x9m.tease": ROOM,
    "sea~beach~9c2ex/night~beach~m4q8t.tease": ROOM,
  };
  const leave = (id: string, part: string, kept: string) =>
    `TSV093 Leave the lasting ID '~${id}' off the ${part} name in this path. ${kept}For example`;
  const keep = "Keep the folder name as written. ";
  const first = (sources: Readonly<Record<string, string>>, options: CompileOptions = {}) =>
    compileProject(files(sources), options)
      .diagnostics.filter(({ path }) => path === "main.tease")
      .map(({ code, message }) => `${code} ${message}`)[0];
  // (the second folder is 'sea' for a script)
  for (const beside of [{}, { "sea~beach/day.tease": ROOM }]) {
    const right = ["sea~beach/day", "sea~beach/night~beach", "sea~beach/*", "*~beach/*~beach"];
    const calls = right.map((path) => `call "${path}.tease"`);
    assert.equal(
      first({ "main.tease": `${calls.join("\n")}\nexit`, ...stored, ...beside }),
      undefined,
    );
    for (const [path, message] of [
      ["sea~beach/later.tease", "TSV082 There is no scene"],
      ["sea~beach/day~k3x9m.tease", leave("k3x9m", "file", keep)],
      ["sea~beach~9c2ex/day.tease", leave("9c2ex", "folder", "")],
      ["sea~beach~9c2ex/later.tease", leave("9c2ex", "folder", "")],
      ["sea~beach/*~k3x9m.tease", leave("k3x9m", "file", keep)],
    ] as const) {
      const found = first({ "main.tease": `call "${path}"\nexit`, ...stored, ...beside });
      assert.equal(found?.slice(0, message.length), message, path);
    }
  }
  // (the same signs twice: the folder's name, and the file's ID)
  const twice = { "sea~beach~9c2ex/day~beach.tease": ROOM, "sea/day.tease": ROOM };
  const both = first({ "main.tease": 'call "sea~beach/day~beach.tease"\nexit', ...twice });
  const file = leave("beach", "file", keep);
  assert.equal(both?.slice(0, file.length), file);
  const media = ["rooms~h2v7d/sunset~beach~w5n3c.mp3"];
  assert.match(
    first({ "main.tease": 'playAudio "rooms~h2v7d/sunset~beach.mp3"\nexit' }, { media })!,
    /'~h2v7d' off the folder name in this path\. Keep the file name as written\./u,
  );
  // (a picture's path is no glob, though the host may list a file that has such a name)
  const images = [{ path: "set/day1~beach~a7k2p.jpg", keywords: [] }];
  const star = [{ path: "set/day*~beach.jpg", reason: "Not now." }];
  assert.match(
    first(
      { "main.tease": 'showImage "set/day*~beach.jpg"\nexit' },
      { images, unreadableFiles: star },
    )!,
    /^TSV093 /u,
  );
  // (a folder alone is no path of a file, which the type check says)
  const from = { "main.tease": 'say findScripts(from: "sea~beach").length\nexit', ...stored };
  assert.match(first(from)!, /^TST006 /u);
  // A file does not make its name one of a folder, nor a folder one of a file.
  const shadows = { "sea~beach/day.tease": ROOM, "day~beach.tease": ROOM };
  const unreadableFiles = [{ path: "day~beach.tease~a7k2p", folder: true, reason: "Not now." }];
  for (const path of ["sea~beach/day.tease", "day~beach.tease"])
    assert.deepEqual(
      errors(
        { "main.tease": `call "${path}"\nexit`, ...shadows },
        { media: ["sea~beach~9c2ex"], unreadableFiles },
      ).filter((each) => each.startsWith("main.tease")),
      [`main.tease TSV093 "${path}"`],
    );
});

test("a folder that could not be read is an error at a path in it, also where a readable one has its name", () => {
  const rooms = { "rooms/day.tease": ROOM };
  const unread = (...paths: readonly string[]) => ({
    images: [{ path: "rooms/day.jpg", keywords: [] }],
    unreadableFiles: paths.map((path) => ({ path, folder: true, reason: `No ${path}.` })),
  });
  for (const source of [
    'call "rooms/day.tease"\nexit',
    'if false { goto "rooms/day.tease" }\nexit',
    'call script("rooms/day.tease")\nexit',
    'let next = script("rooms/day.tease")\nexit',
    'call "rooms/*.tease"\nexit',
    'call tagged "room", from: "rooms/day.tease"\nexit',
    'showImage "rooms/day.jpg"\nexit',
  ]) {
    const { plan, diagnostics } = compileProject(
      files({ "main.tease": source, ...rooms }),
      unread("rooms~k3x9m", "rooms~9c2ex"),
    );
    assert.equal(plan, null);
    assert.deepEqual(
      diagnostics
        .filter(({ code }) => code !== "TSV065")
        .map(({ path, message }) => [path, message]),
      [
        ["main.tease", "No rooms~k3x9m."],
        ["main.tease", "No rooms~9c2ex."],
      ],
      source,
    );
    assert.ok(diagnostics.every(({ message }) => !message.includes("the folder 'rooms'")));
  }
  // A lasting ID in the path is an error of its own.
  assert.deepEqual(
    errors({ "main.tease": 'call "rooms/day~9c2ex.tease"\nexit', ...rooms }, unread("rooms~k3x9m")),
    ["TSC011", "TSV093"].map((code) => `main.tease ${code} "rooms/day~9c2ex.tease"`),
  );
  // A file and a folder of one name are two things, and only the one that the path names is reported there.
  const both = [
    { path: "a~k3x9m.tease", reason: "Bad file." },
    { path: "a.tease~h2v7d", folder: true, reason: "Bad folder." },
  ];
  const { diagnostics } = compileProject(files({ "main.tease": 'call "a.tease"\nexit' }), {
    unreadableFiles: both,
  });
  assert.deepEqual(
    diagnostics.map(({ path, message }) => [path, message]),
    [
      ["a.tease~h2v7d", "Bad folder."],
      ["main.tease", "Bad file."],
    ],
  );
  // So a path computed in play that goes into the folder does not name the file, nor one of the file the folder.
  const folder = [{ path: "main.tease~h2v7d", folder: true, reason: "Bad folder." }];
  for (const [source, code] of [
    ['let x = askText "Which?"\ncall script("main.tease/${x}.tease")\nexit', "TSC011"],
    ['let next = script("main.tease")\nif false { goto (next) }\nexit', "TSV065"],
  ] as const)
    assert.deepEqual(
      compileProject(files({ "main.tease": source }), { unreadableFiles: folder })
        .diagnostics.filter(({ path }) => path === "main.tease~h2v7d")
        .map((each) => each.code),
      [code],
    );
  // The advice to remove a folder names the one that could not be read, where the other is in use.
  const [unused] = compileProject(
    files({ "main.tease": 'call tagged "room"\nexit', ...rooms }),
    unread("rooms~k3x9m"),
  ).diagnostics;
  assert.match(unused!.message, /a file in the folder 'rooms~k3x9m'\. Remove the folder/u);
});

test("a single script has the errors of its package's names, as the project has", () => {
  const image = (path: string) => ({ path, keywords: [] });
  for (const options of [
    { images: [image("lake.jpg"), image("lake~9c2ex.jpg")] },
    { media: ["day~9c2ex.mp3", "night~9c2ex.mp3"] },
    { images: [image("lake.jpg"), image("lake.jpg")] },
    { unreadableFiles: [{ path: "rooms~h2v7d/a.tease", reason: "Not now." }] },
  ]) {
    const single = compileSource("exit", options);
    const whole = compileProject(files({ "main.tease": "exit" }), options);
    assert.notDeepEqual(whole.diagnostics, []);
    assert.deepEqual(single.diagnostics, whole.diagnostics);
    assert.equal(single.plan === null, whole.plan === null);
  }
  const unreadableFiles = [{ path: "rooms~h2v7d/a.tease", reason: "Not now." }];
  const { program } = parse('call "rooms/a.tease"\nexit');
  assert.deepEqual(
    validateSemantics(program, { unreadableFiles }).diagnostics.map(({ message }) => message),
    ["Not now."],
  );
});

test("the host gets back the paths it gave, and a file it could not load is found by its name", () => {
  const corner = "attic~h2v7d/corner~9c2ex.tease";
  const main = 'call "attic/corner.tease"\nexit';
  const wrong = { [corner]: "say missing\nend", "main~k3x9m.tease": main };
  assert.deepEqual(errors(wrong), [`${corner} TSV002 missing`]);
  assert.deepEqual(
    languageProjectOverview(files(wrong).map(({ path, source }) => ({ path, text: source }))).map(
      ({ path, diagnostics }) => [path, diagnostics.length],
    ),
    [
      ["main~k3x9m.tease", 0],
      [corner, 1],
    ],
  );
  for (const entry of [{ path: corner }, { path: "attic~h2v7d", folder: true }])
    assert.deepEqual(
      told({ "main.tease": main }, { unreadableFiles: [{ ...entry, reason: "Not now." }] }),
      [{ at: 'main.tease TSC011 "attic/corner.tease"', message: "Not now." }],
    );
  const right = files({ "main.tease": main, [corner]: ROOM });
  const sidecar: { readonly files: readonly { readonly path: string }[] } = JSON.parse(
    createSourceDebugSidecar(right, compileProject(right).plan!),
  );
  assert.deepEqual(
    sidecar.files.map(({ path }) => path),
    ["main.tease", "attic/corner.tease"],
  );
});

test("a diagnostic has what a script calls its file or folder beside the host's path", () => {
  const named = (sources: Readonly<Record<string, string>>, options: CompileOptions) =>
    compileProject(files(sources), options).diagnostics.map(({ path, name }) => [path, name]);
  // (a folder has no extension, which its path alone does not show)
  assert.deepEqual(
    named({ "main.tease": "exit" }, { media: ["v.1~9c2ex/a.mp3", "v.2~9c2ex/b.mp3"] }),
    [
      ["v.1~9c2ex", "v.1"],
      ["v.2~9c2ex", "v.2"],
    ],
  );
  const mains = ["main~k3x9m.tease", "main~9c2ex.tease"];
  const unreadableFiles = mains.map((path) => ({ path, reason: "Not now." }));
  for (const files_ of [unreadableFiles.slice(0, 1), unreadableFiles])
    assert.deepEqual(
      compileProject([], { unreadableFiles: files_ })
        .diagnostics.filter(({ code }) => code === "TSC011")
        .map(({ path, name }) => [path, name]),
      mains.slice(0, files_.length).map((path) => [path, "main.tease"]),
    );
});

test("only the path of a host's file says whether it has a lasting ID", () => {
  const main = { path: "main.tease", source: "exit", lastingId: "9c2ex" };
  assert.equal(compileProject([main]).plan!.files[0]!.lastingId, undefined);
});
