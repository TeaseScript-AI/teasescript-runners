import assert from "node:assert/strict";
import baseTest from "node:test";
import { calendarDuration, wholeDuration } from "../../../src/duration.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import { compileProject } from "../../../src/compiler.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import {
  BUILT_IN_SPEAKER_PROPERTIES,
  GENDER_TERMS,
  SPEAKER_NAME_LISTS,
} from "../../../src/speaker-terms.js";
import {
  VALUE_KIND_NAMES,
  VALUE_KINDS,
  type ValueKind,
  valueKindOf,
} from "../../../src/values/value-kinds.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { describeShownValue, shownChoice } from "../../../src/runtime/values/value-types.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A speaker's built-in field, term and name list takes only the values V30 gives it, checked where the field is set: at
// its declaration and at a store, from host data or storage, where a change adds to a name list it holds, and where a
// save is read (#4597, #4621, #4641, #4771; V30 §12, §16, §37).

/** A value of each kind that host data or storage can hand in: every kind without an identity (V30 §25). */
const VALUES: Readonly<Partial<Record<ValueKind, SerializableRuntimeValue>>> = {
  integer: 5,
  number: 2.5,
  string: "a",
  boolean: true,
  duration: wholeDuration(2000),
  calendarDuration: calendarDuration({ months: 0, days: 1, milliseconds: 0 }),
  angle: { kind: "angle", degrees: 90 },
  date: { kind: "date", year: 2026, month: 10, day: 4 },
  time: { kind: "time", hour: 14, minute: 30, second: 0, millisecond: 0 },
  datetime: {
    kind: "datetime",
    year: 2026,
    month: 10,
    day: 4,
    hour: 14,
    minute: 30,
    second: 0,
    millisecond: 0,
  },
  absoluteDateTime: { kind: "absoluteDateTime", epochMilliseconds: 0 },
  script: { kind: "script", path: "main.tease" },
  regex: { kind: "regex", source: "x+", flags: "i" },
  range: { kind: "range", start: 1, end: 3, inclusive: true },
  list: { kind: "list", items: ["a"] },
  set: { kind: "set", items: [] },
  dict: { kind: "dict", entries: [] },
  object: { kind: "object", properties: [] },
  null: null,
};

const list = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
  kind: "list",
  items,
});

/** Values beside one of each kind that some field takes or refuses by more than its kind. */
const MORE: readonly SerializableRuntimeValue[] = [
  "bubble",
  "prose",
  "Bubble",
  list(),
  list("a", "b"),
  list("a", 3),
  list(list("a")),
  list("a", null),
];

/** What a name or title shows: text, numbers, booleans, null, durations, angles, dates and times, scripts, regexes. */
const SHOWN: readonly ValueKind[] = [
  "integer",
  "number",
  "string",
  "boolean",
  "duration",
  "calendarDuration",
  "angle",
  "date",
  "time",
  "datetime",
  "absoluteDateTime",
  "script",
  "regex",
  "null",
];

/** The kinds `toJson` cannot write (V30 §35, "JSON and Base64"); a name or title shows them instead. */
const NO_JSON: readonly ValueKind[] = ["calendarDuration", "range", "script", "regex"];

/** A refusal: its code and the sentence its message begins with. */
type Refusal = { readonly code: string; readonly sentence: string };

/** What a field does with a value where it is set: `null` where it takes it, else its refusal. */
type Rule = (value: SerializableRuntimeValue) => Refusal | null;

/** A name or title, which takes what text shows (V30 §16). */
const shown =
  (field: string): Rule =>
  (value) => {
    const kind = valueKindOf(value);
    if (SHOWN.includes(kind)) return null;
    return {
      code: "TSR058",
      sentence:
        kind === "list"
          ? `A list cannot be the speaker's ${field}. Select one element with "\${list}" or list.random().`
          : `The speaker's ${field} cannot be ${VALUE_KINDS[kind].description}.`,
    };
  };

/** A typed place that takes the kinds `takes`, which it names as `holds`. */
const typed =
  (field: string, takes: readonly ValueKind[], holds: string): Rule =>
  (value) =>
    takes.includes(valueKindOf(value))
      ? null
      : {
          code: "TSR058",
          sentence: `Property 'host.${field}' holds ${holds}, so it cannot take ${describeShownValue(value)}.`,
        };

/** `presentation`: "bubble", "prose" or null, as V30 §37 gives it; other text fails as a message's mode does. */
const presentation: Rule = (value) =>
  typeof value === "string"
    ? value === "bubble" || value === "prose"
      ? null
      : {
          code: "TSR050",
          sentence: `A message's presentation must be "bubble" or "prose", but this is ${shownChoice(value)}.`,
        }
    : typed("presentation", ["string", "null"], "text (string) or null")(value);

/** A name list: a `list[string]` (V30 §37), empty included. */
const nameList =
  (field: string): Rule =>
  (value) => {
    if (typeof value !== "object" || value === null || value.kind !== "list")
      return typed(field, [], "a list (list[string])")(value);
    return value.items.every((item) => typeof item === "string")
      ? null
      : {
          code: "TSR058",
          sentence: `Property 'host.${field}' holds a list (list[string]), so it cannot take a list with`,
        };
  };

/**
 * Each built-in field's rule and one term's and one name list's, as their texts give them; `null` where nothing checks
 * the field where it is set.
 */
const FIELDS: Readonly<Record<string, Rule | null>> = {
  displayName: shown("displayName"),
  title: shown("title"),
  shortTitle: shown("shortTitle"),
  firstName: shown("firstName"),
  lastName: shown("lastName"),
  alias: typed("alias", ["string"], "text (string)"),
  font: typed("font", ["string", "null"], "text (string) or null"),
  avatar: typed("avatar", ["string", "null"], "text (string) or null"),
  presentation,
  bubble: typed("bubble", ["object", "null"], "an object or null"),
  prose: typed("prose", ["object", "null"], "an object or null"),
  defaultSaySkippable: (value) =>
    typeof value === "boolean"
      ? null
      : {
          code: "TSR050",
          sentence: `Speaker property 'defaultSaySkippable' must be true or false (boolean), but this is ${describeShownValue(value)}.`,
        },
  heShe: typed("heShe", ["string"], "text (string)"),
  petNames: nameList("petNames"),
  // (the runtime drops a colour it cannot read, #4622; `gender` waits on #2819)
  color: null,
  gender: null,
};

/** The fields a program also shows in text, as a name or title. */
const SHOWN_FIELDS: ReadonlySet<string> = new Set([
  "displayName",
  "title",
  "shortTitle",
  "firstName",
  "lastName",
]);

type Ending = { readonly code: string; readonly line: number; readonly message: string } | null;

/** What a `load` of an absent key gives `field`: `null`, or for `alias`, whose null is a compile error, `""`. */
function absent(field: string): SerializableRuntimeValue {
  return field === "alias" ? "" : null;
}

/**
 * The program for `field` at `site`, fed by `origin`, with the line where the field is set. It says the field and the
 * value it was given (`given`): a name or title shown, then both written by `toJson`.
 */
function program(field: string, site: "declaration" | "store", origin: "host" | "stored") {
  const value = origin === "host" ? "h" : `load(key, default: ${JSON.stringify(absent(field))})`;
  const isShown = SHOWN_FIELDS.has(field);
  const lines = [
    'global key = "k"',
    site === "declaration" ? `speaker host { ${field}: ${value} }` : "speaker host { custom: 0 }",
    ...(site === "store" ? [`host.${field} = ${value}`] : []),
    `let given = ${value}`,
    ...(isShown ? [`say "\${host.${field}}"`, 'say "${given}"'] : []),
    "say toJson(host)",
    "say toJson(given)",
    "exit",
  ];
  return { source: lines.join("\n"), line: site === "declaration" ? 1 : 2 };
}

/** `source` compiled for the host's `h`, and a fresh session of its build. */
async function sessions(source: string) {
  const result = compileProject([{ path: "main.tease", source }], { globals: ["h"] });
  const errors = result.diagnostics.filter((diagnostic) => diagnostic.severity === "error");
  assert.deepEqual(errors, [], source);
  const plan = result.plan!;
  const build = await loadPlay(plan, generateJavaScript(plan));
  return {
    plan,
    build,
    fresh: (options: FreshRuntimeOptions) => createFreshGeneratedSession(build, options),
  };
}

/** `session` run through its waits and reading times: the text of each say, and its failure's code, line and message. */
function play(session: GeneratedRuntimeSession): {
  readonly said: readonly string[];
  readonly end: Ending;
} {
  const said: string[] = [];
  for (let turn = 0; turn < 10; turn += 1) {
    for (const event of session.run().events) if (event.kind === "say") said.push(event.text);
    const action = session.view().foregroundAction;
    if (action === null || (action.kind !== "delay" && action.kind !== "chatPacingGate")) break;
    session.observeTime(action.deadlineMs);
  }
  const failure = session.view().failure;
  const end =
    failure === null
      ? null
      : { code: failure.code, line: failure.span.start.line, message: failure.message };
  return { said, end };
}

/** Whether `said` shows the field as given: a name or title's text, and both `toJson`s where it writes the kind. */
function keeps(field: string, value: SerializableRuntimeValue, said: readonly string[]): boolean {
  const isShown = SHOWN_FIELDS.has(field);
  if (isShown && said[0] !== said[1]) return false;
  if (NO_JSON.includes(valueKindOf(value))) return said.length === 2;
  const [host, given] = said.slice(isShown ? 2 : 0);
  if (host === undefined || given === undefined) return false;
  const written: unknown = JSON.parse(host);
  if (typeof written !== "object" || written === null || !(field in written)) return false;
  return (
    JSON.stringify(new Map(Object.entries(written)).get(field)) ===
    JSON.stringify(JSON.parse(given))
  );
}

/** Whether `end` is `refusal` at `line`: its code, and a message that is its sentence or goes on from it. */
function refusedAt(end: Ending, line: number, refusal: Refusal): boolean {
  return (
    end !== null &&
    end.line === line &&
    end.code === refusal.code &&
    (end.message === refusal.sentence || end.message.startsWith(`${refusal.sentence} `))
  );
}

const KINDS = VALUE_KIND_NAMES.filter((kind) => VALUES[kind] !== undefined || kind === "null");
const CASES: readonly SerializableRuntimeValue[] = [
  ...KINDS.map((kind) => VALUES[kind] ?? null),
  ...MORE,
];

test("every kind a host or storage can give is one of the values a field may be tried with", () => {
  // Every kind but those with an identity (a speaker, a handle), which exist only in the session (V30 §25).
  assert.deepEqual(
    VALUE_KIND_NAMES.filter((kind) => VALUE_KINDS[kind].equality !== "identity"),
    KINDS,
  );
  // Every built-in field is played, with one term and one name list.
  assert.deepEqual(
    Object.keys(FIELDS).sort(),
    [...BUILT_IN_SPEAKER_PROPERTIES, "heShe", "petNames"].sort(),
  );
});

test("a speaker's field given a value it does not take fails where it is set, from host data or storage", async () => {
  const wrong: string[] = [];
  const played = new Set<string>();
  for (const [field, rule] of Object.entries(FIELDS))
    for (const site of ["declaration", "store"] as const)
      for (const origin of ["host", "stored"] as const) {
        const { source, line } = program(field, site, origin);
        const made = await sessions(source);
        for (const [at, value] of CASES.entries()) {
          // (storage holds no null: an absent key gives the load's default)
          const options: FreshRuntimeOptions =
            origin === "host"
              ? { globals: { h: value } }
              : {
                  globals: { h: null },
                  scriptStorage: value === null ? [] : [{ key: "k", value }],
                };
          const given = origin === "stored" && value === null ? absent(field) : value;
          const refusal = rule === null ? null : rule(given);
          const name = `${field} ${site} ${origin} ${at}`;
          played.add(name);
          const { said, end } = play(made.fresh(options));
          if (refusal !== null) {
            if (!refusedAt(end, line, refusal)) wrong.push(`${name}: ${JSON.stringify(end)}`);
          } else if (end !== null && end.line === line)
            wrong.push(`${name}: ${JSON.stringify(end)}`);
          // A checked field keeps a value it takes as given (a colour the runtime cannot read is dropped, #4622).
          else if (rule !== null && !keeps(field, given, said))
            wrong.push(`${name}: ${JSON.stringify(said)}`);
        }
      }
  assert.deepEqual(wrong, []);
  assert.equal(played.size, Object.keys(FIELDS).length * 2 * 2 * CASES.length);
});

test("every term and name list refuses a value that is not text where it is set", async () => {
  const wrong: string[] = [];
  const names = [...GENDER_TERMS.keys(), ...SPEAKER_NAME_LISTS];
  for (const field of names) {
    const made = await sessions(`speaker host { ${field}: h }\nsay toJson(host)\nexit`);
    const value = SPEAKER_NAME_LISTS.has(field) ? list("a", 3) : 3;
    const { end } = play(made.fresh({ globals: { h: value } }));
    if (end?.code !== "TSR058" || end.line !== 0 || !end.message.includes(`host.${field}'`))
      wrong.push(`${field}: ${JSON.stringify(end)}`);
  }
  assert.deepEqual(wrong, []);
  assert.equal(names.length, 28);
});
test("a save restores a speaker's field holding each value it takes, which plays on as given", async () => {
  const wrong: string[] = [];
  for (const [field, rule] of Object.entries(FIELDS)) {
    if (rule === null) continue;
    // (a name or title is also shown, which `toJson` cannot write of some kinds it takes)
    const isShown = SHOWN_FIELDS.has(field);
    const source = [
      `speaker host { ${field}: h }`,
      "wait 1 s",
      ...(isShown ? [`say "\${host.${field}}"`] : []),
      "say toJson(host)",
      "exit",
    ].join("\n");
    const made = await sessions(source);
    for (const [at, value] of CASES.entries()) {
      if (rule(value) !== null) continue;
      const session = made.fresh({ globals: { h: value } });
      session.run();
      const restored = restoreGeneratedSession(made.build, session.exportSave());
      // The restored session plays on to its next message as one that was not saved.
      const given = made.fresh({ globals: { h: value } });
      given.run();
      const [on, from] = [play(restored), play(given)];
      if (on.said.length === 0 || JSON.stringify(on) !== JSON.stringify(from))
        wrong.push(`${field} ${at}: ${JSON.stringify(on)} against ${JSON.stringify(from)}`);
    }
  }
  assert.deepEqual(wrong, []);
});

/** The receivers of a name list that a change in place reaches: the speaker's name, and two the compiler does not type. */
const RECEIVERS = {
  name: (field: string) => `guide.${field}`,
  list: (field: string) => `cast[0].${field}`,
  parameter: (field: string) => `x.${field}`,
} as const;

/**
 * The changes that add to a list in place (`LIST_METHODS`' `adds` rows, the index store and `+=`), with `h` added, and
 * what each leaves in a name list that held `["dear"]` where `h` is text.
 */
const ADDING: Readonly<
  Record<
    string,
    {
      readonly write: (receiver: string) => string;
      readonly left: (h: string) => readonly string[];
      /** Whether a refusal gives a fix hint: for a value written as the change's own expression, not a batch's (#1683). */
      readonly hinted: boolean;
    }
  >
> = {
  index: { write: (receiver) => `${receiver}[0] = h`, left: (h) => [h], hinted: true },
  append: { write: (receiver) => `${receiver} += [h]`, left: (h) => ["dear", h], hinted: false },
  add: { write: (receiver) => `${receiver}.add(h)`, left: (h) => ["dear", h], hinted: true },
  addAll: {
    write: (receiver) => `${receiver}.addAll(["ok", h])`,
    left: (h) => ["dear", "ok", h],
    hinted: false,
  },
  appendBatch: {
    write: (receiver) => `${receiver} += ["ok", h]`,
    left: (h) => ["dear", "ok", h],
    hinted: false,
  },
};

/**
 * `source` played with the host's `h`, plainly and, where `restore`, restored from its save at its wait: what each says
 * and its failure, or the reason it gives no save.
 */
async function changePlays(source: string, h: SerializableRuntimeValue, restore = true) {
  const made = await sessions(source);
  const once = play(made.fresh({ globals: { h } }));
  if (!restore) return { once, resumed: null };
  const atWait = made.fresh({ globals: { h } });
  atWait.run();
  let resumed: ReturnType<typeof play> | string;
  try {
    resumed = play(restoreGeneratedSession(made.build, atWait.exportSave()));
  } catch (error) {
    resumed = `save or replay failed: ${String(error)}`;
  }
  return { once, resumed };
}

/** `source` played once with the host's `h`: what it says and its failure. */
async function onePlay(source: string, h: SerializableRuntimeValue) {
  return play((await sessions(source)).fresh({ globals: { h } }));
}

test("a change that adds to a speaker's name list in place takes only text, through any receiver, and the list saves and resumes", async () => {
  const wrong: string[] = [];
  const played = new Set<string>();
  for (const field of SPEAKER_NAME_LISTS)
    for (const [receiverName, receiver] of Object.entries(RECEIVERS))
      for (const [changeName, change] of Object.entries(ADDING)) {
        const line =
          receiverName === "parameter"
            ? `function changeIt(x) {\n  ${change.write(receiver(field))}\n}\nchangeIt(guide)`
            : change.write(receiver(field));
        const source = [
          `speaker guide { ${field}: ["dear"] }`,
          "let cast = [guide]",
          line,
          "wait 1 s",
          `say toJson(guide.${field})`,
          "exit",
        ].join("\n");
        const at = receiverName === "parameter" ? 3 : 2;
        for (const h of ["pal", 3, null] as const) {
          // (a change refused at its line has no wait to save at)
          const { once, resumed } = await changePlays(source, h, typeof h === "string");
          const name = `${field} ${receiverName} ${changeName} ${String(h)}`;
          played.add(name);
          if (typeof h === "string") {
            // (a change that takes text reaches the wait, saves, restores and plays on as without a save)
            const expected = JSON.stringify(change.left(h));
            if (once.end !== null || once.said.join() !== expected)
              wrong.push(`${name}: ${JSON.stringify(once)}`);
            else if (JSON.stringify(resumed) !== JSON.stringify(once))
              wrong.push(`${name} resumed: ${JSON.stringify(resumed)}`);
          } else if (
            once.end?.code !== "TSR058" ||
            once.end.line !== at ||
            !once.end.message.includes(`'guide.${field}'`) ||
            (receiverName !== "name" && !once.end.message.startsWith("An element of")) ||
            / (To use the value as text|Check that the value is not null first)/u.test(
              once.end.message,
            ) !== change.hinted
          )
            wrong.push(`${name}: ${JSON.stringify(once.end)}`);
        }
      }
  assert.deepEqual(wrong, []);
  assert.equal(
    played.size,
    SPEAKER_NAME_LISTS.size * Object.keys(RECEIVERS).length * Object.keys(ADDING).length * 3,
  );
});

/** The speaker `guide`'s property `field` in the save of `session`'s state, as JSON text; `""` without one. */
function heldJson(session: GeneratedRuntimeSession, field: string): string {
  const data: unknown = JSON.parse(session.exportSave());
  let found = "";
  const walk = (node: unknown): void => {
    if (node === null || typeof node !== "object") return;
    if ("identifier" in node && node.identifier === "guide" && "properties" in node) {
      const properties = node.properties;
      if (Array.isArray(properties))
        for (const property of properties)
          if (typeof property === "object" && property?.name === field)
            found = JSON.stringify(property.value);
    }
    for (const child of Object.values(node)) walk(child);
  };
  walk(data);
  return found;
}

test("a change that adds nothing to a speaker's name list, a change of another list, and a batch with a value that is not text leave the list as the text gives it", async () => {
  const wrong: string[] = [];
  // (one per removal, clear or reorder branch of `LIST_METHODS`, on a list the compiler does not type)
  const notAdding: Readonly<Record<string, readonly string[]>> = {
    'remove("dear")': ["ok"],
    "removeAt(0)": ["ok"],
    "removeFirst()": ["ok"],
    "clear()": [],
    "sort()": ["dear", "ok"],
    "reverse()": ["ok", "dear"],
  };
  for (const [change, left] of Object.entries(notAdding)) {
    const source = `speaker guide { petNames: ["dear", "ok"] }\nlet cast = [guide]\ncast[0].petNames.${change}\nsay toJson(guide.petNames)\nexit`;
    const once = await onePlay(source, null);
    if (once.end !== null || once.said.join() !== JSON.stringify(left))
      wrong.push(`${change}: ${JSON.stringify(once)}`);
  }
  // A custom list and a copy of a name list are no name list: a change of either runs, and the speaker's name list stays
  // as it was.
  const custom = `speaker guide {\n  custom: ["c"]\n  petNames: ["dear"]\n}\nlet cast = [guide]\ncast[0].custom.add(h)\nsay toJson(guide.custom)\nsay toJson(guide.petNames)\nexit`;
  const copied = `speaker guide { petNames: ["dear"] }\nlet cast = [guide]\nlet copy = cast[0].petNames\ncopy.add(h)\nsay toJson(copy)\nsay toJson(guide.petNames)\nexit`;
  for (const [label, source, changed] of [
    ["custom", custom, '["c",3]'],
    ["copy", copied, '["dear",3]'],
  ] as const) {
    const once = await onePlay(source, 3);
    if (once.end !== null || once.said[0] !== changed)
      wrong.push(`${label} changed list: ${JSON.stringify(once)}`);
    if (once.said[1] !== '["dear"]' || once.said.length !== 2)
      wrong.push(`${label} name list: ${JSON.stringify(once.said)}`);
  }
  // A batch whose last element is no text adds none of it, and its sentence gives no fix hint for that element (#1683).
  for (const change of ['addAll(["ok", h])', '+= ["ok", h]']) {
    const write = change.startsWith("+=")
      ? `cast[0].petNames ${change}`
      : `cast[0].petNames.${change}`;
    const made = await sessions(
      `speaker guide { petNames: ["dear"] }\nlet cast = [guide]\n${write}\nexit`,
    );
    const session = made.fresh({ globals: { h: 3 } });
    const { end } = play(session);
    const held = heldJson(session, "petNames");
    if (
      end?.code !== "TSR058" ||
      end.message !== "An element of 'guide.petNames' holds text (string), so it cannot take 3." ||
      held !== JSON.stringify(list("dear"))
    )
      wrong.push(`${change}: ${JSON.stringify(end)} ${held}`);
  }
  assert.deepEqual(wrong, []);
});

test("a change of a name list prepared before a wait that replaces the list changes the replacement, which takes only text, plainly and restored at the wait", async () => {
  const wrong: string[] = [];
  for (const [label, change] of [
    ["argument", "cast[0].petNames.add(later(h))"],
    ["right side", "cast[0].petNames[0] = later(h)"],
  ] as const) {
    const source = [
      `speaker guide { petNames: ["dear"] }`,
      "let cast = [guide]",
      "function later(given) {",
      '  guide.petNames = ["new"]',
      "  wait 1 s",
      "  return given",
      "}",
      change,
      "say toJson(guide.petNames)",
      "exit",
    ].join("\n");
    const expected = label === "argument" ? '["new","pal"]' : '["pal"]';
    for (const h of ["pal", 3] as const) {
      const { once, resumed } = await changePlays(source, h);
      const name = `${label} ${String(h)}`;
      for (const [arm, result] of [
        ["plain", once],
        ["restored", resumed],
      ] as const) {
        if (result === null || typeof result === "string")
          wrong.push(`${name} ${arm}: ${String(result)}`);
        else if (
          typeof h === "string"
            ? result.end !== null || result.said.join() !== expected
            : result.end?.code !== "TSR058" || result.end.line !== 7
        )
          wrong.push(`${name} ${arm}: ${JSON.stringify(result)}`);
      }
    }
  }
  assert.deepEqual(wrong, []);
});
