// A sample of the errors at a function's transfer (#4016): each transfer form by ten written types and fourteen value
// forms, written or read, a default reading an earlier parameter, and a bare `return`, a function's end and both, by
// written type (V30 §§11, 13, 17). Its run compared each member's answer on the candidate route with today's checker's.
const FORMS = {
  argument: (t, v) => `function use(p: ${t}) {\n  say "x"\n}\nuse(${v})\nexit\n`,
  named: (t, v) =>
    `function use(a: integer, p: ${t} = ${DEFAULTS[t]}) {\n  say "x"\n}\nuse(1, p: ${v})\nexit\n`,
  default: (t, v) => `function use(p: ${t} = ${v}) {\n  say "x"\n}\nuse()\nexit\n`,
  returned: (t, v) => `function read: ${t} {\n  return ${v}\n}\nlet r = read()\nexit\n`,
};
const NO_VALUE = {
  bare: (t) =>
    `function read(n: integer): ${t} {\n  if n > 1 {\n    return\n  }\n  return ${DEFAULTS[t]}\n}\nlet r = read(2)\nexit\n`,
  end: (t) =>
    `function read(n: integer): ${t} {\n  if n > 1 {\n    return ${DEFAULTS[t]}\n  }\n}\nlet r = read(2)\nexit\n`,
  bareAndEnd: (t) =>
    `function read(n: integer): ${t} {\n  if n == 1 {\n    return\n  }\n  if n == 2 {\n    return\n  }\n}\nlet r = read(2)\nexit\n`,
};
const DEFAULTS = {
  integer: "1",
  number: "1.5",
  string: '"d"',
  boolean: "true",
  duration: "1 s",
  "integer?": "null",
  "list[integer]": "[1]",
  "set[integer]": "set[1]",
  "dict[string, integer]": "dict{ a: 1 }",
  "list[integer]?": "null",
};
const VALUES = {
  integer: "2",
  number: "2.5",
  string: '"t"',
  boolean: "false",
  duration: "2 s",
  null: "null",
  list: "[2]",
  textList: '["t"]',
  object: "{ a: 2 }",
  grouped: '(("t"))',
  // (V30's error where today's checker plans: an identity call, r4-452, and a host value's fixed result, r4-463)
  identity: 'identity("t")',
  hostFixed: "hostValue.trim()",
  // (kinds without parts: a range, a speaker)
  range: "1..3",
  speaker: "vera",
};
const PRELUDE = {
  identity: "function identity(x) {\n  return x\n}\n",
  speaker: 'speaker vera { name: "Vera" }\n',
};
/** A default that reads an earlier parameter, written as the value's type, given the value by the call. */
const READ_TYPES = {
  integer: "integer",
  number: "number",
  string: "string",
  boolean: "boolean",
  duration: "duration",
  null: "integer?",
  list: "list[integer]",
  textList: "list[string]",
  object: "object",
};
const defaultRead = (t, a, v) =>
  `function use(a: ${a}, p: ${t} = a) {\n  say "x"\n}\nuse(${v})\nexit\n`;
const SHAPES = {
  literal: (source) => source,
  read: (source, v) =>
    `let v = ${v}\n` +
    source
      .replace(`use(${v})`, "use(v)")
      .replace(`p: ${v})`, "p: v)")
      .replace(`return ${v}\n`, "return v\n"),
};

export const cases = (() => {
  const types = Object.keys(DEFAULTS);
  const out = [];
  for (const [form, make] of Object.entries(FORMS))
    for (const t of types)
      for (const [kind, v] of Object.entries(VALUES))
        for (const [shape, wrap] of Object.entries(SHAPES)) {
          // (a default's read is of an earlier parameter, `defaultRead` below, not of a file's variable)
          if (form === "default" && shape === "read") continue;
          out.push([`${form}|${t}|${kind}|${shape}`, (PRELUDE[kind] ?? "") + wrap(make(t, v), v)]);
        }
  for (const [form, make] of Object.entries(NO_VALUE))
    for (const t of types) out.push([`${form}|${t}|none|-`, make(t)]);
  for (const t of types)
    for (const [kind, a] of Object.entries(READ_TYPES))
      out.push([`defaultRead|${t}|${kind}|-`, defaultRead(t, a, VALUES[kind])]);
  const values = Object.keys(VALUES).length;
  const expected =
    types.length *
    (values * 2 * 3 + values + Object.keys(NO_VALUE).length + Object.keys(READ_TYPES).length);
  if (out.length !== expected)
    throw new Error(`transfer-error-members.mjs: ${out.length} of ${expected} cases`);
  return out;
})();
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node <evidence>/scripts/transfer-members.mjs cases <evidence>/round3/members.json && node tools/probe.mjs --route --globals hostValue --cases <evidence>/round3/members.json",
      "<evidence>/round3/ (#4016)",
    ],
  ],
  sources: 1100,
  sha256: "e8bcd14c4d32043de4aa018d7ca3027cc2ab686c050946999388ebb5db0e0cda",
};
