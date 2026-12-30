/*
 * File transfers whose compiler verdict the run confirms: each test pins a warning or an error for a construct, then runs
 * it to show the outcome the verdict predicts, on the file-transfer tests' shared host.
 */

import assert from "node:assert/strict";
import baseTest from "node:test";
import { compileProject, type CompileOptions, type ProjectSourceFile } from "../../src/compiler.js";
import type { GeneratedEvent, GeneratedRuntimeSession } from "../../src/runtime/chain/session.js";
import { type ContinuedOptions, playToEnd } from "../helpers/runtime/emitted-play.js";
import { project, outputs, compiled } from "../helpers/runtime/file-transfers-host.js";
import { firstStop } from "../helpers/type-core/emitted-build.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/** What a project showed (its says, exit and failure, as `outputs` lists them), played to its end (`playToEnd`). */
async function said(
  files: readonly ProjectSourceFile[],
  options: ContinuedOptions = {},
): Promise<string[]> {
  return outputs((await playToEnd(files, options)).events);
}

/** The TSV065 warning of a file that no `goto` or `call` starts (#595). */
function unstarted(path: string): string {
  return `The code of '${path}' never runs, because no 'goto' or 'call' that can run starts the file. Remove the file, or start the file with a 'goto' or 'call'.`;
}

test("a call whose file only the run decides warns, and fails when it starts the running file", async () => {
  const warned = (files: ProjectSourceFile[]): string[] =>
    compileProject(files).diagnostics.map(
      (diagnostic) => `${diagnostic.path} ${diagnostic.code} ${diagnostic.message}`,
    );
  const failure = async (files: ProjectSourceFile[]): Promise<readonly string[]> =>
    (await playToEnd(files, { ending: "failed", warnings: ["TSV073"] })).events.flatMap((event) =>
      event.kind === "runtimeFailure" ? [`${event.code} ${event.message}`] : [],
    );
  const message = (path: string) =>
    `TSR069 This call cannot start '${path}', because that file is already running. To run a part of a file and come back, put that part in a function and write the function's name with '()' instead.`;
  const later = (where: string, path: string) =>
    `This call runs later, from the timer on ${where}, so the compiler cannot tell whether '${path}' is already running then. If it is, the call fails. If that can happen, stop the timer while '${path}' runs, or put what '${path}' does in a function and write the function's name with '()' instead.`;
  // A computed target. Where the references of the project can name only the running file, it starts that file.
  assert.deepEqual(
    warned(
      project('call "a.tease"\nexit', { "a.tease": 'let me = script("a.tease")\ncall (me)\nend' }),
    ),
    [
      "a.tease TSV072 This call starts its own file, 'a.tease', which is already running. To run a part of it and come back, put that part in a function and write the function's name with '()' instead. To continue at a label without coming back, write 'goto' and the label.",
    ],
  );
  const computed = project('call "a.tease"\nexit', {
    "a.tease": 'let rooms = [script("a.tease"), script("b.tease")]\ncall (rooms[0])\nend',
    "b.tease": "end",
  });
  assert.deepEqual(warned(computed), [
    "a.tease TSV073 This call's file is known only when it runs, so the compiler cannot tell whether it is its own file, 'a.tease', which is already running. If it is, the call fails. If it can be, put the part to run in a function and write the function's name with '()' instead.",
  ]);
  assert.deepEqual(await failure(computed), [message("a.tease")]);
  // A tagged pick whose bound only the run knows.
  const picked = project(
    '---\ntags: punishment: 4\n---\nlet lowest = 3\nlowest = 2\ncall tagged "punishment" > lowest\nexit',
    { "scene.tease": '---\ntags: punishment: 1\n---\nsay "scene"\nend' },
  );
  assert.deepEqual(warned(picked), [
    "main.tease TSV073 This call's tags depend on a value known only when it runs, so the compiler cannot tell whether it can pick its own file, 'main.tease', which is already running. If it does, the call fails. Leave 'main.tease' out with 'from:', or with a tag that it does not have.",
  ]);
  assert.deepEqual(await failure(picked), [message("main.tease")]);
  // A block of main.tease that fires while main.tease, or the file it called, runs, also through a function.
  const own = project('timer async 1 s { call "main.tease" }\nwait 2 s\nexit');
  assert.deepEqual(warned(own), [`main.tease TSV073 ${later("line 1", "main.tease")}`]);
  assert.deepEqual(await failure(own), [message("main.tease")]);
  const called = project('timer async 1 s { call "b.tease" }\ncall "b.tease"\nexit', {
    "b.tease": "wait 2 s\nend",
  });
  assert.deepEqual(warned(called), [`main.tease TSV073 ${later("line 1", "b.tease")}`]);
  assert.deepEqual(await failure(called), [message("b.tease")]);
  const through = project("timer async 1 s { punish() }\nwait 2 s\nexit", {
    "lib.tease": 'global function punish { call "main.tease" }',
  });
  assert.deepEqual(warned(through), [
    `lib.tease TSV073 ${later("line 1 of 'main.tease'", "main.tease")}`,
  ]);
  assert.deepEqual(await failure(through), [message("main.tease")]);
  assert.deepEqual(
    warned(project('timer async 1 s { call "rooms/*.tease" }\nexit', { "rooms/a.tease": "end" })),
    [
      "main.tease TSV073 This call runs later, from the timer on line 1, so the compiler cannot tell whether the file it starts is already running then. If it is, the call fails. If that can happen, stop the timer while such a file runs.",
    ],
  );
  // A button's block runs when the button is pressed, and a media block from the media.
  assert.deepEqual(
    warned(
      project('let b = showPermanentButton "Punish" { call "punish.tease" }\nwait 5 s\nexit', {
        "punish.tease": "wait 2 s\nend",
      }),
    ),
    [
      "main.tease TSV073 This call runs later, when the button on line 1 is pressed, so the compiler cannot tell whether 'punish.tease' is already running then. If it is, the call fails. If that can happen, remove the button while 'punish.tease' runs, or put what 'punish.tease' does in a function and write the function's name with '()' instead.",
    ],
  );
  assert.deepEqual(
    warned(
      project(
        'let music = playAudio async "music.mp3" {\n    at 1 s {\n        call "b.tease"\n    }\n}\ncall "b.tease"\nexit',
        { "b.tease": "wait 2 s\nend" },
      ),
    ),
    [
      "main.tease TSV073 This call runs later, from the media on line 1, so the compiler cannot tell whether 'b.tease' is already running then. If it is, the call fails. If that can happen, stop the media while 'b.tease' runs, or put what 'b.tease' does in a function and write the function's name with '()' instead.",
    ],
  );
  // A global function's call of a file whose code calls the function, directly or through another global function:
  // whether the call runs while that file runs depends on the run, by a test or a default here or in a caller.
  const relayed = project('call "rooms/b.tease"\nexit', {
    "rooms/a.tease": "end",
    "rooms/b.tease": "relay()\nend",
    "lib.tease":
      'global function relay { punish() }\nglobal function punish { call "rooms/*.tease" }',
  });
  assert.deepEqual(warned(relayed), [
    "lib.tease TSV073 This call can pick 'rooms/b.tease', which runs global function 'punish', so the compiler cannot tell whether that file is already running when this call picks it. If it is, the call fails. If that can happen, change the pattern so that it does not match 'rooms/b.tease'.",
  ]);
  const guard = (argument: string) =>
    project('visit(false)\nsay "back"\nexit', {
      "b.tease": `visit(${argument})\nsay "b"\nend`,
      "lib.tease":
        'global function visit(alreadyThere: boolean) {\n    if not alreadyThere { call "b.tease" }\n}',
    });
  assert.deepEqual(warned(guard("true")), [
    "lib.tease TSV073 This call starts 'b.tease', which runs global function 'visit', so the compiler cannot tell whether 'b.tease' is already running when the call runs. If it is, the call fails. If that can happen, run 'visit' only from files other than 'b.tease'.",
  ]);
  assert.deepEqual(await said(guard("true"), { warnings: ["TSV073"] }), ["b", "back", "exit"]);
  assert.deepEqual(await failure(guard("false")), [message("b.tease")]);
  const supplied = project('display("provided")\nexit', {
    "lib.tease":
      'global function visit {\n    call "main.tease"\n    return "done"\n}\nglobal function display(text = visit()) { say text }',
  });
  assert.deepEqual(warned(supplied), [
    "lib.tease TSV073 This call starts 'main.tease', which runs global function 'visit', so the compiler cannot tell whether 'main.tease' is already running when the call runs. If it is, the call fails. If that can happen, run 'visit' only from files other than 'main.tease'.",
  ]);
  assert.deepEqual(await said(supplied, { warnings: ["TSV073"] }), ["provided", "exit"]);
  assert.deepEqual(
    warned(
      project("visit()\nexit", {
        "b.tease": "end",
        "lib.tease":
          'global function visit {\n    let rooms = [script("main.tease"), script("b.tease")]\n    call (rooms[1])\n}',
      }),
    ),
    [
      "lib.tease TSV073 This call's file is known only when it runs, so the compiler cannot tell whether it is 'main.tease', which runs global function 'visit'. If it is, and 'main.tease' is running then, the call fails. If that can happen, run 'visit' only from files other than 'main.tease'.",
    ],
  );
  // So does a call of the global function whose run a file's own code decides.
  const visit = 'global function visit {\n    call "main.tease"\n    return "done"\n}';
  for (const [files, outcome] of [
    [
      project('function display(text = visit()) { say text }\ndisplay("provided")\nexit', {
        "lib.tease": visit,
      }),
      ["provided", "exit"],
    ],
    [
      project('global inside = false\nvisit()\nsay "back"\nexit', {
        "b.tease": 'if not inside { visit() }\nsay "b"\nend',
        "lib.tease": 'global function visit {\n    inside = true\n    call "b.tease"\n}',
      }),
      ["b", "back", "exit"],
    ],
    // A block may end the wait before the call of the function.
    [
      project("timer async 1 s { exit }\nwait 2 s\nvisit()\nexit", { "lib.tease": visit }),
      ["exit"],
    ],
  ] as const) {
    assert.deepEqual(
      warned(files).map((line) => line.split(" ", 2).join(" ")),
      ["lib.tease TSV073"],
    );
    assert.deepEqual(await said(files, { warnings: ["TSV073"] }), outcome);
  }
  // A block that calls a file which ends the session may leave first, so the call only warns (#1402).
  assert.deepEqual(
    warned(
      project('timer async 1 s { call "stop.tease" }\nwait 2 s\nvisit()\nexit', {
        "lib.tease": 'global function visit { call "main.tease" }',
        "stop.tease": 'say "stopped", instant\nexit',
      }),
    ).map((line) => line.split(" ", 2).join(" ")),
    ["main.tease TSV073", "lib.tease TSV073"],
  );
  // Where every way through the file runs the global function up to its call of that file, the call fails whenever the
  // file runs, which is an error (#1146).
  for (const [main, lib] of [
    ["visit()\nexit", 'global function visit { call "main.tease" }'],
    [
      'say "start"\nrelay()\nexit',
      'global function relay { visit() }\nglobal function visit { call "main.tease" }',
    ],
  ] as const)
    assert.deepEqual(warned(project(main, { "lib.tease": lib })), [
      "lib.tease TSV072 This call starts 'main.tease', which is already running, because 'main.tease' always runs global function 'visit' up to this call. Run 'visit' only from files other than 'main.tease'.",
    ]);
  // Where the known values rule the running file out, and references name only other files, the call runs.
  assert.deepEqual(
    await said(
      project(
        '---\ntags: punishment: 1\n---\nlet minimum = 3\ncall tagged "punishment" > minimum\nlet next = [script("scene.tease")]\ncall (next[0])\nexit',
        { "scene.tease": '---\ntags: punishment: 4\n---\nsay "scene"\nend' },
      ),
    ),
    ["scene", "scene", "exit"],
  );
});

test("a block runs later, so its end and its call of a file only warn and are checked when they run", async () => {
  const press = (session: GeneratedRuntimeSession): GeneratedEvent[] => {
    const pressed = session.pressPermanentButton(1);
    assert.equal(pressed.outcome.kind, "pressed");
    return [...pressed.events, ...session.run().events];
  };
  // A Skip button of main.tease ends the file that main.tease called, while it waits (#1146). It can only be pressed
  // then, so its end has a call to return to.
  const scene = { "scene.tease": 'say "scene"\nwait 2 s\nsay "never"\nend' };
  const skip = compileProject(
    project('let skip = showPermanentButton "Skip" { end }\ncall "scene.tease"\nexit', scene),
  );
  assert.deepEqual(skip.diagnostics, []);
  const waiting = firstStop(skip.plan!);
  assert.deepEqual(outputs([...waiting.events, ...press(waiting.session)]), ["scene", "exit"]);
  // Once the call has come back, a message's reading time is a wait in main.tease, where no call waits.
  assert.deepEqual(
    compileProject(
      project(
        'let skip = showPermanentButton "Skip" { end }\ncall "scene.tease"\nsay "back"\nexit',
        scene,
      ),
    ).diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.message]),
    [
      [
        "TSV071",
        "This 'end' runs later, when the button on line 1 is pressed, so the compiler cannot tell whether it has a call to return to then. Without one, the 'end' fails. If that can happen, use 'exit' or 'goto' here instead of 'end'.",
      ],
    ],
  );
  // A line may start a timer's block without a wait: one of no length, or a pause of one that is due. A button may then
  // be pressed while the timer's block waits, and its block runs where that one returns to. Each still warns.
  for (const [main, line] of [
    ['timer async 0 s { end }\ncall "scene.tease"\nexit', 1],
    ['let t = timer async 1 s { end }\ncall "scene.tease"\nt.pause()\nexit', 1],
    [
      'let skip = showPermanentButton "Skip" { end }\ntimer async 0 s { let hold = askBoolean "Hold?" }\ncall "scene.tease"\nexit',
      1,
    ],
  ] as const)
    assert.deepEqual(
      compileProject(project(main, scene)).diagnostics.map(
        (diagnostic) => `${diagnostic.code} ${diagnostic.span.start.line + 1}`,
      ),
      [`TSV071 ${line}`],
      main,
    );
  // No block comes in between two other lines (ADR 0016), also not where the script keeps the timer's handle, nor at a
  // line that could act on a handle where no block hangs on one.
  for (const main of [
    'let t = timer async 1 s { end }\ncall "scene.tease"\nexit',
    'let skip = showPermanentButton "Skip" { end }\nsay "ready", instant\nshowCamera\ncall "scene.tease"\nexit',
    'timer async 1 s { end }\nlet data = { remaining: 5 }\ndata.remaining = 3\ncall "scene.tease"\nexit',
  ])
    assert.deepEqual(compileProject(project(main, scene)).diagnostics, [], main);
  assert.deepEqual(
    await said(project('timer async 0 s { end }\ncall "scene.tease"\nexit', scene), {
      warnings: ["TSV071"],
      ending: "failed",
    }),
    ["failure TSR066"],
  );
  // Two copies of a button may stay where the file that shows it starts again while the first stays: one copy may be
  // pressed while the other's block waits, and run where that one's end returns to.
  for (const [main, others] of [
    [
      'call "scene.tease"\ncall "scene.tease"\nexit',
      {
        "scene.tease":
          'let skip = showPermanentButton "Skip", persist: true {\n    say "skipping"\n    end\n}\nwait 2 s\nend',
      },
    ],
    [
      'let skip = showPermanentButton "Skip" {\n    say "skipping"\n    end\n}\ncall "g.tease"\nexit',
      {
        "g.tease": 'let again = askBoolean "Again?"\nif again { call "h.tease" }\nwait 1 s\nend',
        "h.tease": 'call "main.tease"\nend',
      },
    ],
  ] as const)
    assert.deepEqual(
      compileProject(project(main, others))
        .diagnostics.filter((diagnostic) => diagnostic.code === "TSV071")
        .map((diagnostic) => diagnostic.path),
      [Object.keys(others).length === 1 ? "scene.tease" : "main.tease"],
      main,
    );
  // A block created in a block's frame, also by a global function the block calls, belongs to the entry of that block,
  // which may stay after the called file ended, while that block itself ran in the called file. A block's goto to a
  // label goes on in its own entry, here main.tease, where no call waits (#1402).
  for (const [main, others, warned] of [
    [
      'global function spawn {\n    timer async 0 s { end }\n}\ntimer async 1 s {\n    spawn()\n    end\n}\ncall "scene.tease"\nexit',
      { "scene.tease": "wait 5 s\nend" },
      ["main.tease TSV071 2"],
    ],
    [
      'let skip = showPermanentButton "Skip" { goto later }\ncall "scene.tease"\nexit\nlabel later\nsay "later"\nend',
      scene,
      ["main.tease TSV071 6"],
    ],
  ] as const)
    assert.deepEqual(
      compileProject(project(main, others)).diagnostics.map(
        (diagnostic) => `${diagnostic.path} ${diagnostic.code} ${diagnostic.span.start.line + 1}`,
      ),
      warned,
      main,
    );
  // Where that entry was called, the call waits below it as long as the blocks stay, so they are safe (#1402).
  for (const holder of [
    'timer async 1 s {\n    timer async 1 s { end }\n}\ncall "scene.tease"\nend',
    'timer async 1 s {\n    showPermanentButton "Continue" { goto later }\n}\ncall "scene.tease"\nend\nlabel later\nsay "later"\nend',
  ])
    assert.deepEqual(
      compileProject(
        project('call "holder.tease"\nexit', {
          "holder.tease": holder,
          "scene.tease": "wait 5 s\nend",
        }),
      ).diagnostics,
      [],
      holder,
    );
  // This 1 s timer cannot expire before the scene waits.
  assert.deepEqual(
    await said(project('timer async 1 s { end }\ncall "scene.tease"\nexit', scene)),
    ["scene", "exit"],
  );
  // A Replay button that a called file shows calls that file again once main.tease runs. Pressed while the file
  // runs, it would fail, so the call warns.
  const replayed = compileProject(
    project('call "scene.tease"\nwait 2 s\nexit', {
      "scene.tease": 'say "scene"\nsetup()\nend',
      "lib.tease":
        'global function setup {\n    let replay = showPermanentButton "Replay", persist: true { call "scene.tease" }\n}',
    }),
  );
  assert.deepEqual(
    replayed.diagnostics.map((diagnostic) => [diagnostic.path, diagnostic.code]),
    [["lib.tease", "TSV073"]],
  );
  const replay = replayed.plan!;
  // A persistent block, or a media block, may run after the file that started it has returned.
  assert.deepEqual(
    compileProject(
      project('call "scene.tease"\nwait 1 s\nexit', {
        "scene.tease": 'let stop = showPermanentButton "End", persist: true { end }\nend',
      }),
    ).diagnostics.map((diagnostic) => [diagnostic.path, diagnostic.code]),
    [["scene.tease", "TSV071"]],
  );
  const opened = firstStop(replay);
  assert.deepEqual(outputs([...opened.events, ...press(opened.session)]), ["scene", "scene"]);
});

test("a block of a caller runs in the file it called, and behind a block that ends that file", async () => {
  const told = (main: string, others: Record<string, string>): string[] =>
    compileProject(project(main, others)).diagnostics.map(
      ({ path, code, span }) => `${path} ${code} ${span.start.line + 1}`,
    );
  const own = (body: string) => ({ "scene.tease": `timer async 1 s { ${body} }\nwait 9 s\nend` });
  const one = 'timer async 2 s { end }\ncall "scene.tease"\nexit';
  const two = `button()\n${one}\nfunction button {\n    showPermanentButton "Stop" { end }\n}`;
  const visit = {
    "lib.tease": 'global function visit { call "scene.tease" }',
    "scene.tease": "wait 5 s\nvisit()\nend",
  };
  for (const [main, others, expected] of [
    // V30 §27: later expiries queue behind a block that waits. Where that one ends the called file, the next starts where
    // no call waits; where it returns, only a second one does, behind the first.
    [one, own("wait 5 s\n end"), ["main.tease TSV071 1"]],
    [one, own("wait 5 s"), []],
    [one, own("end"), []],
    ['timer async 2 s { say "x"\n end }\ncall "scene.tease"\nexit', own("end"), []],
    [two, own("wait 5 s"), ["main.tease TSV071 2", "main.tease TSV071 6"]],
    [two, own('say "x", instant'), []],
    // It may wait in a function or a file that it calls, or in a block of the code it goes to.
    [
      two,
      { "scene.tease": "timer async 1 s { hold() }\nwait 9 s\nend\nfunction hold { wait 5 s }" },
      ["main.tease TSV071 2", "main.tease TSV071 6"],
    ],
    [
      two,
      { ...own('call "note.tease"'), "note.tease": "wait 5 s\nend" },
      ["main.tease TSV071 2", "main.tease TSV071 6", "scene.tease TSV073 1"],
    ],
    [
      one,
      {
        ...own('goto "next.tease"'),
        "next.tease": "timer async 1 s {\n    wait 5 s\n    end\n}\nwait 9 s\nend",
      },
      ["main.tease TSV071 1"],
    ],
    // A caller's `goto` to a label ends the called file too (V30 §29).
    [
      'timer(duration: 2 s, async: true, persist: true) { end }\nshowPermanentButton "Skip" { goto later }\ncall "scene.tease"\nexit\nlabel later\nexit',
      own("wait 5 s"),
      ["main.tease TSV071 1"],
    ],
    // A media that is waited for runs its own block at its line.
    [
      one,
      {
        "scene.tease":
          'playAudio "a.mp3" {\n    at 1 s {\n        wait 5 s\n        end\n    }\n}\nend',
      },
      ["main.tease TSV071 1"],
    ],
    // Two calls deep, each `end` leaves the next block a file further out: main.tease's runs in the scene, or behind the
    // scene's own.
    [
      one,
      {
        "scene.tease": 'call "deep.tease"\nend',
        "deep.tease": "timer async 1 s {\n    wait 5 s\n    end\n}\nwait 9 s\nend",
      },
      [],
    ],
    [
      one,
      {
        "scene.tease": 'timer async 2 s { end }\ncall "deep.tease"\nend',
        "deep.tease": "timer async 1 s {\n    wait 5 s\n    end\n}\nwait 9 s\nend",
      },
      ["main.tease TSV071 1"],
    ],
    // What outlives a file also stays where only another block leaves that file, not where its own does, but a button may
    // be pressed again.
    [
      'call "scene.tease"\nwait 5 s\nexit',
      { "scene.tease": "timer(duration: 1 s, async: true, persist: true) { end }\nwait 5 s\nexit" },
      [],
    ],
    [
      'call "scene.tease"\nwait 5 s\nexit',
      {
        "scene.tease":
          'timer(duration: 9 s, async: true, persist: true) { end }\ntimer async 1 s { goto "next.tease" }\nwait 5 s\nexit',
        "next.tease": "end",
      },
      ["scene.tease TSV071 1"],
    ],
    [
      'call "scene.tease"\nwait 5 s\nexit',
      { "scene.tease": 'showPermanentButton "Stop", persist: true { end }\nwait 5 s\nexit' },
      ["scene.tease TSV071 1"],
    ],
    // The caller's timer goes with the caller at a `goto`, so the scene's end still fails whenever that way is taken.
    [
      'timer async 1 s { exit }\nif chance(50) { call "scene.tease" } else { goto "scene.tease" }\nexit',
      { "scene.tease": "wait 5 s\nend" },
      ["scene.tease TSV070 2"],
    ],
    // A block that may leave it first, created by a block or due while a file it calls waits, makes that uncertain.
    [
      'if chance(50) { call "scene.tease" } else { goto "scene.tease" }\nexit',
      { "scene.tease": "timer async 1 s {\n    timer async 1 s { exit }\n}\nwait 5 s\nend" },
      ["scene.tease TSV071 5"],
    ],
    [
      'if chance(50) { call "scene.tease" } else { goto "scene.tease" }\nexit',
      {
        "scene.tease": 'timer async 1 s { exit }\ncall "note.tease"\nend',
        "note.tease": "wait 5 s\nend",
      },
      ["scene.tease TSV071 3"],
    ],
    // And one that takes the place of a file the scene called, and then ends the session.
    [
      'if chance(50) { call "scene.tease" } else { goto "scene.tease" }\nexit',
      {
        "scene.tease": 'call "note.tease"\nend',
        "note.tease": 'timer async 1 s { goto "last.tease" }\nwait 5 s\nend',
        "last.tease": "wait 5 s\nexit",
      },
      ["scene.tease TSV071 2"],
    ],
    // It may leave the scene before the scene calls itself, so that call may never run (#9387).
    ['call "scene.tease"\nexit', visit, ["lib.tease TSV072 1"]],
    ['timer async 1 s { exit }\ncall "scene.tease"\nexit', visit, ["lib.tease TSV073 1"]],
    // Also where a block went to the scene. A block that is due then runs before the scene begins, so it takes nothing
    // from what the scene is certain to do.
    [
      'showPermanentButton "Stop", persist: true { exit }\ntimer async 1 s { goto "scene.tease" }\nwait 9 s\nexit',
      visit,
      ["lib.tease TSV073 1"],
    ],
    [
      'timer(duration: 2 s, async: true, persist: true) { end }\ntimer async 1 s {\n    wait 5 s\n    goto "scene.tease"\n}\nwait 9 s\nexit',
      { ...visit, "scene.tease": "visit()\nexit" },
      ["main.tease TSV071 1", "lib.tease TSV072 1"],
    ],
    // A file that nothing starts has no place where the session may stand, and its blocks count all the same.
    [
      "exit",
      { ...visit, "scene.tease": "timer async 1 s { exit }\nwait 5 s\nvisit()\nend" },
      ["lib.tease TSV073 1", "scene.tease TSV065 1"],
    ],
    // A round of a repeating timer queues behind the one before, and copies of one timer behind each other.
    [
      'timer(duration: 2 s, async: true, repeat: true) {\n    wait 5 s\n    end\n}\ncall "scene.tease"\nexit',
      { "scene.tease": "wait 9 s\nend" },
      ["main.tease TSV071 3"],
    ],
    [
      'call "scene.tease"\ncall "scene.tease"\ncall "hold.tease"\nexit',
      {
        "scene.tease": "timer(duration: 9 s, async: true, persist: true) { end }\nend",
        "hold.tease": "timer async 1 s { wait 9 s }\nwait 15 s\nend",
      },
      ["scene.tease TSV071 1"],
    ],
    // A timer of no length does not stay. What a block of a file that ended made goes when it goes to its label.
    [
      'call "scene.tease"\nwait 9 s\nexit',
      { "scene.tease": "timer(duration: 0 s, async: true, persist: true) { end }\nwait 1 s\nend" },
      [],
    ],
    [
      'call "scene.tease"\nwait 9 s\nexit',
      {
        "scene.tease":
          'playAudio async "a.mp3" {\n    at 1 s {\n        timer async 1 s { end }\n        goto later\n    }\n}\nend\nlabel later\nwait 9 s\nexit',
      },
      [],
    ],
    // However often a loop starts a media that stays, the file that its cue goes to always has the scene's call.
    [
      'while chance(50) { call "scene.tease" }\nexit',
      {
        "scene.tease":
          'playAudio async "a.mp3" {\n    at 1 s { goto "last.tease" }\n}\nwait 5 s\nend',
        "last.tease": "end",
      },
      [],
    ],
    // The cues of a media do not come while it loads, so none holds the exit up until the second timer comes.
    [
      'call "scene.tease"\nexit',
      {
        "scene.tease":
          'timer async 1 s {\n    playAudio async "a.mp3" { wait 5 s }\n    timer(duration: 1 s, async: true, persist: true) { end }\n    end\n}\nwait 5 s\nend',
      },
      [],
    ],
    // A timer of no length runs its own block at its line, and lets the caller's in only if it waits.
    [
      'timer async 1 s { exit }\ncall "scene.tease"\nexit',
      { ...visit, "scene.tease": 'timer async 0 s { say "x", instant }\nvisit()\nend' },
      ["lib.tease TSV072 1"],
    ],
    [
      'timer async 1 s { exit }\ncall "scene.tease"\nexit',
      { ...visit, "scene.tease": "timer async 0 s { wait 5 s }\nvisit()\nend" },
      ["lib.tease TSV073 1"],
    ],
  ] as const)
    assert.deepEqual(told(main, others), expected, `${main}\n${JSON.stringify(others)}`);
  // The cues of one point come due together, so the second runs behind the first, which ended the file.
  const cues =
    'playAudio async "a.mp3" {\n    at 1 s { end }\n    at 1 s { end }\n}\nwait 5 s\nend';
  assert.ok(
    told('call "scene.tease"\nexit', { "scene.tease": cues }).includes("scene.tease TSV071 3"),
  );
  // A cue of a media that plays once comes after the earlier ones, but one outside the range that plays never does, and
  // the finish comes with what is at the end (V30 §22).
  const plays = (range: string, blocks: string) => ({
    "scene.tease": `playAudio(file: "a.mp3", async: true${range}) {\n${blocks}\n}\nend`,
  });
  const later = 'call "scene.tease"\nwait 9 s\nexit';
  for (const [others, expected] of [
    [plays("", "    at 1 s { exit }\n    at 5 s { end }"), []],
    [plays(", startAt: 3 s", "    at 1 s { exit }\n    at 5 s { end }"), ["scene.tease TSV071 3"]],
    [plays("", "    at 90 s { exit }\n    finish { end }"), ["scene.tease TSV071 3"]],
  ] as const)
    assert.deepEqual(told(later, others), expected, others["scene.tease"]);
  const both = plays("", "    at 5 s { end }\n    finish { end }")["scene.tease"];
  assert.deepEqual(
    told('call "scene.tease"\nexit', {
      "scene.tease": both.replace("}\nend", "}\nwait 30 s\nend"),
    }),
    ["scene.tease TSV071 3"],
  );
  assert.deepEqual(
    await said(project(later, plays(", startAt: 3 s", "    at 1 s { exit }\n    at 5 s { end }")), {
      warnings: ["TSV071"],
      ending: "failed",
      mediaDurationMs: 60_000,
    }),
    ["failure TSR066"],
  );
  // Cues at one moment run in source order, also where one is written from the start and another from the end: the first
  // leaves the scene, and the second ends main.tease before the third can.
  const beat = project(
    'playAudio async "a.mp3" {\n    at 5 s { goto back }\n    beforeEnd 5 s { end }\n    at 5 s { exit }\n}\ncall "scene.tease"\nexit\nlabel back\nexit',
    { "scene.tease": "wait 12 s\nend" },
  );
  assert.deepEqual(
    compileProject(beat).diagnostics.map(({ code, span }) => [code, span.start.line + 1]),
    [["TSV071", 3]],
  );
  assert.deepEqual(
    await said(beat, { warnings: ["TSV071"], ending: "failed", mediaDurationMs: 10_000 }),
    ["failure TSR066"],
  );
  const end = "\nwait 5 s\nend\nlabel later\nwait 5 s\nend";
  for (const [main, others, expected] of [
    // Once media that was waited for has ended, none of its cues comes any more.
    [
      'call "scene.tease"\nwait 5 s\nexit',
      'playAudio "a.mp3" {\n    at 5 s { end }\n}\nwait 5 s\nend',
      [],
    ],
    // Where the media plays once, the finish comes with what is at the end, not after it.
    [
      'call "scene.tease"\nexit',
      `playAudio async "a.mp3" {\n    beforeEnd 0 s { end }\n    at 5 s { goto later }\n    finish { exit }\n}${end}`,
      [],
    ],
    // Behind the Stop that ends the scene, a second cue waits where no call does, and Stop may be pressed again.
    [
      'showPermanentButton "Stop" { end }\ncall "scene.tease"\nexit',
      'playAudio async "a.mp3" {\n    at 1 s { wait 5 s }\n    at 2 s { wait 5 s }\n}\nwait 30 s\nend',
      ["main.tease TSV071 1"],
    ],
  ] as const)
    assert.deepEqual(told(main, { "scene.tease": others }), expected, others);
  // A repeat duration may end in the middle of a pass: the finish comes then, and what is at the end does not. A count
  // ends with a pass.
  const repeated = (repeat: string) =>
    `playAudio(file: "a.mp3", async: true, repeat: ${repeat}) {\n    beforeEnd 0 s { exit }\n    finish { end }\n}\nwait 25 s\nexit`;
  assert.deepEqual(told(repeated("2 times"), {}), []);
  assert.deepEqual(
    await said(project(repeated("5 s")), {
      warnings: ["TSV071"],
      ending: "failed",
      mediaDurationMs: 10_000,
    }),
    ["failure TSR066"],
  );
  // A block that waits behind another may never start, so what it would do prevents nothing (V30 §22, §27).
  for (const [main, line] of [
    [
      'let music = playAudio(file: "a.mp3", async: true) {\n    at 2 s {\n        music.stop()\n        timer async 1 s { end }\n    }\n    at 2 s { exit }\n}',
      4,
    ],
    [
      "timer async 2 s {\n    let bell = timer async 0 s { exit }\n    bell.stop()\n    timer async 1 s { end }\n}",
      4,
    ],
    // The block that stops it does nothing else.
    [
      'timer async 2 s {\n    let bell = timer async 9 s { say "x", instant }\n    timer async 0 s { bell.stop() }\n    bell = timer async 0 s { exit }\n    timer async 1 s { end }\n}',
      5,
    ],
    // A handle also stops media that has ended, and a new image a video that plays another pass.
    [
      'let music = playAudio(file: "a.mp3", async: true) {\n    beforeEnd 0 s {\n        music.stop()\n        timer async 1 s { end }\n    }\n    beforeEnd 0 s { exit }\n}',
      4,
    ],
    [
      'playVideo(file: "a.mp4", async: true, repeat: 2 times) {\n    beforeEnd 0 s {\n        showImage "a.png"\n        timer async 1 s { end }\n    }\n    beforeEnd 0 s { exit }\n}',
      4,
    ],
  ] as const) {
    const stopped = `${main}\nwait 30 s\nexit`;
    assert.deepEqual(told(stopped, {}), [`main.tease TSV071 ${line}`], stopped);
    assert.deepEqual(
      await said(project(stopped), {
        warnings: ["TSV071"],
        ending: "failed",
        mediaDurationMs: 10_000,
      }),
      ["failure TSR066"],
    );
  }
  // No line withdraws the second cue here, but the playback may fail while the first one waits.
  assert.deepEqual(
    told(
      'playAudio(file: "a.mp3", async: true) {\n    at 2 s {\n        wait 20 s\n        timer async 1 s { end }\n    }\n    at 2 s { exit }\n}\nwait 60 s\nexit',
      {},
    ),
    ["main.tease TSV071 4"],
  );
  // A block that is due starts at once where none runs. Without a handle, nothing withdraws the block of a timer that
  // persists, or of media that has ended.
  for (const main of [
    "let bell = timer async 0 s { exit }\ntimer async 1 s { end }\nwait 9 s\nexit",
    // A control as a statement of its own leaves the project to the walk.
    'let bell = timer async 9 s { say "x", instant }\nbell.pause()\ntimer async 0 s { exit }\ntimer async 1 s { end }\nwait 9 s\nexit',
    "timer async 1 s {\n    timer(duration: 0 s, async: true, persist: true) { exit }\n    timer(duration: 2 s, async: true, persist: true) { end }\n    goto later\n}\nwait 20 s\nexit\nlabel later\nwait 10 s\nexit",
    'playVideo(file: "a.mp4", async: true) {\n    beforeEnd 0 s {\n        showImage "a.png"\n        timer async 1 s { end }\n    }\n    beforeEnd 0 s { exit }\n}\nwait 25 s\nexit',
    // The label stands after the timer that plays the sound, so the sound plays once.
    'timer async 1 s {\n    playAudio async "a.mp3" { at 1 s { goto later } }\n}\ntimer async 0 s { exit }\ntimer async 1 s { end }\nwait 9 s\nlabel later\nexit',
  ]) {
    assert.deepEqual(told(main, {}), [], main);
    assert.deepEqual(await said(project(main), { mediaDurationMs: 10_000 }), ["exit"], main);
  }
  // The walk leaves a project to the estimate where a control stands inside another statement, or where one line may
  // play twice, since the first copy goes on while the second loads (#9404).
  const inside =
    'timer async 1 s { end }\nlet bell = timer(duration: 1 s, async: true, persist: true) { end }\ncall "scene.tease"\ntimer(duration: 9 s, async: true, label: "${bell.pause() == null}")\nexit';
  const hold = { "scene.tease": "wait 5 s\nend" };
  assert.ok(told(inside, hold).includes("main.tease TSV071 2"));
  assert.deepEqual(
    await said(project(inside, hold), { warnings: ["TSV071", "TSV071"], ending: "failed" }),
    ["failure TSR066"],
  );
  const track = 'playAudio(file: "a.mp3", async: true, repeat: 2 times) { at 0 s { end } }';
  for (const [main, line] of [
    [`start()\nstart()\nexit\nfunction start {\n    ${track}\n}`, 5],
    [`while chance(50) {\n    ${track}\n}\nexit`, 2],
    [`label again\n${track}\nif chance(50) { goto again }\nexit`, 2],
    [`timer async 5 s { goto again }\nlabel again\n${track}\nexit`, 3],
  ] as const)
    assert.ok(told(main, {}).includes(`main.tease TSV071 ${line}`), main);
  // With more blocks than are worth following in each order, the check still finds the one that fails.
  const many = Array.from(
    { length: 30 },
    (_, n) => `timer async ${n + 1} s {\n    wait 5 s\n    end\n}`,
  );
  assert.deepEqual(
    told(`${one.replace("async 2 s", "async 99 s")}`, {
      "scene.tease": `${many.join("\n")}\nwait 200 s\nend`,
    }),
    ["main.tease TSV071 1"],
  );
  assert.deepEqual(
    await said(project(one, own("wait 5 s\n end")), { warnings: ["TSV071"], ending: "failed" }),
    ["failure TSR066"],
  );
  assert.deepEqual(
    await said(project('timer async 1 s { exit }\ncall "scene.tease"\nexit', visit), {
      warnings: ["TSV073"],
    }),
    ["exit"],
  );
});

test("a file target names no label, and a global function goes to no label of its file", async () => {
  const diagnostics = (main: string, others: Record<string, string> = {}): [string, string][] =>
    compileProject(project(main, others)).diagnostics.map((diagnostic) => [
      diagnostic.code,
      diagnostic.message,
    ]);
  const rooms = { "rooms/hall.tease": "label start\nexit", "rooms/yard.tease": "exit" };
  for (const [main, message] of [
    [
      'goto "rooms/hall.tease" start',
      `A 'goto' to 'rooms/hall.tease' starts it at its top, so it cannot go to label 'start'. Write 'goto "rooms/hall.tease"', or put the part after 'start' in a file of its own and 'goto' that file.`,
    ],
    [
      'if false { call "rooms/hall.tease" start }\nexit',
      "A call starts 'rooms/hall.tease' at its top, so it cannot go to label 'start'. Put the part after 'start' in a file of its own and call that file, or in a global function.",
    ],
    [
      'goto "rooms/*.tease" start',
      "A 'goto' starts the file it picks at its top, so it cannot go to label 'start'. Put the part after 'start' in a file of its own and 'goto' that file.",
    ],
    [
      'let next = script("rooms/hall.tease", label: "start")\ngoto (next)',
      "A file is always entered at its top, so 'script(...)' takes no 'label:'. Put the part after 'start' in a file of its own and name that file in 'script(...)'.",
    ],
    [
      'let name = "start"\ncall script("rooms/hall.tease", label: name)\nexit',
      "A file is always entered at its top, so 'script(...)' takes no 'label:'. Put the part after the label in a file of its own and name that file in 'script(...)'.",
    ],
  ] as const)
    assert.deepEqual(diagnostics(main, rooms), [["TSV057", message]], main);
  // Whether or not anything calls the function.
  for (const main of ["exit", "skip()\nexit"])
    assert.deepEqual(
      diagnostics(main, { "lib.tease": "label later\nexit\nglobal function skip { goto later }" }),
      [
        [
          "TSV051",
          "A global function can run in any file, so it cannot go to label 'later' of 'lib.tease'. A 'goto' to a file starts it at the top and does not come back. For work that comes back, call a global function that returns.",
        ],
      ],
      main,
    );
  // A file of its own, which it starts at the top.
  assert.deepEqual(
    await said(
      project("skip()\nexit", {
        "lib.tease": 'global function skip { goto "later.tease" }',
        "later.tease": 'say "later"\nexit',
      }),
    ),
    ["later", "exit"],
  );
});

test("an end with no call to return to is an error where code that runs without one always leads to it", async () => {
  const diagnostics = (
    main: string,
    others: Record<string, string> = {},
  ): [string, string, string][] =>
    compileProject(project(main, others)).diagnostics.map((diagnostic) => [
      diagnostic.path,
      diagnostic.code,
      diagnostic.message,
    ]);
  assert.deepEqual(diagnostics('let stop = askBoolean "Stop?"\nif stop { end }\nexit'), [
    [
      "main.tease",
      "TSV070",
      "This 'end' has no call to return to, because the session starts in 'main.tease' without one. Use 'exit' to finish the session, or 'goto' to continue in another file.",
    ],
  ]);
  const scene = { "scene.tease": 'say "scene"\nend' };
  const noCall = (line: number) =>
    `This 'end' has no call to return to when the 'goto' on line ${line} of 'main.tease' leads here. Write 'call' instead of 'goto' there to come back after it, or use 'exit' or 'goto' here instead of 'end'.`;
  const leave = { "scene.tease": "leave()\nexit\nfunction leave { end }" };
  // Also in a function that the file calls, and where a test that the compiler does not read keeps the goto from
  // running: the goto fails whenever it runs.
  for (const [main, others, line] of [
    ['say "start"\ngoto "scene.tease"', scene, 2],
    ['say "start"\ngoto "scene.tease"', leave, 2],
    ['let n = 1\nif n == 1 { exit }\ngoto "scene.tease"', scene, 3],
    // Also when another way calls the file, where the code after the goto always goes on to the end: through
    // branches that meet again, a call of a file that comes back, and a call of a function that ends the file.
    [
      'let pick = askBoolean "Call it?"\nif pick { call "scene.tease" } else { goto "scene.tease" }\nexit',
      scene,
      2,
    ],
    [
      'call "scene.tease"\ngoto "scene.tease"',
      {
        "scene.tease":
          'call "intro.tease"\nif askBoolean "Ready?" { say "yes" } else { say "no" }\nend',
        "intro.tease": 'say "intro"\nend',
      },
      2,
    ],
    ['call "scene.tease"\ngoto "scene.tease"', leave, 2],
    // And past a timer whose block would leave first, as no line before the end lets it in (ADR 0016).
    [
      'call "scene.tease"\ngoto "scene.tease"',
      { "scene.tease": 'timer async 1 s { exit }\nsay "scene", instant\nend' },
      2,
    ],
  ] as const) {
    const found = diagnostics(main, others).filter(([, code]) => code === "TSV070");
    assert.deepEqual(
      found.map(([path, code]) => [path, code]),
      [["scene.tease", "TSV070"]],
      main,
    );
    assert.equal(found[0]![2], noCall(line));
  }
  // A script(...) of a path written out names its file, like a file target.
  assert.deepEqual(
    diagnostics('goto script("scene.tease")', scene).map(([path, code]) => [path, code]),
    [["scene.tease", "TSV070"]],
  );
  // A tagged pick may start only the files whose tags it may match, by its tag tests and literal tag lists, so the
  // scene never runs.
  const tagged = (tags: string, source: string) => `---\ntags: "${tags}"\n---\n${source}`;
  for (const pick of [
    'goto tagged "finale"',
    'goto tagged all: ["finale"]',
    'goto tagged none: ["scene"]',
  ])
    assert.deepEqual(
      diagnostics(pick, {
        "finale.tease": tagged("finale", "exit"),
        "scene.tease": tagged("scene", "end"),
      }),
      [["scene.tease", "TSV065", unstarted("scene.tease")]],
      pick,
    );
  // A goto keeps the call that waits for the file it leaves.
  assert.deepEqual(
    await said(
      project('call "a.tease"\nsay "back"\nexit', {
        "a.tease": 'goto "b.tease"',
        "b.tease": 'say "b"\nend',
      }),
    ),
    ["b", "back", "exit"],
  );
  // A computed target hides the way: a warning, and the end fails if no call waits when it runs.
  const others = { "scene.tease": 'say "scene"\nend', "done.tease": "exit" };
  const files = project(
    'let rooms = [script("scene.tease"), script("done.tease")]\ngoto (rooms[0])',
    others,
  );
  const compiled = compileProject(files);
  assert.deepEqual(
    compiled.diagnostics.map((diagnostic) => [
      diagnostic.path,
      diagnostic.code,
      diagnostic.message,
    ]),
    [
      [
        "scene.tease",
        "TSV071",
        "The 'goto' on line 2 of 'main.tease' picks its file when it runs, so the compiler cannot tell whether this 'end' has a call to return to then. Without one, the 'end' fails. If that 'goto' can lead here, write 'call' instead of 'goto' there, or use 'exit' or 'goto' here instead of 'end'.",
      ],
    ],
  );
  const plan = compiled.plan!;
  const ended = firstStop(plan).events;
  assert.deepEqual(outputs(ended), ["scene", "failure TSR066"]);
  assert.deepEqual(
    ended.flatMap((event) => (event.kind === "runtimeFailure" ? [event.message] : [])),
    [
      "This 'end' has no call to return to, because no file called this one. Start this file with 'call' where it should come back, or use 'exit' where the session should finish.",
    ],
  );
  // Also where the references of the project can name only one file: whether a way through the reference reaches the
  // end with no call waiting depends on the run, here on a global that the end's file tests (#1015).
  assert.deepEqual(
    await said(
      project(
        'global cameByCall = false\nlet next = script("room.tease")\ncameByCall = true\ncall (next)\ncameByCall = false\ngoto (next)',
        { "room.tease": 'say "room"\nif not cameByCall { exit }\nend' },
      ),
      { warnings: ["TSV071"] },
    ),
    ["room", "room", "exit"],
  );
  // The same with the file written out: after the goto, the code before the end may leave first, here when the test of
  // the global fails, so the end may never fail. The compiler does not read such a test, so it warns.
  const cameByCall =
    'global cameByCall = false\ncameByCall = true\ncall "room.tease"\ncameByCall = false\ngoto "room.tease"';
  const room = { "room.tease": 'say "room"\nif not cameByCall { exit }\nend' };
  assert.deepEqual(diagnostics(cameByCall, room), [
    [
      "room.tease",
      "TSV071",
      "This 'end' has no call to return to when the 'goto' on line 5 of 'main.tease' leads here, but the compiler cannot tell whether the script reaches it then. If it does, the 'end' fails. If that can happen, write 'call' instead of 'goto' there, or use 'exit' or 'goto' here instead of 'end'.",
    ],
  ]);
  // Also where a function or a called file leaves first.
  for (const others of [
    room,
    {
      "room.tease": 'say "room"\ncheck()\nend\nfunction check {\n    if not cameByCall { exit }\n}',
    },
    {
      "room.tease": 'say "room"\ncall "check.tease"\nend',
      "check.tease": "if not cameByCall { exit }\nend",
    },
  ])
    assert.deepEqual(await said(project(cameByCall, others), { warnings: ["TSV071"] }), [
      "room",
      "room",
      "exit",
    ]);
  // Also a block that calls a file which ends the session (#1402).
  assert.deepEqual(
    await said(
      project('global byCall = true\ncall "room.tease"\nbyCall = false\ngoto "room.tease"', {
        "room.tease":
          'if not byCall {\n    timer async 1 s { call "stop.tease" }\n}\nwait 2 s\nend',
        "stop.tease": 'say "stopped", instant\nexit',
      }),
      { warnings: ["TSV073", "TSV071"] },
    ),
    ["stopped", "exit"],
  );
  // A block may run while the code waits and leave first: here a timer that the goto does not stop.
  assert.deepEqual(
    await said(
      project(
        'call "room.tease"\nlet t = timer(duration: 1 s, async: true, persist: true) { exit }\ngoto "room.tease"',
        { "room.tease": 'say "room"\nwait 2 s\nend' },
      ),
      { warnings: ["TSV071"] },
    ),
    ["room", "room", "exit"],
  );
});

test("a computed target may start only the files that a reference of the project may name", async () => {
  const warnings = (files: ProjectSourceFile[], options: CompileOptions = {}): string[] =>
    compileProject(files, options).diagnostics.map(
      (diagnostic) => `${diagnostic.path} ${diagnostic.code}`,
    );
  // V30 §29: the called files' ends have a call waiting, and the reference names rooms/hall.tease only.
  const called = {
    "a.tease": 'say "a"\nend',
    "b.tease": 'say "b"\nend',
    "c.tease": 'say "c"\nend',
    "rooms/hall.tease": 'say "hall"\nexit',
  };
  const example = project(
    'call "a.tease"\ncall "b.tease"\ncall "c.tease"\nlet next = script("rooms/hall.tease")\ngoto (next)',
    called,
  );
  assert.deepEqual(warnings(example), []);
  assert.deepEqual(await said(example), ["a", "b", "c", "hall", "exit"]);
  // A text with ${...} names the files its texts allow; a load of a number gives no reference. Nothing starts the
  // other files.
  assert.deepEqual(
    warnings(
      project(
        'call "a.tease"\nlet room = load "room", default: "hall"\ngoto script("rooms/${room}.tease")',
        called,
      ),
    ),
    ["b.tease TSV065", "c.tease TSV065"],
  );
  // ADR 0023: a pool of findScripts(...) names the files it may list; one of them that ends still warns.
  const tagged = (tags: string, source: string) => `---\ntags: ${tags}\n---\n${source}`;
  const pool = {
    "scene.tease": 'say "scene"\nend',
    "modules/strict.tease": tagged("punishment: 5", 'say "strict"\nexit'),
    "modules/soft.tease": tagged("punishment: 1", 'say "soft"\nend'),
    "modules/corner.tease": tagged("punishment: 4", 'say "corner"\nend'),
    "fallback.tease": 'say "none"\nexit',
  };
  assert.deepEqual(
    warnings(
      project(
        [
          'call "scene.tease"',
          'let pool = findScripts(from: "modules/*.tease", where: "punishment" > 3)',
          'if pool.length > 0 { goto (pool.random) } else { goto "fallback.tease" }',
        ].join("\n"),
        pool,
      ),
    ),
    ["modules/corner.tease TSV071", "modules/soft.tease TSV065"],
  );
  // A reference that a load may give, which an earlier session may have saved, or a host value, may name any file.
  for (const [main, options, own] of [
    [
      'call "a.tease"\nlet next = load "next", default: script("rooms/hall.tease")\ngoto (next)',
      {},
      [],
    ],
    ['call "a.tease"\ngoto (host)', { globals: ["host"] }, ["main.tease TSV078"]],
  ] as const)
    assert.deepEqual(
      warnings(project(main, called), options),
      [...own, "a.tease TSV071", "b.tease TSV071", "c.tease TSV071"],
      main,
    );
  // Only where the target reads one (#1146): a host value that it does not read leaves it to the file it names.
  assert.deepEqual(
    warnings(
      project('call "a.tease"\nlet next = script("rooms/hall.tease")\ngoto (next)', called),
      { globals: ["host"] },
    ),
    ["b.tease TSV065", "c.tease TSV065"],
  );
});

test("an object that a load gives may hold a reference to any file", async () => {
  // A saved object holds a reference in a property that the reader's type does not list.
  const scene = { "scene.tease": 'say "scene"\nend' };
  const writer = compiled(project('save { next: script("scene.tease") } as "data"\nexit', scene), [
    "scene.tease",
  ]);
  const { scriptStorage } = firstStop(writer).session.inspectState().state;
  const reader = project(
    'let data: object = load "data", default: {}\nif data.next is script { goto (data.next) }\nexit',
    scene,
  );
  assert.deepEqual(await said(reader, { scriptStorage, warnings: ["TSV071"], ending: "failed" }), [
    "scene",
    "failure TSR066",
  ]);
  // Only where the target reads it (#1146): such a load elsewhere, also of an object in a list or of an object whose
  // type lists other properties, leaves a target that reads none to the files it names.
  for (const load of [
    'let items: object[] = load "items", default: []',
    'let data = load "data", default: { count: 0 }',
  ])
    assert.deepEqual(
      compileProject(
        project(`${load}\ncall "scene.tease"\nlet next = script("done.tease")\ngoto (next)`, {
          ...scene,
          "done.tease": "exit",
        }),
      ).diagnostics.map((diagnostic) => `${diagnostic.path} ${diagnostic.code}`),
      [],
      load,
    );
});
