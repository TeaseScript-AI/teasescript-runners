import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import baseTest from "node:test";

import { normalizeColor } from "../../../src/color.js";
import { compileProject } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import { createFreshGeneratedSession } from "../../../src/runtime/chain/session.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";
import {
  RUN,
  answer,
  eventsAt,
  played,
  started,
  submitted,
} from "../interaction/interaction-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A message colour that exists only at run time and is no CSS colour falls back with developer warning TSW021 (#423).

const BODY = (name: string, shown: string) =>
  `A message's ${name} must be a CSS colour, such as "#336699", not ${shown}. This message shows its next default ${name} instead.`;
const SEE_THROUGH = (name: string, shown: string) =>
  `A message's ${name} must be opaque, not ${shown}, which is see-through. Use an opaque colour, such as "#336699". This message shows its next default ${name} instead.`;
const TAG = (written: string, name: string) =>
  `'${written}' does not name a CSS colour. Use a CSS colour, as in '[${name}=#336699]'. Its text shows the colour around it instead.`;
const GUIDE = 'speaker guide { displayName: "Guide" }\nlet c = load "c", default: "blu"\n';
const BAD_NAME = `${GUIDE}guide.color = c\n`;
/** A `say` event as `play` lists it: its colour, its background and its speaker's name colour. */
const SAY = (
  color: string | null = null,
  background: string | null = null,
  name: string | null = null,
) => `say ${color} ${background} ${name}`;

interface Play {
  /** The `TSW021` messages. */
  readonly warned: readonly string[];
  /** Each `say` event's colours (`SAY`), each requested action's kind and each changed text, in order. */
  readonly published: readonly string[];
  /** Each `say` event's visible text. */
  readonly texts: readonly string[];
  /** The failure's code, or `null`. */
  readonly failed: string | null;
}

/**
 * A play of `source`, or of a project's files, on generated code, run for 20 operations at most: until it ends, or
 * while it waits for input nobody gives.
 */
async function play(
  source: string | readonly { readonly path: string; readonly source: string }[],
): Promise<Play> {
  let plan;
  if (typeof source === "string") plan = compileValidPlan(source);
  else {
    const compiled = compileProject(source);
    assert.deepEqual(compiled.diagnostics, []);
    plan = compiled.plan!;
  }
  const session = createFreshGeneratedSession(await loadPlay(plan, generateJavaScript(plan)), {
    seed: 7,
  });
  const warned: string[] = [];
  const published: string[] = [];
  const texts: string[] = [];
  for (let operation = 0; operation < 20 && !session.ended(); operation += 1)
    for (const event of session.run().events)
      if (event.kind === "developerWarning" && event.code === "TSW021") warned.push(event.message);
      else if (event.kind === "actionRequested") published.push(`request ${event.action.kind}`);
      else if (event.kind === "messageUpdated") published.push(`update ${event.text}`);
      else if (event.kind === "say") {
        const { color, background } = event.presentation;
        published.push(`say ${color} ${background} ${event.speaker?.color ?? null}`);
        texts.push(event.text);
      }
  return { warned, published, texts, failed: session.view().failure?.code ?? null };
}

test("a run-time message colour that is no CSS colour falls back with a TSW021 for each rejection", async () => {
  for (const [what, source, warned, published] of [
    [
      "the issue's script",
      'let c = load "c", default: "blu"\nsay bubble(color: c) "Hello", instant\nexit',
      [BODY("color", '"blu"')],
      [SAY()],
    ],
    [
      "a malformed default a well-formed run-time colour shadows",
      `${GUIDE}let ok = load "ok", default: "#336699"\nguide.bubble = { color: c }\nsay as guide bubble(color: ok) "Hi", instant\nexit`,
      [],
      [SAY(normalizeColor("#336699"))],
    ],
    [
      "a see-through background",
      'let c = load "c", default: "rgb(255 0 0 / 0.5)"\nsay bubble(background: c) "Hi", instant\nexit',
      [SEE_THROUGH("background", '"rgb(255 0 0 / 0.5)"')],
      [SAY()],
    ],
    [
      "a value that is no text",
      'speaker guide { displayName: "Guide" }\nlet n = load "n", default: 42\nguide.bubble = { color: n }\nsay as guide "Hi", instant\nexit',
      [BODY("color", "42")],
      [SAY()],
    ],
    [
      "a rejected speaker colour warns when the body uses it (#5304)",
      `${BAD_NAME}say as guide "Hi", instant\nexit`,
      [BODY("color", '"blu"')],
      [SAY()],
    ],
    [
      "the same in a say whose speaker is prepared",
      `${BAD_NAME}say as guide bubble(background: "linen") "Hi", instant\nexit`,
      [BODY("color", '"blu"')],
      [SAY(null, normalizeColor("linen"))],
    ],
    [
      "the same in a computed ask question",
      `${BAD_NAME}let a = askText as guide "Hi \${c}?"\nexit`,
      [BODY("color", '"blu"')],
      [SAY(), "request interaction"],
    ],
    [
      "a speaker's colour a valid body colour overrides",
      `${BAD_NAME}say as guide bubble(color: "teal") "Hi", instant\nexit`,
      [],
      [SAY(normalizeColor("teal"))],
    ],
    [
      "a speaker's colour under another rejected default",
      `${BAD_NAME}let d = load "d", default: "reddish"\nguide.bubble = { color: d }\nsay as guide "Hi", instant\nexit`,
      [BODY("color", '"reddish"'), BODY("color", '"blu"')],
      [SAY()],
    ],
    [
      "a markup tag, at each say of a place",
      'let c = load "c", default: "blu"\nfor i in 1..=2 {\n  say "[color=${c}]Hi[/color]", instant\n}\nexit',
      [TAG("[color=blu]", "color"), TAG("[color=blu]", "color")],
      [SAY(), SAY()],
    ],
    [
      "a markup tag in an ask question",
      'let c = load "c", default: "blu"\nlet a = askText "[bg=${c}]Q[/bg]"\nexit',
      [TAG("[bg=blu]", "bg")],
      [SAY(), "request interaction"],
    ],
    [
      "a markup tag in a code span",
      'let c = load "c", default: "blu"\nsay "`[color=${c}]Hi[/color]`", instant\nexit',
      [],
      [SAY()],
    ],
    [
      "a changed message text, and the same text again",
      'let c = load "c", default: "blu"\nlet m = say "Hi", instant\nm.text = "[bg=${c}]x[/bg]"\nm.text = "[bg=${c}]x[/bg]"\nexit',
      [TAG("[bg=blu]", "bg")],
      [SAY(), "update x"],
    ],
  ] as const) {
    const result = await play(source);
    assert.deepEqual(
      [result.warned, result.published, result.failed],
      [warned, published, null],
      what,
    );
  }
  const failing = await play(
    'let c = load "c", default: "blu"\nlet z = load "z", default: 0\nsay bubble(color: c) "${1 / z}", instant\nexit',
  );
  assert.deepEqual(
    [failing.warned, failing.published, failing.failed],
    [[], [], "TSR036"],
    "a say whose text fails",
  );
});

test("a prepared say a called file's abandoned say comes between warns of its own colour", async () => {
  const files = (main: string, room: string, leave: string) => [
    {
      path: "main.tease",
      source: `speaker guide { displayName: "Guide" }\nguide.color = ${main}\nfunction visit {\n  call "room.tease"\n  return "x"\n}\nsay as guide prose "Outer \${visit()}", instant\nexit`,
    },
    {
      path: "room.tease",
      source: `function leave {\n${leave}  end\n}\nguide.color = ${room}\nsay as guide prose "Inner \${leave()}", instant\nend`,
    },
  ];
  for (const [what, project, warned, published] of [
    [
      "a malformed colour the abandoned say's text sets",
      files('load "c", default: "blu"', '"red"', '  guide.color = load "c", default: "blu"\n'),
      [BODY("color", '"blu"')],
      [SAY()],
    ],
    [
      "a malformed colour the abandoned say was prepared with",
      files('"red"', 'load "d", default: "reddish"', ""),
      [BODY("color", '"reddish"')],
      [SAY(null, null, normalizeColor("red"))],
    ],
  ] as const) {
    const result = await play(project);
    assert.deepEqual(
      [result.warned, result.published, result.texts, result.failed],
      [warned, published, ["Outer x"], null],
      what,
    );
  }
});

test("a message with more rejected markup tags than a call takes arguments shows with each warning", () => {
  // On a small stack a call takes few arguments, so 2 ** 14 tags are enough. It also refuses correct code that passes
  // 50,000 events in one call.
  const source =
    'let c = load "c", default: "blu"\nlet body = "[bg=${c}]a[/bg]"\nrepeat 14 { body += body }\nsay body, instant\nexit';
  const helper = new URL("../../helpers/runtime/emitted-play.js", import.meta.url).href;
  const script = `import { playValid } from ${JSON.stringify(helper)};
const { events, failure, said } = playValid(${JSON.stringify(source)});
const codes = events.map((event) => (event.kind === "developerWarning" ? event.code : event.kind));
const counts = {};
for (const code of codes) counts[code] = (counts[code] ?? 0) + 1;
const colours = events.filter(({ kind }) => kind === "say").map(({ presentation, speaker }) =>
  ["say", presentation.color, presentation.background, speaker?.color ?? null].map(String).join(" "));
console.log(JSON.stringify({ counts, said, colours, failure }));`;
  const run = spawnSync(
    process.execPath,
    ["--stack-size=100", "--input-type=module", "--eval", script],
    { encoding: "utf8" },
  );
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), {
    counts: { TSW021: 2 ** 14, say: 1, exit: 1 },
    said: ["a".repeat(2 ** 14)],
    colours: [SAY()],
    failure: null,
  });
});

/** A valid password answer, the SHA-256 of `corner`. */
const PASSWORD = {
  kind: "submittedPassword",
  hash: createHash("sha256").update("corner").digest("hex"),
};

/**
 * Each event of `trace`'s operation `index`: its sequence, then a warning's or failure's code and text, colours, or its
 * kind.
 */
function shownAt(trace: Awaited<ReturnType<typeof played>>, index: number): string[] {
  return eventsAt(trace, index).map((event) => {
    const { kind, sequence } = event;
    // EVIDENCE: fixture: a projected event carries its code, message or presentation as plain data.
    const { code, message, presentation } = event as {
      code?: string;
      message?: string;
      presentation?: { color: string | null; background: string | null; font: string | null };
    };
    return kind === "developerWarning" || kind === "runtimeFailure"
      ? `${sequence} ${code} ${message}`
      : kind === "playerTranscript" || kind === "say"
        ? `${sequence} ${kind === "say" ? "say" : "transcript"} ${presentation!.color} ${presentation!.background} ${presentation!.font}: ${event.text}`
        : `${sequence} ${kind}`;
  });
}

test("a form's prose and the player's answer echo warn before their message, the same when restored (#5294)", async () => {
  const form = await played(
    `${BAD_NAME}guide.prose = { color: c, background: c }\nplayer.bubble = { color: c, background: c }\nlet a = askForm as guide "Set up", fields: { ready: { value: false, description: "[color=\${c}]Ready[/color]" } }, outro: "[bg=\${c}]Continue[/bg]"\nexit`,
    [RUN, answer("form", { kind: "submit" })],
  );
  // The question tries the speaker's general colour; the prose its `prose` default, then that general colour.
  assert.deepEqual(
    [shownAt(form, 0), shownAt(form, 1).filter((line) => !line.includes("transcript"))],
    [
      [
        `1 TSW021 ${BODY("color", '"blu"')}`,
        "2 say null null null: Set up",
        `3 TSW021 ${BODY("color", '"blu"')}`,
        `4 TSW021 ${BODY("color", '"blu"')}`,
        `5 TSW021 ${BODY("background", '"blu"')}`,
        `6 TSW021 ${TAG("[color=blu]", "color")}`,
        `7 TSW021 ${TAG("[bg=blu]", "bg")}`,
        "8 say null null null: ready: Ready\n\nContinue",
        "9 actionRequested",
      ],
      [
        `10 TSW021 ${BODY("color", '"blu"')}`,
        `11 TSW021 ${BODY("background", '"blu"')}`,
        "13 actionCompleted",
      ],
    ],
  );
  assert.match(shownAt(form, 1)[2]!, /^12 transcript null null null: /);
  // The player's typed text stays plain, and a valid colour warns nothing.
  const typed = await played(
    `let c = load "c", default: "#336699"\nplayer.bubble = { color: c, font: "serif" }\nlet a = askText "Name?"\nexit`,
    [RUN, answer("text", submitted("[color=blu]x[/color]"))],
  );
  assert.deepEqual(shownAt(typed, 1), [
    `3 transcript ${normalizeColor("#336699")} null serif: [color=blu]x[/color]`,
    "4 actionCompleted",
  ]);
  // Options a message refuses (TSR050) show the defaults with one TSW022 and no colour's TSW021 (#5356); the host's
  // query returns those defaults and changes nothing, and a say as player with them still fails.
  const refusing = `let c = load "c", default: "blu"\nlet p = load "p", default: "up"\nplayer.bubble = { color: c, position: p }\nlet a = askText "Name?"\nsay as player "Again"\nexit`;
  const refused = await played(refusing, [RUN, answer("text", submitted("Sam")), RUN]);
  const refusal = "A bubble message has no 'position' option. Remove it.";
  assert.deepEqual(
    [shownAt(refused, 1), shownAt(refused, 2)],
    [
      [
        `3 TSW022 The player's answer cannot take the player speaker's style. ${refusal} The answer shows the default style instead.`,
        "4 transcript null null null: Sam",
        "5 actionCompleted",
      ],
      [`6 TSR050 ${refusal}`],
    ],
  );
  const { session: asking } = await started(refusing);
  const save = asking.exportSave();
  assert.deepEqual(
    { ...asking.answerPresentation() },
    { kind: "bubble", position: null, align: null, font: null, color: null, background: null },
  );
  assert.equal(asking.exportSave(), save);
  // An answer without a line warns nothing: neither for colours that would fall back nor for a refused style.
  const hidden = await played(
    `let c = load "c", default: "blu"\nplayer.bubble = { color: c, background: c }\nlet a = askPassword "Code?"\nplayer.bubble = { color: c, align: c }\nlet b = askPassword "Again?"\nexit`,
    [RUN, answer("password", PASSWORD), RUN, answer("password", PASSWORD)],
  );
  assert.deepEqual(
    [shownAt(hidden, 1), shownAt(hidden, 3)].map((lines) =>
      lines.map((line) => line.replace(/^\d+ /, "")),
    ),
    [["actionCompleted"], ["actionCompleted"]],
  );
});
