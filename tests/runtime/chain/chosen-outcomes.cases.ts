import type {
  RandomDrawKind,
  RandomOutcome,
  RandomSupport,
} from "../../../src/runtime/random/random-control.js";

// The family of draws a host answers at once in a session of generated code (#3027 step 5,
// docs/runtime/DEBUGGING.md#controlled-randomness): each draw kind at each place, or why it has no case there. It is
// representative: a draw nested in an operand, as in a key's `${…}`, is not a place of its own. Each case's support,
// site and chosen observation are written from the source, not from a run.

/** Where a draw stands when it is made. */
export const PLACES = [
  "statement",
  "staged say",
  "function body",
  "function default",
  "block over a parked ask",
  "called file",
  "start value",
  "prepared path",
  "method receiver",
  "catch-up in observeTime",
  "catch-up in a run",
  "catch-up in reportMediaLoad",
  "remaining set to zero",
  "pause of a due timer",
] as const;
export type Place = (typeof PLACES)[number];

/** What a case reads to see the outcome: a say shown as `=…=`, the Stage image, or a timer's or a delay's time. */
export type Observed = "say" | "stage" | "requested" | "timer deadline" | "timer remaining";

/** One step of a play: a command on the session. */
export type Step =
  | { readonly op: "run" }
  | { readonly op: "observeTime"; readonly at: number; readonly reports?: readonly unknown[] }
  | { readonly op: "reportMediaLoad"; readonly id: number; readonly report: unknown };

export interface DrawCase {
  readonly kind: RandomDrawKind;
  readonly place: Place;
  /** Each file's source, `main.tease` first. */
  readonly files: Readonly<Record<string, string>>;
  readonly images?: readonly { readonly path: string; readonly keywords: readonly string[] }[];
  readonly fresh?: { readonly persistentScriptStorage?: boolean };
  /** `path:line:column`. */
  readonly site: string;
  readonly support: RandomSupport;
  /** The outcome a host chooses, other than the natural one, and what the play then shows. */
  readonly chosen: RandomOutcome;
  readonly shown: string;
  readonly observed: Observed;
  /** The steps without control before the save each answer restores, and the steps after it. */
  readonly before: readonly Step[];
  readonly after: readonly Step[];
  /** How many generator steps precede the draw. */
  readonly drawsBefore: number;
  /** A start value's draw fails as its own fault (`TSR067`) before any host is asked. */
  readonly startValueFault?: true;
}

export interface Impossible {
  readonly kind: RandomDrawKind;
  readonly place: Place;
  readonly reason: string;
}

const run: Step = { op: "run" };
const at = (ms: number): Step => ({ op: "observeTime", at: ms });
const RUN_AFTER_WAIT: readonly Step[] = [at(1), run];
const lines = (...text: readonly string[]): string => text.join("\n");
const num = (value: number): RandomOutcome => ({ kind: "number", value });
const index = (value: number): RandomOutcome => ({ kind: "index", index: value });

/** The site of `anchor`'s first character in `path`'s source, on the line that holds it. */
function siteOf(files: Readonly<Record<string, string>>, path: string, anchor: string): string {
  const found = files[path]!.split("\n").findIndex((line) => line.includes(anchor));
  if (found < 0) throw new Error(`'${anchor}' is not in ${path}.`);
  return `${path}:${found + 1}:${files[path]!.split("\n")[found]!.indexOf(anchor) + 1}`;
}

/** A draw that is an expression's value. */
interface ExpressionDraw {
  readonly kind: RandomDrawKind;
  readonly setup?: readonly string[];
  readonly expression: string;
  /** Where the site starts in the expression; the expression's own start by default. */
  readonly anchor?: string;
  /** The text of a staged `say` that holds the draw, when it is not `=${expression}=`, and whether `show` follows it. */
  readonly said?: string;
  readonly showAfterSay?: true;
  /** The statement that shows `x`, the value; none when the observation is not a say. */
  readonly show: ((value: string) => string) | null;
  readonly support: RandomSupport;
  readonly chosen: RandomOutcome;
  readonly shown: string;
  readonly observed: Observed;
}

const marked = (value: string): string => `say "=\${${value}}=", instant`;
const IMAGES = [
  { path: "a.jpg", keywords: ["room"] },
  { path: "b.jpg", keywords: ["room"] },
];
const PICKS = {
  "picks/a.tease": lines('say "=a=", instant', "end"),
  "picks/b.tease": lines('say "=b=", instant', "end"),
};
const GLOB_SUPPORT: RandomSupport = {
  kind: "candidates",
  candidates: ["picks/a.tease", "picks/b.tease"],
};
const RANGE = { kind: "integer", min: 1, max: 3 } as const;

const EXPRESSIONS: readonly ExpressionDraw[] = [
  {
    kind: "random",
    expression: "random()",
    show: marked,
    support: { kind: "unit" },
    chosen: num(0.5),
    shown: "0.5",
    observed: "say",
  },
  {
    kind: "chance",
    expression: "chance(30)",
    show: marked,
    support: { kind: "chance", percent: 30 },
    chosen: { kind: "boolean", value: false },
    shown: "false",
    observed: "say",
  },
  {
    kind: "randomInteger",
    expression: "randomInteger(2..6)",
    show: marked,
    support: { kind: "integer", min: 2, max: 5 },
    chosen: num(5),
    shown: "5",
    observed: "say",
  },
  {
    kind: "randomWeighted",
    expression: 'randomWeighted(dict{ "a": 2, "b": 0, "c": 3 })',
    show: marked,
    support: { kind: "weighted", candidates: ["a", "b", "c"], weights: [2, 0, 3] },
    chosen: index(2),
    shown: "c",
    observed: "say",
  },
  {
    kind: "randomNormal",
    expression: "randomNormal(10, 2)",
    show: marked,
    support: { kind: "normal", mean: 10, spread: 2 },
    chosen: num(12),
    shown: "12",
    observed: "say",
  },
  {
    kind: "randomBeta",
    expression: "randomBeta(2, 5)",
    show: marked,
    support: { kind: "beta", alpha: 2, beta: 5 },
    chosen: num(0.25),
    shown: "0.25",
    observed: "say",
  },
  {
    kind: "randomPert",
    expression: "randomPert(1, 2, 3)",
    show: marked,
    support: { kind: "pert", min: 1, mostLikely: 2, max: 3 },
    chosen: num(3),
    shown: "3",
    observed: "say",
  },
  {
    kind: "collectionRandom",
    expression: '["a", "b"].random()',
    show: marked,
    support: { kind: "candidates", candidates: ["a", "b"] },
    chosen: index(1),
    shown: "b",
    observed: "say",
  },
  {
    kind: "interpolation",
    expression: '"${["a", "b"]}"',
    anchor: '["a", "b"]',
    said: '=${["a", "b"]}=',
    show: marked,
    support: { kind: "candidates", candidates: ["a", "b"] },
    chosen: index(1),
    shown: "b",
    observed: "say",
  },
  {
    kind: "shuffle",
    setup: ["let a = [1, 2, 3]"],
    expression: "a.shuffle()",
    said: "${a.shuffle() == null}",
    showAfterSay: true,
    show: () => 'say "=${a[0]} ${a[1]} ${a[2]}=", instant',
    support: { kind: "order", items: [1, 2, 3] },
    chosen: { kind: "order", order: [2, 1, 0] },
    shown: "3 2 1",
    observed: "say",
  },
  {
    kind: "duration",
    expression: "timer(duration: (1..=3) s, async: true)",
    anchor: "1..=3",
    said: "${timer(duration: (1..=3) s, async: true) != null}",
    show: null,
    support: RANGE,
    chosen: num(3),
    shown: "3000",
    observed: "requested",
  },
];

/** A draw that is a statement. */
interface StatementDraw {
  readonly kind: RandomDrawKind;
  readonly statement: string;
  readonly anchor: string;
  readonly files?: Readonly<Record<string, string>>;
  readonly images?: DrawCase["images"];
  readonly support: RandomSupport;
  readonly chosen: RandomOutcome;
  readonly shown: string;
  readonly observed: Observed;
}

const STATEMENTS: readonly StatementDraw[] = [
  {
    kind: "tagQuery",
    statement: 'showImage tagged "room"',
    anchor: "tagged",
    images: IMAGES,
    support: { kind: "candidates", candidates: ["a.jpg", "b.jpg"] },
    chosen: index(1),
    shown: "b.jpg",
    observed: "stage",
  },
  {
    kind: "glob",
    statement: 'call "picks/*.tease"',
    anchor: "call",
    files: PICKS,
    support: GLOB_SUPPORT,
    chosen: index(1),
    shown: "b",
    observed: "say",
  },
  {
    kind: "duration",
    statement: "wait (1..=3) s",
    anchor: "1..=3",
    support: RANGE,
    chosen: num(3),
    shown: "3000",
    observed: "requested",
  },
];

const EXPRESSION_PLACES = [
  "statement",
  "staged say",
  "function body",
  "function default",
  "block over a parked ask",
  "called file",
] as const;
const STATEMENT_PLACES = [
  "statement",
  "function body",
  "block over a parked ask",
  "called file",
] as const;
const DRAW_FILE = "rooms/draw.tease";

/** `body`, lines of the draw, at `place`, after a first `wait 1 ms` that the save each answer restores stands at. */
function placed(
  place: (typeof EXPRESSION_PLACES)[number],
  body: readonly string[],
  extra: Readonly<Record<string, string>> = {},
): { files: Record<string, string>; path: string; after: readonly Step[] } {
  const indented = body.map((line) => `  ${line}`);
  if (place === "called file")
    return {
      files: {
        "main.tease": lines("wait 1 ms", `call "${DRAW_FILE}"`, "exit"),
        [DRAW_FILE]: lines(...body, "end"),
        ...extra,
      },
      path: DRAW_FILE,
      after: RUN_AFTER_WAIT,
    };
  if (place === "function body")
    return {
      files: {
        "main.tease": lines("wait 1 ms", "function drawn {", ...indented, "}", "drawn()", "exit"),
        ...extra,
      },
      path: "main.tease",
      after: RUN_AFTER_WAIT,
    };
  if (place === "block over a parked ask")
    return {
      files: {
        "main.tease": lines(
          "wait 1 ms",
          "timer async 1 s {",
          ...indented,
          "}",
          'let answer = askText "Name?"',
          "exit",
        ),
        ...extra,
      },
      path: "main.tease",
      after: [at(1), run, at(1001), run],
    };
  return {
    files: { "main.tease": lines("wait 1 ms", ...body, "exit"), ...extra },
    path: "main.tease",
    after: RUN_AFTER_WAIT,
  };
}

function expressionCases(draw: ExpressionDraw): DrawCase[] {
  const setup = draw.setup ?? [];
  const show = draw.show === null ? [] : [draw.show("x")];
  return EXPRESSION_PLACES.map((place) => {
    let body: readonly string[];
    const anchor = draw.anchor ?? draw.expression;
    if (place === "staged say") {
      const said = draw.said ?? `=\${${draw.expression}}=`;
      body = [...setup, `say "${said}", instant`, ...(draw.showAfterSay ? show : [])];
    } else if (place === "function default") {
      // The function's own body shows the parameter; a setup stands before the function.
      const shownHere = draw.show === null ? [] : [`  ${draw.show("x")}`];
      const files = {
        "main.tease": lines(
          "wait 1 ms",
          ...setup,
          `function drawn(x = ${draw.expression}) {`,
          ...shownHere,
          "  return 0",
          "}",
          "drawn()",
          "exit",
        ),
      };
      return caseOf(draw, place, files, "main.tease", anchor, RUN_AFTER_WAIT);
    } else body = [...setup, `let x = ${draw.expression}`, ...show];
    const { files, path, after } = placed(place, body);
    return caseOf(draw, place, files, path, anchor, after);
  });
}

function caseOf(
  draw: ExpressionDraw | StatementDraw,
  place: Place,
  files: Record<string, string>,
  path: string,
  anchor: string,
  after: readonly Step[],
): DrawCase {
  return {
    kind: draw.kind,
    place,
    files,
    ...(draw.kind === "tagQuery" ? { images: IMAGES } : {}),
    site: siteOf(files, path, anchor),
    support: draw.support,
    chosen: draw.chosen,
    shown: draw.shown,
    observed: draw.observed,
    before: [run],
    after,
    drawsBefore: 0,
  };
}

function statementCases(draw: StatementDraw): DrawCase[] {
  return STATEMENT_PLACES.map((place) => {
    const { files, path, after } = placed(place, [draw.statement], draw.files);
    return caseOf(draw, place, files, path, draw.anchor, after);
  });
}

const TIMER = "let t = timer(duration: (1..=3) s, async: true, repeat: true)";
/**
 * A repeat round drawn as its round ends: one duration draw comes first, and the case shows the next round's deadline
 * (`shown`), its end plus the chosen 3 s.
 */
function repeatCase(
  place: Place,
  files: Record<string, string>,
  path: string,
  before: readonly Step[],
  after: readonly Step[],
  shown: string,
  extra: Partial<DrawCase> = {},
): DrawCase {
  return {
    kind: "timerRepeat",
    place,
    files,
    site: extra.site ?? siteOf(files, path, "1..=3"),
    support: RANGE,
    chosen: num(3),
    shown,
    observed: "timer deadline",
    before,
    after,
    drawsBefore: 1,
    ...extra,
  };
}

const REPEATS: readonly DrawCase[] = [
  repeatCase(
    "catch-up in observeTime",
    { "main.tease": lines("wait 1 ms", TIMER, "wait 5 s", "exit") },
    "main.tease",
    [run],
    [at(1), run, at(1001)],
    "4001",
  ),
  repeatCase(
    "remaining set to zero",
    { "main.tease": lines("wait 1 ms", TIMER, "t.remaining = 0 s", "wait 5 s", "exit") },
    "main.tease",
    [run],
    RUN_AFTER_WAIT,
    "3001",
  ),
  // The round ends in a function's frame and in a called file's timer: the origin is the timer's own instruction.
  repeatCase(
    "function body",
    {
      "main.tease": lines(
        "wait 1 ms",
        TIMER,
        "function stopNow {",
        "  t.remaining = 0 s",
        "}",
        "stopNow()",
        "wait 5 s",
        "exit",
      ),
    },
    "main.tease",
    [run],
    RUN_AFTER_WAIT,
    "3001",
  ),
  repeatCase(
    "called file",
    {
      "main.tease": lines("wait 1 ms", `call "${DRAW_FILE}"`, "wait 5 s", "exit"),
      [DRAW_FILE]: lines(TIMER.replace("repeat: true", "repeat: true, persist: true"), "end"),
    },
    DRAW_FILE,
    [run],
    [at(1), run, at(1001)],
    "4001",
  ),
  // A block due before the round holds catch-up; the run that returns from it catches up past the round, which the run
  // draws, over a wait and over a parked ask.
  ...(
    [
      ["catch-up in a run", "wait 5 s"],
      ["block over a parked ask", 'let answer = askText "Name?"'],
    ] as const
  ).map(([place, rest]) =>
    repeatCase(
      place,
      {
        "main.tease": lines(
          "wait 1 ms",
          TIMER,
          "timer async 500 ms {",
          '  say "=block=", instant',
          "}",
          rest,
          "exit",
        ),
      },
      "main.tease",
      [run],
      [at(1), run, at(1500), run],
      "4001",
    ),
  ),
  // Plan round 1's play: a media cue queued behind an unanswered storage write holds catch-up before a round due at
  // the same time; reporting the media failed drops the cue, and the round is drawn.
  repeatCase(
    "catch-up in reportMediaLoad",
    {
      "main.tease": lines(
        'let m = playAudio async "m.mp3" {',
        "  at 1 s {",
        '    say "cue", instant',
        "  }",
        "}",
        TIMER,
        'save 77 as "inside"',
        "wait 10 s",
        "exit",
      ),
    },
    "main.tease",
    [
      run,
      { op: "reportMediaLoad", id: 1, report: { kind: "loaded", durationMs: 5000 } },
      run,
      { op: "observeTime", at: 1000, reports: [{ mediaId: 1, segment: 1, progressMs: 1000 }] },
    ],
    [{ op: "reportMediaLoad", id: 1, report: { kind: "failed" } }],
    "4000",
    { fresh: { persistentScriptStorage: true } },
  ),
  // The case file's play: a block stops a timer and starts a repeating one, which is due when `t.pause()` runs.
  repeatCase(
    "pause of a due timer",
    {
      "main.tease": lines(
        "let t = timer async 1 s",
        "timer async 5 ms {",
        "  t.stop()",
        "  t = timer(duration: (5..=6) ms, async: true, repeat: true)",
        "}",
        "wait 10 ms",
        "t.pause()",
        "wait 10 ms",
        "exit",
      ),
    },
    "main.tease",
    [run, at(10)],
    [run],
    "6",
    {
      site: "main.tease:4:24",
      support: { kind: "integer", min: 5, max: 6 },
      chosen: num(6),
      shown: "6",
      observed: "timer remaining",
    },
  ),
];

const START_VALUES: readonly DrawCase[] = [
  // A load whose name is computed, so the compiler cannot tell the start value draws (`TSV055`).
  {
    file: 'global pick = (load "pi" + "cks", default: ["a", "b"]).random()',
    kind: "collectionRandom" as const,
  },
  {
    file: 'global pick = "${(load "pi" + "cks", default: ["a", "b"])}"',
    kind: "interpolation" as const,
  },
].map(({ file, kind }) => ({
  kind,
  place: "start value",
  files: { "main.tease": lines(file, "exit") },
  site: siteOf({ "main.tease": file }, "main.tease", "(load"),
  support: { kind: "candidates", candidates: ["a", "b"] },
  chosen: index(1),
  shown: "",
  observed: "say",
  before: [],
  after: [run],
  drawsBefore: 0,
  startValueFault: true,
}));

/**
 * A prepared path's draws, where it is assigned through (`rows… [0] = "z"`) and where it is a method's receiver
 * (`rows… .add("z")`): its own `.random()` step, and a key whose value the compiler admits as an index or a dict key.
 */
const KEYED: readonly {
  readonly kind: RandomDrawKind;
  readonly rows: string;
  readonly step: string;
  readonly anchor: string;
  readonly read: (index: string) => string;
  readonly support: RandomSupport;
}[] = [
  {
    kind: "collectionRandom",
    rows: '[["a"], ["b"]]',
    step: ".random()",
    anchor: "rows.random()",
    read: (at) => `rows[${at === "a" ? 0 : 1}]`,
    support: {
      kind: "candidates",
      candidates: [
        { kind: "list", items: ["a"] },
        { kind: "list", items: ["b"] },
      ],
    },
  },
  {
    kind: "randomInteger",
    rows: '[["a"], ["b"]]',
    step: "[randomInteger(0..=1)]",
    anchor: "randomInteger",
    read: (at) => `rows[${at === "a" ? 0 : 1}]`,
    support: { kind: "integer", min: 0, max: 1 },
  },
  {
    kind: "randomWeighted",
    rows: 'dict{ "a": ["a"], "b": ["b"] }',
    step: '[randomWeighted(dict{ "a": 2, "b": 3 })]',
    anchor: "randomWeighted",
    read: (at) => `rows["${at}"]`,
    support: { kind: "weighted", candidates: ["a", "b"], weights: [2, 3] },
  },
  {
    kind: "interpolation",
    rows: 'dict{ "a": ["a"], "b": ["b"] }',
    step: '["${["a", "b"]}"]',
    anchor: '["a", "b"]}',
    read: (at) => `rows["${at}"]`,
    support: { kind: "candidates", candidates: ["a", "b"] },
  },
];

const PREPARED: readonly DrawCase[] = KEYED.flatMap(({ kind, rows, step, anchor, read, support }) =>
  (
    [
      ["prepared path", `rows${step}[0] = "z"`, `\${${read("a")}[0]}\${${read("b")}[0]}`, "az"],
      [
        "method receiver",
        `rows${step}.add("z")`,
        `\${${read("a")}.length}\${${read("b")}.length}`,
        "12",
      ],
    ] as const
  ).map(([place, statement, shownText, shown]) => {
    const files = {
      "main.tease": lines(
        "wait 1 ms",
        `let rows = ${rows}`,
        statement,
        `say "=${shownText}=", instant`,
        "exit",
      ),
    };
    return {
      kind,
      place,
      files,
      site: siteOf(files, "main.tease", anchor),
      support,
      chosen: kind === "randomInteger" ? num(1) : index(1),
      shown,
      observed: "say" as const,
      before: [run],
      after: RUN_AFTER_WAIT,
      drawsBefore: 0,
    };
  }),
);

/** Tagged scripts and `goto`, at a statement: the other forms of a tag query and a glob. */
const TRANSFER_FORMS: readonly DrawCase[] = (() => {
  const tagged = {
    "picks/a.tease": lines("---", 'tags: "room"', "---", 'say "=a=", instant', "end"),
    "picks/b.tease": lines("---", 'tags: "room"', "---", 'say "=b=", instant', "end"),
  };
  const taggedCall = { "main.tease": lines("wait 1 ms", 'call tagged "room"', "exit"), ...tagged };
  const gotoGlob = {
    "main.tease": lines("wait 1 ms", 'goto "picks/*.tease"'),
    ...Object.fromEntries(
      Object.entries(PICKS).map(([path, source]) => [path, source.replace(/end$/, "exit")]),
    ),
  };
  return [
    {
      kind: "tagQuery",
      place: "statement",
      files: taggedCall,
      site: siteOf(taggedCall, "main.tease", "tagged"),
      support: {
        kind: "candidates",
        candidates: [
          { kind: "script", path: "picks/a.tease" },
          { kind: "script", path: "picks/b.tease" },
        ],
      },
      chosen: index(1),
      shown: "b",
      observed: "say",
      before: [run],
      after: RUN_AFTER_WAIT,
      drawsBefore: 0,
    },
    {
      kind: "glob",
      place: "statement",
      files: gotoGlob,
      site: siteOf(gotoGlob, "main.tease", "goto"),
      support: GLOB_SUPPORT,
      chosen: index(1),
      shown: "b",
      observed: "say",
      before: [run],
      after: RUN_AFTER_WAIT,
      drawsBefore: 0,
    },
  ];
})();

/** The blocking `timer` statement, beside `wait`, at a statement. */
const BLOCKING_TIMER: DrawCase = (() => {
  const files = { "main.tease": lines("wait 1 ms", "timer (1..=3) s", "exit") };
  return {
    kind: "duration",
    place: "statement",
    files,
    site: siteOf(files, "main.tease", "1..=3"),
    support: RANGE,
    chosen: num(3),
    shown: "3000",
    observed: "requested",
    before: [run],
    after: RUN_AFTER_WAIT,
    drawsBefore: 0,
  };
})();

export const CASES: readonly DrawCase[] = [
  ...EXPRESSIONS.flatMap(expressionCases),
  ...STATEMENTS.flatMap(statementCases),
  ...REPEATS,
  ...START_VALUES,
  ...PREPARED,
  ...TRANSFER_FORMS,
  BLOCKING_TIMER,
];

const STATEMENT_KINDS: readonly RandomDrawKind[] = ["tagQuery", "glob"];
const FUNCTION_START =
  "a start value cannot call a function, so no random function, `shuffle()` or `timer(...)` runs there";
const ROUNDS_ONLY =
  "a repeat round is drawn where its round ends: at catch-up, a `remaining` set to zero or a pause";
const NO_KEY =
  "a prepared path's own draw is its `.random()` step or a key, and this kind gives no index or dict key the compiler admits; nested in a key's `${…}` it is drawn as in any expression (chosen-outcomes-host.test.ts)";

/** Each kind and place that has no case, with the reason. */
export const IMPOSSIBLE: readonly Impossible[] = [
  ...STATEMENT_KINDS.flatMap((kind) =>
    (["staged say", "function default", "start value"] as const).map((place) => ({
      kind,
      place,
      reason: "`showImage`, `goto` and `call` are statements, which no expression holds",
    })),
  ),
  ...(
    [
      "random",
      "chance",
      "randomInteger",
      "randomWeighted",
      "randomNormal",
      "randomBeta",
      "randomPert",
      "shuffle",
      "duration",
    ] as const
  ).map((kind) => ({ kind, place: "start value" as const, reason: FUNCTION_START })),
  ...(
    [
      "statement",
      "staged say",
      "function default",
      "start value",
      "prepared path",
      "method receiver",
    ] as const
  ).map((place) => ({ kind: "timerRepeat" as const, place, reason: ROUNDS_ONLY })),
  ...(
    [
      "random",
      "chance",
      "randomNormal",
      "randomBeta",
      "randomPert",
      "shuffle",
      "duration",
      "tagQuery",
      "glob",
    ] as const
  ).flatMap((kind) =>
    (["prepared path", "method receiver"] as const).map((place) => ({
      kind,
      place,
      reason: NO_KEY,
    })),
  ),
  ...(
    [
      "random",
      "chance",
      "randomInteger",
      "randomWeighted",
      "randomNormal",
      "randomBeta",
      "randomPert",
      "collectionRandom",
      "interpolation",
      "shuffle",
      "duration",
      "tagQuery",
      "glob",
    ] as const
  ).flatMap((kind) =>
    (
      [
        "catch-up in observeTime",
        "catch-up in a run",
        "catch-up in reportMediaLoad",
        "remaining set to zero",
        "pause of a due timer",
      ] as const
    ).map((place) => ({
      kind,
      place,
      reason:
        "catch-up and a timer handle draw only a repeat round; a block they release runs at the next run",
    })),
  ),
];
