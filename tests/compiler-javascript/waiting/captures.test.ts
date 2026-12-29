import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import baseTest from "node:test";

import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { waitingFixture } from "../../helpers/generated-waiting/waiting-side.js";
import { closing, type Expected, exit, fault, says, stack, waited, warning } from "../played.js";
import { type Answer, type Row, wrongRow } from "./played-rows.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// `takePhoto()` and the camera view (V30 §22 "Camera view", V30 §33, V30 "Image tags"; `docs/runtime/TIME-AND-MEDIA.md`,
// "Camera capture"), played on generated code by a host that answers each capture with a photo, its fresh reference
// `test-photo-<n>` (`PlayHost`), or with no camera (`denied`).

const MODULES = "tests/helpers/generated-waiting/modules";

/** The host without a camera: each capture is unavailable, denied. */
const DENIED = { kind: "unavailable", reason: "denied" };
const denying: Answer = (action) => (action.kind === "capture" ? DENIED : undefined);

/**
 * A capture's request, with its tags as it reads them (V30 "Image tags"): in name order, each with its number or `null`
 * (`RuntimeCaptureActionSnapshot.tags`).
 */
const requested = (...tags: readonly (readonly [name: string, value?: number])[]): string =>
  `request capture capture="photo" tags=${tags.length === 0 ? "null" : JSON.stringify(tags.map(([name, value]) => ({ name, value: value ?? null })))}`;

/** The `n`th photo's reference. */
const photo = (n: number) => `test-photo-${n}`;

/** A capture answered with photo `n`, which joins the stored files (V30 §33: session media), so they are photos `1..n`. */
const took = (n: number): string[] => [
  `complete capture ${JSON.stringify({ kind: "captured", media: { kind: "image", reference: photo(n) } })}`,
  `completed capture completed result="${photo(n)}" capture="photo"`,
  `files ${JSON.stringify(Array.from({ length: n }, (_, at) => photo(at + 1)))}`,
];

/** The image catalog after tagged photos `photos`, in the order taken (V30 "Image tags"), each with its tags as requested. */
const cataloged = (...photos: readonly (readonly [n: number, tags: string])[]): string =>
  `images [${photos.map(([n, tags]) => `{"reference":"${photo(n)}","tags":${tags}}`).join(",")}]`;

/** A capture with no camera: `null`, its warning at the capture `at` (TSW015, V30 §33), and the script goes on. */
const denied = (at: string): Expected[] => [
  `complete capture ${JSON.stringify(DENIED)}`,
  warning("TSW015", at),
  'completed capture completed result=null capture="photo" unavailableReason="denied"',
];

const BEDROOM = JSON.stringify([
  { name: "bedroom", value: null },
  { name: "punishment", value: 4 },
]);

/**
 * Each capture fixture, its source `<name>.tease`, with each host's lines, its globals at its end and its draws. The
 * camera is shown in a window, or over the Stage with `stage`, and `hideCamera` and `exit` hide it (V30 §22); a camera
 * view is no capture.
 */
const FIXTURES: readonly (readonly [
  fixture: string,
  host: "photo" | "denied",
  lines: readonly Expected[],
  row?: Pick<Row, "stores" | "draws">,
])[] = [
  [
    "capture",
    "photo",
    [
      requested(),
      "camera true window",
      ...took(1),
      ...says(photo(1)),
      requested(["bedroom"], ["punishment", 4]),
      "camera true stage",
      ...took(2),
      cataloged([2, BEDROOM]),
      requested(),
      ...took(3),
      exit("exit"),
      "camera false stage",
    ],
    { stores: { globals: { b: photo(2) } } },
  ],
  [
    "capture",
    "denied",
    [
      requested(),
      "camera true window",
      ...denied("let a = «takePhoto()»"),
      ...says("null"),
      requested(["bedroom"], ["punishment", 4]),
      "camera true stage",
      ...denied('takePhoto(tags: ["bedroom", "punishment: 4"])'),
      requested(),
      ...denied("«takePhoto()»\nhideCamera"),
      exit("exit"),
      "camera false stage",
    ],
    { stores: { globals: { b: null } } },
  ],
  // The catalog holds the tagged photos only, in the order taken; a query says its list whole, and a pick draws once
  // (V30 "Tagged selection"), here the one photo that matches. With no photo the pick finds none, a runtime error
  // (TSR082). RECORDED: the fault stands from `tagged` on, and the failing pick takes no draw; V30 states neither.
  [
    "capture-tags",
    "photo",
    [
      requested(["bedroom"], ["punishment", 4]),
      ...took(1),
      cataloged([1, BEDROOM]),
      requested(["hall"]),
      ...took(2),
      cataloged([1, BEDROOM], [2, '[{"name":"hall","value":null}]']),
      ...says(`["${photo(1)}"]`),
      exit("exit"),
      `stage "${photo(1)}"`,
    ],
    { draws: 1 },
  ],
  [
    "capture-tags",
    "denied",
    [
      requested(["bedroom"], ["punishment", 4]),
      ...denied('takePhoto(tags: ["bedroom", "punishment: 4"])'),
      requested(["hall"]),
      ...denied('takePhoto(tags: ["hall"])'),
      ...says("[]"),
      fault("TSR082", "pick", 'tagged "punishment" > 2'),
    ],
  ],
  // A capture in a function's region, and twice in a repeat, the tags read anew each time.
  [
    "capture-function",
    "photo",
    [
      requested(),
      stack(["snap", "snap()"]),
      ...took(1),
      ...says(photo(1)),
      requested(["round"]),
      "stack",
      ...took(2),
      cataloged([2, '[{"name":"round","value":null}]']),
      requested(["round"]),
      ...took(3),
      cataloged([2, '[{"name":"round","value":null}]'], [3, '[{"name":"round","value":null}]']),
      exit("exit"),
    ],
  ],
  [
    "capture-function",
    "denied",
    [
      requested(),
      stack(["snap", "snap()"]),
      ...denied("return «takePhoto()»"),
      ...says("null"),
      requested(["round"]),
      "stack",
      ...denied("takePhoto(tags: t)"),
      requested(["round"]),
      ...denied("takePhoto(tags: t)"),
      exit("exit"),
    ],
  ],
  // A capture's result stored into a record's field, at its creation and by a later store.
  [
    "capture-reference",
    "photo",
    [
      requested(),
      ...took(1),
      ...says(photo(1)),
      requested(["x"]),
      ...took(2),
      cataloged([2, '[{"name":"x","value":null}]']),
      ...says(photo(2)),
      exit("exit"),
    ],
  ],
  [
    "capture-reference",
    "denied",
    [
      requested(),
      ...denied("{ photo: «takePhoto()» }"),
      ...says("null"),
      requested(["x"]),
      ...denied('takePhoto(tags: ["x"])'),
      ...says("null"),
      exit("exit"),
    ],
  ],
  // Two numbers for one tag fail before the photo is taken (TSR083, at the tags; V30 "Image tags"). Its play with no
  // camera repeats this row's fault and `capture`'s `TSW015`, so it is not played.
  [
    "capture-fault",
    "photo",
    [
      requested(),
      "camera true window",
      ...took(1),
      fault("TSR083", "tags", "takePhoto(tags: «t»)"),
    ],
  ],
  // A camera view's handle reads and moves its placement; once hidden, a placement's store changes nothing and warns
  // (TSW010, V30 §22). RECORDED: the warning stands at the placement the store names; the says of the handle,
  // `<camera window>` and `<camera, hidden>`, are the runtime's notation (`cameraNotation`). V30 calls the handle
  // opaque and states neither.
  [
    "camera-view",
    "photo",
    [
      waited(1000)[0],
      "camera true window",
      ...waited(1000).slice(1),
      ...says("<camera window>", "stage"),
      warning("TSW010", '«v.placement» = "window"'),
      ...says("<camera, hidden>"),
      exit("exit"),
      "camera false stage",
    ],
  ],
];

test("the capture and camera fixtures play as their lines say, plainly, restored and forked at each stop", async () => {
  const wrong: string[] = [];
  for (const [name, host, lines, row] of FIXTURES) {
    const { plan } = await waitingFixture(name);
    const message = await wrongRow({
      files: readFileSync(`${MODULES}/${name}.tease`, "utf8"),
      plan,
      lines,
      ...(host === "denied" ? { answer: denying } : {}),
      ...row,
      ways: ["-", "RF", "A"],
    });
    if (message !== null) wrong.push(`${name} (${host}): ${message}`);
  }
  assert.deepEqual(wrong, []);
});

/**
 * A capture in an if's way and a scope block, last in a way and in a loop's body, in an operand and in a text, and with
 * tags given by calls, each with each host's lines: the ways where it resumes go on there, the operands around it keep
 * their order (V30 §5), and its tags are read where it runs (V30 "Image tags").
 */
const NESTED: readonly (readonly [
  name: string,
  source: string,
  photo: readonly Expected[],
  denied: readonly Expected[],
])[] = [
  [
    "an if way and a scope block",
    [
      "let n = 1",
      "if n > 0 {",
      "  let p = takePhoto()",
      "  say p, instant",
      "}",
      "switch n {",
      "  default {",
      '    let q = takePhoto(tags: ["x"])',
      "    say q, instant",
      "  }",
      "}",
      "exit",
    ].join("\n"),
    [
      requested(),
      ...took(1),
      ...says(photo(1)),
      requested(["x"]),
      ...took(2),
      cataloged([2, '[{"name":"x","value":null}]']),
      ...says(photo(2)),
      closing(),
    ],
    [
      requested(),
      ...denied("let p = «takePhoto()»"),
      ...says("null"),
      requested(["x"]),
      ...denied('takePhoto(tags: ["x"])'),
      ...says("null"),
      closing(),
    ],
  ],
  [
    "last in a way and a loop's body",
    [
      "let n = 1",
      "if n > 0 {",
      "  let p = takePhoto()",
      "}",
      "for x in [1, 2] {",
      "  let q = takePhoto()",
      "}",
      "exit",
    ].join("\n"),
    [requested(), ...took(1), requested(), ...took(2), requested(), ...took(3), closing()],
    [
      requested(),
      ...denied("let p = «takePhoto()»"),
      requested(),
      ...denied("let q = «takePhoto()»"),
      requested(),
      ...denied("let q = «takePhoto()»"),
      closing(),
    ],
  ],
  [
    "in an operand and in a text",
    ["say takePhoto() == null, instant", 'say "photo: ${takePhoto()}", instant', "exit"].join("\n"),
    [
      requested(),
      ...took(1),
      ...says("false"),
      requested(),
      ...took(2),
      ...says(`photo: ${photo(2)}`),
      closing(),
    ],
    [
      requested(),
      ...denied("say «takePhoto()» == null"),
      ...says("true"),
      requested(),
      ...denied("${«takePhoto()»}"),
      ...says("photo: null"),
      closing(),
    ],
  ],
  // The first capture's tags run their calls in order and are read in name order; the second's are read after the
  // earlier operand of its statement changed them.
  [
    "tags by calls, in order",
    [
      "function t(n) {",
      "  say n, instant",
      "  return n",
      "}",
      'takePhoto(tags: [t("b"), t("a: 2"), t("c")])',
      'say findImages(any: ["a"]), instant',
      'let u = ["d"]',
      "function grow {",
      '  u.add("e")',
      '  return "first"',
      "}",
      "let mixed = [grow(), takePhoto(tags: u)]",
      'say findImages(any: ["e"]), instant',
      "exit",
    ].join("\n"),
    [
      ...says("b", "a: 2", "c"),
      requested(["a", 2], ["b"], ["c"]),
      ...took(1),
      cataloged([
        1,
        '[{"name":"a","value":2},{"name":"b","value":null},{"name":"c","value":null}]',
      ]),
      ...says(`["${photo(1)}"]`),
      requested(["d"], ["e"]),
      ...took(2),
      cataloged(
        [1, '[{"name":"a","value":2},{"name":"b","value":null},{"name":"c","value":null}]'],
        [2, '[{"name":"d","value":null},{"name":"e","value":null}]'],
      ),
      ...says(`["${photo(2)}"]`),
      closing(),
    ],
    [
      ...says("b", "a: 2", "c"),
      requested(["a", 2], ["b"], ["c"]),
      ...denied('takePhoto(tags: [t("b"), t("a: 2"), t("c")])'),
      ...says("[]"),
      requested(["d"], ["e"]),
      ...denied("takePhoto(tags: u)"),
      ...says("[]"),
      closing(),
    ],
  ],
];

test("a capture in an if way, a scope block and a loop's body, in an operand, and with tags by calls plays as its lines say on a fork of the restored session at each stop", async () => {
  const wrong: string[] = [];
  for (const [name, source, photoLines, deniedLines] of NESTED)
    for (const [host, lines] of [
      ["photo", photoLines],
      ["denied", deniedLines],
    ] as const) {
      const message = await wrongRow({
        files: source,
        plan: compileValidPlan(source),
        lines,
        ...(host === "denied" ? { answer: denying } : {}),
        ways: name === "last in a way and a loop's body" ? ["-", "RF", "A"] : ["RF"],
      });
      if (message !== null) wrong.push(`${name} (${host}): ${message}`);
    }
  assert.deepEqual(wrong, []);
});
