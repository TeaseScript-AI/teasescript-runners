import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import { parse } from "../../../src/parser.js";
import type {
  GeneratedEvent,
  GeneratedRuntimeSession,
} from "../../../src/runtime/chain/session.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { freshPlay, playContinued, playValid } from "../../helpers/runtime/emitted-play.js";
import { Session } from "./media-session.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const warnings = (events: readonly GeneratedEvent[]) =>
  events.flatMap((event) => (event.kind === "developerWarning" ? [event.code] : []));

const cameraView = (session: GeneratedRuntimeSession) => session.inspectState().state.cameraView;

/**
 * `lines` run to a wait of 1 ms before their exit, which hides the camera: the play then. Compiled with the `warnings`
 * V30 gives a camera view's property, known only when the script runs.
 */
function beforeExit(lines: readonly string[], warnings: readonly string[] = []) {
  const played = playValid([...lines, "wait 1 ms", "exit"].join("\n"), { warnings });
  assert.equal(played.session.view().foregroundAction?.kind, "delay");
  return played;
}

function codes(source: string): string[] {
  return compileSource(source)
    .diagnostics.filter((diagnostic) => diagnostic.severity === "error")
    .map((diagnostic) => diagnostic.code);
}

test("showCamera shows the camera view, its handle moves it, and hideCamera and exit hide it", () => {
  assert.deepEqual(cameraView(beforeExit(["showCamera"]).session), {
    placement: "window",
    shown: true,
  });
  const moved = beforeExit(
    [
      "let view = showCamera stage",
      'say "${view.placement}", instant',
      'view.placement = "window"',
      'say "${view.placement}", instant',
      "say view, instant",
    ],
    ["TSV043"],
  );
  assert.deepEqual(moved.said, ["stage", "window", "<camera window>"]);
  assert.deepEqual(cameraView(moved.session), { placement: "window", shown: true });
  // A second showCamera moves the one view of the camera instead of opening another.
  assert.deepEqual(cameraView(beforeExit(["showCamera", "showCamera stage"]).session), {
    placement: "stage",
    shown: true,
  });
  assert.deepEqual(cameraView(beforeExit(["showCamera", "hideCamera"]).session), {
    placement: "window",
    shown: false,
  });
  const ended = playValid("showCamera stage\nexit");
  assert.equal(ended.status, "halted");
  assert.deepEqual(cameraView(ended.session), { placement: "stage", shown: false });
});

test("a hidden camera view keeps its placement readable, and moving it only warns", () => {
  const hidden = playValid(
    [
      "let view = showCamera stage",
      "hideCamera",
      'view.placement = "window"',
      'say "${view.placement}", instant',
      "say view, instant",
      "showCamera",
      'say "${view.placement}", instant',
      "exit",
    ].join("\n"),
    { warnings: ["TSV043"] },
  );
  assert.equal(hidden.status, "halted");
  assert.deepEqual(warnings(hidden.events), ["TSW010"]);
  // showCamera shows the camera's view again, so the earlier handle sees it.
  assert.deepEqual(hidden.said, ["stage", "<camera, hidden>", "window"]);
});

test("camera views outlive the function that showed them and leave the Stage image and photos alone", async () => {
  const result = beforeExit(
    [
      "function lookAtMe {",
      "    return showCamera stage",
      "}",
      "let view = lookAtMe()",
      'showImage "images/room.jpg"',
      "hideImage",
      'view.placement = "window"',
    ],
    ["TSV043"],
  );
  assert.deepEqual(cameraView(result.session), { placement: "window", shown: true });
  // takePhoto() waits for the Playroom and changes nothing on screen.
  const { session } = await freshPlay("showCamera stage\nlet photo = takePhoto()\nwait 1 ms\nexit");
  session.run();
  const capture = session.view().foregroundAction;
  assert.equal(capture?.kind, "capture");
  const answered = session.completeAction({
    actionId: capture.actionId,
    actionKind: "capture",
    payload: { kind: "unavailable", reason: "denied" },
  });
  assert.equal(answered.outcome.kind, "completed", "the unavailable answer settles the capture");
  session.run();
  assert.equal(session.view().foregroundAction?.kind, "delay", "the script goes on to its exit");
  assert.deepEqual(cameraView(session), { placement: "stage", shown: true });
});

test("showCamera, hideCamera, and a placement write wait for the previous message's pacing", async () => {
  for (const [source, before, warnings] of [
    ['say "Look at me."\nshowCamera\nexit', null, []],
    ['showCamera\nsay "Hidden soon."\nhideCamera\nexit', { placement: "window", shown: true }, []],
    [
      'let view = showCamera\nsay "Over the Stage."\nview.placement = "stage"\nexit',
      { placement: "window", shown: true },
      ["TSV043"],
    ],
  ] as const) {
    const paced = await Session.of(source, { pacing: true, warnings });
    assert.equal(paced.state().foregroundAction?.kind, "chatPacingGate", source);
    assert.deepEqual(paced.state().cameraView, before, source);
  }
});

test("camera view state survives a save at every stop", async () => {
  await playContinued(
    [
      "let view = showCamera stage",
      'say "On the Stage.", instant',
      "wait 1 s",
      'view.placement = "window"',
      'say "In the window."',
      "hideCamera",
      "wait 1 s",
      "exit",
    ].join("\n"),
    { warnings: ["TSV043"] },
  );
});

test("the compiler and runtime reject what a camera view cannot do", () => {
  for (const [source, code] of [
    ['let view = showCamera\nview.placement = "nowhere"\nexit', "TSV059"],
    ['let view = showCamera\nview.placement += "stage"\nexit', "TSV059"],
    ["let view = showCamera\nview.size = 1\nexit", "TSV059"],
    ['let view = showCamera\nsay "${view.size}"\nexit', "TSV059"],
    ["let view = showCamera\nview.hide()\nexit", "TSV059"],
    ['save showCamera as "view"\nexit', "TSV043"],
    ["function f(view = showCamera) {\n    return view\n}\nexit", "TSV032"],
    ["global view = showCamera\nexit", "TSV055"],
    ["let showCamera = 1\nexit", "TSV001"],
    ["hideCamera(1)\nexit", "TSP035"],
    ["showCamera(1)\nexit", "TSP035"],
  ] as const) {
    const found = codes(source);
    assert.ok(found.includes(code), `${source}: ${found.join(", ")}`);
  }
  // Adding a number, or subtracting, is the operation's type error alone.
  for (const change of ["+= 5", '-= "stage"'])
    assert.deepEqual(codes(`let view = showCamera\nview.placement ${change}\nexit`), ["TSV041"]);
  // The compiler follows the handle's type through aliases, function results, and collections.
  for (const source of [
    'let view = showCamera\nlet alias = view\nalias.placement = "nowhere"\nexit',
    'function show {\n    return showCamera\n}\nshow().placement = "nowhere"\nexit',
    'let views = [showCamera]\nviews[0].placement = "nowhere"\nexit',
  ])
    assert.deepEqual(codes(source), ["TSV059"], source);
  const computed = playValid(
    'let view = showCamera\nlet where = "nowhere"\nview.placement = where\nexit',
  );
  assert.equal(computed.failure?.code, "TSV059");
  assert.deepEqual(cameraView(computed.session), { placement: "window", shown: true });
});

test("plan validation refuses a malformed camera view", () => {
  const plan = compileValidPlan("let view = showCamera stage\nwait 5 s\nexit");
  const forged = JSON.parse(JSON.stringify(plan));
  const instruction = forged.instructions.find(
    (candidate: { kind: string }) => candidate.kind === "showCamera",
  );
  instruction.placement = "floor";
  assert.equal(validateInstructionPlan(forged).valid, false);
});

test("a camera command inside a loop lets a waiting block change what the loop narrowed", () => {
  // The command waits for pacing, so the timer may change v before the loop tests it again: V30 §13's warning.
  for (const command of ["showCamera", "hideCamera"]) {
    const source = [
      "let v: integer | string = 1",
      'timer async hidden 1 s {\n    v = "text"\n}',
      'say "Waiting.", 2 s',
      "if v is integer {",
      "    while v < 3 {",
      `        ${command}`,
      "    }",
      "}",
      "exit",
    ].join("\n");
    assert.deepEqual(
      compileSource(source).diagnostics.map(({ severity, code }) => `${severity} ${code}`),
      ["warning TSV043"],
      command,
    );
  }
});

test("showCamera may start the line after a colon, and a broken call keeps the closing brace", () => {
  assert.deepEqual(codes("let obj = { view:\n    showCamera\n}\nexit"), []);
  const broken = parse('if true { showCamera( }\nsay "after"\nexit');
  assert.deepEqual(
    broken.diagnostics.map((diagnostic) => diagnostic.code),
    ["TSP035"],
  );
  assert.equal(broken.program.statements.length, 3);
  // A brace opened inside the rejected group closes there, so the block keeps its statements.
  const argument = parse(
    'if true { hideImage({ a: 1 })\n    say "inside", instant\n}\nsay "after", instant\nexit',
  );
  assert.deepEqual(
    argument.diagnostics.map((diagnostic) => diagnostic.code),
    ["TSP035"],
  );
  assert.equal(argument.program.statements.length, 3);
  // showCamera still ends a speaker declaration that misses its closing brace.
  const speaker = parse('speaker person {\n    name: "Person"\nshowCamera\nsay "after"\nexit');
  assert.deepEqual(
    speaker.diagnostics.map((diagnostic) => diagnostic.code),
    ["TSP007"],
  );
});

test("a mix with a camera view never suggests a type that cannot be written", () => {
  // (V30 §13: a camera view has no type name, so no union holding one can be written)
  for (const [source, message] of [
    [
      "let view = showCamera\nlet mixed = [view, 1]\nexit",
      "This list mixes a camera view and a whole number (integer). A list holds one type. Use values of one type in it.",
    ],
    [
      "let view = showCamera\nlet views = [view]\nlet more = views + [1]\nexit",
      "'+' would mix a camera view and a whole number (integer). A list holds one type. Use values of one type in both lists.",
    ],
    [
      "let view = showCamera\nlet views = set[view]\nlet more = views.union(set[1])\nexit",
      "union() would mix a camera view and a whole number (integer). A set holds one type. Use values of one type in both collections.",
    ],
  ] as const)
    assert.deepEqual(
      compileSource(source).diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.message]),
      [["TSV044", message]],
      source,
    );
});
