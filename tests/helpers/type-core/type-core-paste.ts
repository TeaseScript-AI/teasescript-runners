import type { Expression, FunctionParameter, SwitchCase } from "../../../src/ast.js";
import { compileProject } from "../../../src/compiler.js";
import { lazyDefaultArgument } from "../../../src/lazy-defaults.js";
import { parse } from "../../../src/parser.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import type { GeneratedSessionView } from "../../../src/runtime/chain/host-operations.js";
import type {
  GeneratedEvent,
  GeneratedRuntimeSession,
} from "../../../src/runtime/chain/session.js";
import type { SourceSpan } from "../../../src/source.js";
import { analyseCore } from "../../../src/type-inference/core/answers.js";
import { coreMessage, messageSource } from "../../../src/type-inference/core/messages.js";
import { coreRequest } from "../type-core-analysis.js";
import { emittedSession } from "./emitted-build.js";

/*
 * long-comment -- what the paste family pastes where and which checker decides each form, which the generator cannot show
 * The paste family (#1241): every code form a fix offers, pasted at its own position in the source it was offered for,
 * compiles and runs. Each case is an offer's erroneous expression (`OFFERS`, with the setup its receiver or list needs,
 * the element and value kinds varied) at one site (`SITES`: a declaration, typed or not, a store, an operand per
 * operator class, an argument, a condition, an interpolation, an element, a receiver, a count, a loop's iterable, a
 * range's bound, a side of `otherwise`, a default, a variable or a parameter without a type, as its reads take it, also
 * in a compound assignment). A pasted form compiles and runs to its end through the pasted code, answered where it asks
 * (#1586). The parity test samples this family; the full matrix runs outside CI.
 */

/** An erroneous expression a fix offers code for, with the lines before it that make it so. */
export interface Offer {
  readonly name: string;
  readonly setup: string;
  readonly expression: string;
}

/**
 * A site an expression stands at: the lines around it, `@` where it stands, and the lines before it; an operand or a
 * receiver takes an operation in parentheses, so it stays the site's own expression.
 */
export interface Site {
  readonly name: string;
  readonly before: string;
  readonly line: string;
  readonly operand?: true;
}

/** The element and value kinds a list's or a dict's offers vary, as literals of each. */
const ELEMENTS: readonly (readonly [string, string])[] = [
  ["text", '"a"'],
  ["integer", "1"],
  ["number", "1.5"],
  ["boolean", "true"],
  ["duration", "1 s"],
  ["object", "{n: 1}"],
  ["list", "[1]"],
  ["set", "set[1]"],
];

/** An object that may be null, as a variable, a list's element, a dict's value or a property holds it; one that is there. */
const RECEIVERS: readonly (readonly [string, string, string])[] = [
  [
    "object or null",
    'let boxes = [{n: 2, text: "hello", items: [1]}, null]\nlet maybe = boxes[1]',
    "maybe",
  ],
  ["null element", 'let boxes = [{n: 2, text: "hello", items: [1]}, null]', "boxes[1]"],
  [
    "dict[string, null] value",
    'let maybe = dict{a: {n: 2, text: "hello", items: [1]}, b: null}.values.random()',
    "maybe",
  ],
  [
    "null property",
    'let boxes = [{n: 2, text: "hello", items: [1]}, null]\nlet outer = {inner: boxes[1]}',
    "outer.inner",
  ],
  ["object", 'let fine = {n: 2, text: "hello", items: [1]}', "fine"],
];

/** The offers: each fix's code form, on receivers and lists of each element kind. */
const OFFERS: readonly Offer[] = [
  { name: "text size", setup: 'let t = "hello"', expression: "t.size" },
  { name: "nested text size", setup: 'let box = {label: "hello"}', expression: "box.label.size" },
  { name: "element text size", setup: 'let items = ["hello"]', expression: "items[0].size" },
  { name: "text toUpperCase", setup: 'let t = "hello"', expression: "t.toUpperCase()" },
  { name: "text length call", setup: 'let t = "hello"', expression: "t.length()" },
  { name: "text trim", setup: 'let t = " hello "', expression: "t.trim" },
  { name: "dict value trim", setup: 'let d = dict{a: " hello "}', expression: 'd["a"].trim' },
  { name: "angle degrees", setup: "let a = 90 deg", expression: "a.degrees" },
  { name: "dict missing key", setup: "let d = dict{k: 1}", expression: "d.missing" },
  {
    name: "missing key's trim",
    setup: 'let d = dict{a: " hello "}',
    expression: 'd["missing"].trim',
  },
  { name: "absent property's size", setup: 'let door = {a: "hello"}', expression: "door.b.size" },
  // (a list a fix reads by a dict's key or a list's index, there or not, #1296)
  ...[
    ["dict{found: [1]}", 'd["absent"]'],
    ["dict{found: [1]}", 'd["found"]'],
    ["[[1]]", "d[5]"],
    ["[[1]]", "d[0]"],
  ].flatMap(([value, list]): Offer[] => [
    { name: `${list} + element`, setup: `let d = ${value}`, expression: `${list} + 2` },
    { name: `element + ${list}`, setup: `let d = ${value}`, expression: `2 + ${list}` },
  ]),
  // (a receiver that may be null: an object-or-null variable, a list element, a dict value, a nested property, and one
  // that is there; a member's and a list's form over it, #1296)
  ...RECEIVERS.flatMap(([kind, setup, receiver]): Offer[] => [
    { name: `${kind}'s text size`, setup, expression: `${receiver}.text.size` },
    { name: `${kind}'s items + element`, setup, expression: `${receiver}.items + 2` },
  ]),
  ...ELEMENTS.flatMap(([kind, value]): Offer[] => [
    { name: `join of ${kind}`, setup: `let items = [${value}]`, expression: "items.join" },
    {
      name: `nested join of ${kind}`,
      setup: `let box = {items: [${value}]}`,
      expression: "box.items.join",
    },
    { name: `dict of ${kind}`, setup: `let d = dict{k: ${value}}`, expression: "d.k" },
  ]),
  ...ELEMENTS.flatMap(([kind, value]): Offer[] =>
    [...ELEMENTS.slice(0, 3), ["object", '{n: "x"}'] as const].flatMap(
      ([joined, element]): Offer[] => [
        {
          name: `list of ${kind} + ${joined}`,
          setup: `let xs = [${value}]`,
          expression: `xs + ${element}`,
        },
        {
          name: `${joined} + list of ${kind}`,
          setup: `let xs = [${value}]`,
          expression: `${element} + xs`,
        },
      ],
    ),
  ),
  { name: "list + range", setup: "let xs = [1]", expression: "xs + (1..3)" },
  { name: "range + list", setup: "let xs = [1]", expression: "(1..3) + xs" },
];

/**
 * The sites that read the value as text (`trim`, `+= "x"`), where a list errs whatever its type, on the current checker
 * and on the new core.
 */
const TEXT_READS = ["untyped variable's trim", "untyped compound"];

/**
 * A list join that mixes element types, both orders, on lists of each element kind (#1272): its fix declares the
 * variable whose start value the join is, as the source writes it with the type (#1268). At every site but
 * `TEXT_READS`.
 */
const JOINS: readonly Offer[] = ELEMENTS.flatMap(([kind, value]): Offer[] => {
  const other = kind === "text" ? "1" : '"x"';
  return [
    {
      name: `list of ${kind} + [${other}]`,
      setup: `let xs = [${value}]`,
      expression: `xs + [${other}]`,
    },
    {
      name: `[${other}] + list of ${kind}`,
      setup: `let xs = [${value}]`,
      expression: `[${other}] + xs`,
    },
  ];
});

/** The sites: where the expression's value lands. */
const SITES: readonly Site[] = [
  { name: "say", before: "", line: "say @" },
  { name: "declaration", before: "", line: "let v = @\nsay v" },
  ...["string", "integer", "number", "boolean", "list[string]", "list[integer]"].map(
    (type): Site => ({ name: `${type} declaration`, before: "", line: `let v: ${type} = @` }),
  ),
  { name: "text store", before: 'let v = "x"', line: "v = @" },
  { name: "sum", before: "", line: "say @ + 1", operand: true },
  { name: "product", before: "", line: "say 2 * @", operand: true },
  { name: "comparison", before: "", line: "say @ > 2", operand: true },
  { name: "text join", before: "", line: 'say "a" + @', operand: true },
  { name: "negation", before: "", line: "say not @", operand: true },
  { name: "logic", before: "", line: "say @ and true", operand: true },
  { name: "text argument", before: "function show(p: string) {\n  say p\n}", line: "show(@)" },
  {
    name: "integer argument",
    before: "function count(p: integer) {\n  say p\n}",
    line: "count(@)",
  },
  { name: "condition", before: "", line: 'if @ {\n  say "yes"\n}' },
  { name: "interpolation", before: "", line: 'say "${@}"' },
  { name: "element", before: "", line: "let ws = [@]\nsay ws.length" },
  { name: "receiver", before: "", line: "say @.length", operand: true },
  { name: "count", before: "", line: 'repeat @ {\n  say "x"\n}' },
  { name: "wait", before: "", line: "wait @" },
  { name: "iteration", before: "", line: "for v in @ {\n  say v\n}" },
  { name: "range bound", before: "", line: "for i in 1..@ {\n  say i\n}", operand: true },
  { name: "object store", before: 'let o = {n: "x"}', line: "o = @" },
  { name: "untyped variable's trim", before: "", line: "let v = @\nsay v.trim()" },
  { name: "untyped argument", before: "function show(p) {\n  say p\n}", line: "show(@)" },
  { name: "untyped trim argument", before: "function use(p) {\n  say p.trim()\n}", line: "use(@)" },
  {
    name: "untyped sum argument",
    before: "function count(p) {\n  return p + 1\n}",
    line: "say count(@)",
  },
  { name: "untyped compound", before: "", line: 'let v = @\nv += "x"\nsay v' },
  {
    name: "untyped compound argument",
    before: 'function f(p) {\n  p += "x"\n  say p\n}',
    line: "f(@)",
  },
  { name: "fallback", before: "let n: integer? = null", line: "say n otherwise @", operand: true },
  { name: "default", before: 'let ys = ["x"]', line: "say ys.get(9, default: @)" },
  {
    name: "untyped returned argument",
    before: "function id(p) {\n  return p\n}",
    line: "let w: string = id(@)\nsay w",
  },
  // (a divisor, also through a literal's contents and an interpolation's text)
  { name: "divisor", before: "", line: "say 1 / @", operand: true },
  { name: "literal divisor", before: "", line: "say 1 / [@][0]" },
  { name: "property divisor", before: "", line: "say 1 / ({n: @}).n" },
  { name: "interpolation divisor", before: "", line: 'say 1 / toInteger("${@}", default: 1)' },
  // (an operand nested in arithmetic, a negation, a multiplication, an object's contents, an interpolation)
  { name: "minus", before: "", line: "say -@", operand: true },
  { name: "nested product", before: "", line: "say 2 * (3 * @)", operand: true },
  { name: "object contents", before: "", line: "say ({v: @ + 1}).v", operand: true },
  { name: "interpolated sum", before: "", line: 'say "${@ + 1}"', operand: true },
  // (an operand of a `say`, an ask and a button, which the presence walk enumerates)
  { name: "say operand", before: "", line: 'let shown = say("${@ + 1}", instant)' },
  { name: "ask prompt", before: "", line: 'let asked = askInteger("${@ + 1}")' },
  { name: "button label", before: "", line: 'let pressed = showButton "${@ + 1}"' },
];

/**
 * Values that may be null, whose warning's fix offers a fallback (ADR 0021 rule 1.9), at the sites that take their
 * other type: where they divide, also through a literal or an interpolation, and at a call, which reads it later.
 */
const NUMBER_SITES = [
  "integer declaration",
  "sum",
  "product",
  "comparison",
  "divisor",
  "integer argument",
  "count",
  "say operand",
  "ask prompt",
  "button label",
  "minus",
  "nested product",
  "object contents",
  "interpolated sum",
];
const NULLABLE: readonly (readonly [Offer, readonly string[]])[] = [
  // (read by an index, which may be absent: a warning's own read, which its program already performs, wrapped in
  // place; or a variable's)
  [{ name: "null element", setup: "let xs = [4, null]", expression: "xs[1]" }, NUMBER_SITES],
  [{ name: "null value", setup: "let x = [4, null].random()", expression: "x" }, NUMBER_SITES],
  ...[
    { name: "null element's length", setup: 'let xs = ["ab", null]', expression: "xs[1].length" },
    { name: "null value's length", setup: 'let x = ["ab", null].random()', expression: "x.length" },
    {
      name: "null property's length",
      setup: 'let holder = {t: ["ab", null].random()}',
      expression: "holder.t.length",
    },
    {
      name: "dict[string, null] value's length",
      setup: 'let x = dict{a: "ab", b: null}.values.random()',
      expression: "x.length",
    },
    // (a subject whose own text holds an ellipsis, which is no placeholder)
    {
      name: "null ellipsis key's length",
      setup: 'let d = dict{"...": "alpha", b: null}',
      expression: 'd["..."].length',
    },
  ].map(
    (offer) =>
      [
        offer,
        [
          "say",
          "integer declaration",
          "sum",
          "divisor",
          "literal divisor",
          "property divisor",
          "interpolation divisor",
          "integer argument",
          "untyped argument",
          "count",
        ],
      ] as const,
  ),
];

/** A value the player answers, which its store receives only after the answer (#1586); the sample takes it too. */
const ANSWERED = 'askInteger("How many?")';

/** A store's place of one written type, its start value, and values of other kinds stored into it. */
const PLACES: readonly (readonly [string, string, readonly string[]])[] = [
  [
    "duration",
    "1 s",
    [
      "3",
      "n + 1",
      "-3",
      "1.5",
      'd["found"]',
      'd["absent"]',
      "ns[0]",
      "ns[5]",
      // (such reads inside a literal and an interpolation; a literal's own property, which is there)
      '({n: d["absent"]}).n',
      "[ns[5]].length",
      'toInteger("${d["absent"]}${1}", default: 1)',
      "({n: n}).n",
      // (#1296: an operand that may be null nested in arithmetic, a negation, a multiplication, an object's
      // contents, an interpolation; and one that is there)
      "maybeN + 1",
      "-maybeN",
      "2 * (maybeN * 3)",
      "({v: maybeN + 1}).v",
      '"${maybeN}".length',
      "2 * (n * 3)",
      "({v: n + 1}).v",
      '"${n}".length',
      // (#1296: a property of a receiver that may be null, and of one that is there)
      "maybe.n",
      "boxes[1].n",
      "held.n",
      "outer.inner.n",
      "fine.n",
      // (an ask's, a `say`'s and a button's operand, read by a key or there)
      'askInteger("${d["absent"]}")',
      ANSWERED,
      '[say("${d["absent"]}", instant)].length',
      '[say("Strokes: 0", instant)].length',
      '[(showButton "${d["absent"]}")].length',
      '[(showButton "Continue")].length',
    ],
  ],
  ["angle", "1 deg", ["90", "n", 'd["absent"]', "ns[5]"]],
  ["date", 'toDate("2026-01-01")', ['"2026-10-28"', '"bad"', '"2026-02-30"', "s"]],
  ["time", 'toTime("10:00")', ['"10:30"', '"25:00"']],
  ["string", '"x"', ["5", "n", "true", "n + 1", 'd["absent"]', "ns[5]"]],
];

/** The places a value is stored into: a declaration, an assignment, a property, an element, an argument. */
const STORES: readonly ((type: string, start: string) => Site)[] = [
  (type) => ({ name: `${type} declaration`, before: "", line: `let p: ${type} = @` }),
  (type, start) => ({
    name: `${type} assignment`,
    before: `let p: ${type} = ${start}`,
    line: "p = @",
  }),
  (_, start) => ({ name: "property", before: `let box = {p: ${start}}`, line: "box.p = @" }),
  (type, start) => ({
    name: `${type} element`,
    before: `let ps: list[${type}] = [${start}]`,
    line: "ps.add(@)",
  }),
  (type) => ({
    name: `${type} argument`,
    before: `function use(p: ${type}) {\n  say p\n}`,
    line: "use(@)",
  }),
];

/** A site's line before and after its `@`. */
function around(line: string): readonly [string, string] {
  const at = line.indexOf("@");
  return [line.slice(0, at), line.slice(at + 1)];
}

/** A case: an offer at a site, its source, and the span its expression stands at. */
export interface PasteCase {
  readonly name: string;
  readonly source: string;
  readonly start: number;
  readonly end: number;
}

/**
 * The family's cases: every offer at every site, or with `sample`, every offer once, the sites in turn (each once), and
 * a store's first value and `ANSWERED`.
 */
export function pasteCases(sample = false): PasteCase[] {
  const cases: PasteCase[] = [];
  const offers = [
    ...OFFERS.map(
      (offer, index) => [offer, sample ? [SITES[index % SITES.length]!] : SITES] as const,
    ),
    ...NULLABLE.map(([offer, names], index) => {
      const sites = SITES.filter((site) => names.includes(site.name));
      return [offer, sample ? [sites[index % sites.length]!] : sites] as const;
    }),
    // (the sample at the declaration its fix declares)
    ...JOINS.map(
      (offer) =>
        [
          offer,
          SITES.filter((site) =>
            sample ? site.name === "declaration" : !TEXT_READS.includes(site.name),
          ),
        ] as const,
    ),
  ];
  for (const [offer, sites] of offers) {
    for (const site of sites) {
      const head = [offer.setup, site.before].filter((line) => line !== "").join("\n") + "\n";
      const [left, right] = around(site.line);
      const grouped = site.operand === true && offer.expression.includes(" + ");
      const start = head.length + left.length + (grouped ? 1 : 0);
      const expression = grouped ? `(${offer.expression})` : offer.expression;
      cases.push({
        name: `${offer.name} at ${site.name}`,
        source: `${head}${left}${expression}${right}\nexit\n`,
        start,
        end: start + offer.expression.length,
      });
    }
  }
  // (a store's value at each place of each written type: a declaration, an assignment, a property, an element, an
  // argument)
  PLACES.forEach(([type, start, values], index) => {
    const stores = sample ? [STORES[index % STORES.length]!] : STORES;
    for (const store of stores)
      for (const value of sample
        ? values.filter((candidate, position) => position === 0 || candidate === ANSWERED)
        : values) {
        const site = store(type, start);
        const head =
          [
            "let n = 2",
            'let s = "2026-10-28"',
            "let d = dict{found: 2}",
            "let ns = [2]",
            "let boxes = [{n: 2}, null]",
            "let maybe = boxes[1]",
            "let held = dict{a: {n: 2}, b: null}.values.random()",
            "let outer = {inner: boxes[1]}",
            "let fine = {n: 2}",
            "let maybeN = [2, null].random()",
            site.before,
          ]
            .filter((line) => line !== "")
            .join("\n") + "\n";
        const [left, right] = around(site.line);
        const begin = head.length + left.length;
        cases.push({
          name: `${value} into ${site.name}`,
          source: `${head}${left}${value}${right}\nexit\n`,
          start: begin,
          end: begin + value.length,
        });
      }
  });
  return cases;
}

/**
 * A pasted form: the code a fix offered, the source with it pasted at its position, and its span there (`at`; for a
 * declaration whose own text is not there, the diagnosed expression's); a declaration's span there.
 */
export interface Pasted {
  readonly code: string;
  readonly source: string;
  readonly at: { readonly start: number; readonly end: number };
  readonly declared?: { readonly start: number; readonly end: number };
}

/** A code form in a fix sentence, by the words that offer it; a statement's `on a line of its own`. */
const CODE = /(?:such as|with|Use|Write|write) '([^']+)'( on a line of its own)?/g;

/** A warning's fallback (ADR 0021 rule 1.9), which stands in place of its subject. */
const FALLBACK = /give a fallback, as in '([^']+)'/;

/** The type a list join's fix puts before the `=` of the list's own declaration. */
const LIST_TYPE = /put the type of the list before '=' in the declaration, as in '(: [^']+)'/;

/**
 * The parameter a list join's fix offers whole (#1268): its name, and its text from the `=` on, which stand in the
 * source's own parameter, with any type it writes.
 */
const PARAMETER = /declare the parameter as '(([A-Za-z_]\w*): [^=']+?( = [^']*)?)'/;

/** Text matched as itself in a regular expression. */
const literally = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * `source` with `type` in the declaration of the list that the line of `site` declares or stores into, in place of any
 * type it has: unchanged, and failing, where that declaration is not there.
 */
function typedList(
  source: string,
  type: string,
  site: { readonly start: number; readonly end: number },
): Pasted {
  const line = source.slice(source.lastIndexOf("\n", site.start - 1) + 1);
  const name = /^\s*(?:(?:let|const|global(?: const)?) )?([A-Za-z_]\w*)/.exec(line)?.[1] ?? "";
  const own = new RegExp(`((?:let|const|global(?: const)?) ${name})(?:: [^=\\n]+?)?(?= =)`);
  const found = own.exec(source);
  if (found === null) return { code: type, source, at: site };
  const typed = found[1]! + type;
  const after = found.index + found[0].length;
  const span = {
    start: found.index,
    end: found.index + typed.length + source.indexOf("\n", after) - after,
  };
  return {
    code: type,
    source: source.slice(0, found.index) + typed + source.slice(after),
    at: span,
    declared: span,
  };
}

/**
 * The code forms the core's errors in `source` offer at or inside `[start, end)`, each pasted at its position: in place
 * of the diagnosed expression, or as a line of its own before the case's line, the list it changes in place of the
 * expression; a type before the `=` of the source's own declaration, a parameter in place of its own; a warning's
 * fallback in place of its subject; whether the expression gets any diagnostic.
 */
export function pastedForms(
  source: string,
  start: number,
  end: number,
): { readonly diagnosed: boolean; readonly forms: readonly Pasted[] } {
  const request = coreRequest([{ path: "main.tease", source }]);
  if (request === null) return { diagnosed: false, forms: [] };
  const forms: Pasted[] = [];
  let diagnosed = false;
  const { diagnostics } = analyseCore(request);
  const text = messageSource([source], diagnostics);
  // (a warning's fallback is pasted into a program that otherwise compiles: beside an error it fixes nothing of that
  // error, whose own fix is pasted on its own)
  // (the route rule's error gives the fix of the warning it stands in for, pasted as a warning's: AD-1, #1073 PR 4)
  const routed = (diagnostic: (typeof diagnostics)[number]): boolean =>
    diagnostic.class === "compile-error" &&
    diagnostic.kind !== "written-type" &&
    diagnostic.requiredCheck !== undefined;
  const erring = diagnostics.some(
    (diagnostic) => diagnostic.class === "compile-error" && !routed(diagnostic),
  );
  for (const diagnostic of diagnostics) {
    if (diagnostic.site.start < start || diagnostic.site.end > end) continue;
    diagnosed = true;
    const message = coreMessage(diagnostic, text);
    if (diagnostic.class === "warning-runtime-check" || routed(diagnostic)) {
      if (erring) continue;
      // (a member's subject is its receiver, written at the start of the warned access)
      const fallback = FALLBACK.exec(message)?.[1];
      const rule = "rule" in diagnostic ? diagnostic.rule : null;
      const subject =
        rule?.rule === "member"
          ? rule.receiver
          : source.slice(diagnostic.site.start, diagnostic.site.end);
      if (fallback !== undefined)
        forms.push({
          code: fallback,
          source:
            source.slice(0, diagnostic.site.start) +
            fallback +
            source.slice(diagnostic.site.start + subject.length),
          at: { start: diagnostic.site.start, end: diagnostic.site.start + fallback.length },
        });
      continue;
    }
    const fixes = message.slice(message.indexOf(". ") + 2);
    const type = LIST_TYPE.exec(fixes)?.[1];
    if (type !== undefined) forms.push(typedList(source, type, diagnostic.site));
    // (a parameter in place of the source's own: unchanged, and failing, where its own text is not there)
    const declared = PARAMETER.exec(fixes);
    if (declared !== null) {
      const [, code, head, start = ""] = declared;
      // (its written type up to its `=`, or a parameter's up to the list's next `,` or `)`)
      const typed = start === "" ? "(?:: [^=,)\\n]+)?" : "(?:: [^=\\n]+?)?";
      const own = new RegExp(`(?<![\\w.])${literally(head!)}${typed}${literally(start)}(?![\\w])`);
      const found = own.exec(source);
      if (found === null)
        forms.push({
          code: code!,
          source,
          at: { start: diagnostic.site.start, end: diagnostic.site.end },
        });
      else {
        const span = { start: found.index, end: found.index + code!.length };
        forms.push({
          code: code!,
          source: source.slice(0, found.index) + code + source.slice(found.index + found[0].length),
          at: span,
          declared: span,
        });
      }
    }
    for (const [, code, statement] of fixes.matchAll(CODE)) {
      if (statement === undefined) {
        forms.push({
          code: code!,
          source: source.slice(0, diagnostic.site.start) + code + source.slice(diagnostic.site.end),
          at: { start: diagnostic.site.start, end: diagnostic.site.start + code!.length },
        });
        continue;
      }
      // (an add on a line of its own, before the case's line; the list itself where the join stood)
      const list = /to '([^']+)' itself/.exec(fixes)?.[1] ?? "";
      const lineStart = source.lastIndexOf("\n", start) + 1;
      forms.push({
        code: code!,
        source:
          source.slice(0, lineStart) +
          `${code}\n` +
          source.slice(lineStart, start) +
          list +
          source.slice(end),
        at: { start: lineStart, end: lineStart + code!.length },
      });
    }
  }
  return { diagnosed, forms };
}

/** How many answers a pasted program's run gets before it counts as incomplete; the family's runs need one (#1586). */
const COMPLETIONS = 4;

/**
 * The scripted answer to what a run waits for: a valid number to a number request, the button's activation to a button;
 * `undefined` for anything else, whose run stays incomplete.
 */
function answer(view: GeneratedSessionView): object | undefined {
  const action = view.foregroundAction;
  if (action?.kind !== "interaction") return undefined;
  const payload =
    action.interactionKind === "number"
      ? { kind: "submittedText", submittedText: "2" }
      : action.interactionKind === "button"
        ? { kind: "activate" }
        : undefined;
  return payload === undefined
    ? undefined
    : {
        actionId: action.actionId,
        actionKind: "interaction",
        interactionKind: action.interactionKind,
        payload,
      };
}

/** A node of a source's syntax tree: anything with a span. */
interface Node {
  readonly kind?: string;
  readonly span: SourceSpan;
}

/** The nodes directly inside a node: each property that holds one, or a list of them. */
function inside(node: Node): readonly Node[] {
  return Object.entries(node).flatMap(([key, value]: [string, unknown]) =>
    key === "span"
      ? []
      : (Array.isArray(value) ? value : [value]).filter(
          (child): child is Node => typeof child === "object" && child !== null && "span" in child,
        ),
  );
}

/**
 * The positions a run may skip while it evaluates their parent: the right side of `and`, `or` and `otherwise`, the
 * `default:` of a call that runs it only when needed, a `load`'s default, a case's values after its first, and a
 * parameter's default. `child`'s position in `parent` and the expression the lowering evaluates there, or `null` where
 * it runs whenever `parent` does.
 */
function lazyPosition(
  parent: Node,
  child: Node,
): { readonly position: string; readonly evaluated: Node } | null {
  // EVIDENCE: invariant: the parser builds each node as the AST interface its `kind` names; other kinds fall through.
  const node = parent as Expression | SwitchCase | FunctionParameter;
  switch (node.kind) {
    case "binaryExpression":
      return child === node.right &&
        (node.operator === "and" || node.operator === "or" || node.operator === "otherwise")
        ? { position: `the right side of '${node.operator}'`, evaluated: child }
        : null;
    case "callExpression": {
      const lazy = lazyDefaultArgument(node);
      return lazy !== null && child === lazy.argument
        ? { position: `the default of '${lazy.operation}'`, evaluated: lazy.argument.value }
        : null;
    }
    case "loadExpression":
      return child === node.defaultValue
        ? { position: "the default of 'load'", evaluated: child }
        : null;
    case "switchCase":
      return node.values.some((value, index) => index > 0 && value === child)
        ? { position: "a case's value after its first", evaluated: child }
        : null;
    case "functionParameter":
      return child === node.defaultValue
        ? { position: "a parameter's default", evaluated: child }
        : null;
    default:
      return null;
  }
}

/** A statement's kind, as the parser names the `Statement` kinds (`src/ast.ts`). */
const STATEMENT = /(?:Statement|Declaration)$/;

/**
 * The statement kinds whose last instruction of their own span the lowering emits before their operands' evaluation:
 * a function's `beginFunctionDefaults`, before each parameter's `prepareParameterDefault` and default
 * (`src/compiler/lowering/compiler.ts`, its function lowering). Nothing of theirs shows their code was evaluated.
 */
const OWN_FIRST: ReadonlySet<string> = new Set(["functionDeclaration"]);

/** A statement a stepped run stopped at: its span's offsets, and how many calls deep it ran. */
interface Stop {
  readonly so: number;
  readonly eo: number;
  readonly depth: number;
}

/**
 * `source` with each of `spans` marked, the `k`th expression as an object's `v` between a marker that says `enter k`
 * and one that says `done k`, read back as `v` (its own type, without one its context gave it, as a declared list type
 * gives a mixed list literal), a statement followed by `done k` on its own line; the markers' functions, under names
 * `source` does not hold, end the text from `markers` on, so a `say` there is a marker's. Also `source`'s offsets moved.
 */
function markedSource(
  source: string,
  spans: readonly { readonly start: number; readonly end: number; readonly statement?: boolean }[],
): { readonly text: string; readonly markers: number; readonly offset: (at: number) => number } {
  let name = "pasteMark";
  for (let n = 0; source.includes(name); n += 1) name = `pasteMark${n}`;
  const [enter, done] = [`${name}Enter`, `${name}Done`];
  const edits = spans.flatMap(({ start, end, statement }, k) =>
    statement === true
      ? [
          {
            at: end,
            k,
            size: end - start,
            ends: true,
            text: `\n${/^[ \t]*/.exec(source.slice(source.lastIndexOf("\n", start - 1) + 1))![0]}${done}(${k})`,
          },
        ]
      : [
          { at: start, k, size: end - start, ends: false, text: `({ e: ${enter}(${k}), v: ` },
          { at: end, k, size: end - start, ends: true, text: `, d: ${done}(${k}) }).v` },
        ],
  );
  // (at one offset an expression's end before another's start, the outer start first and the inner end first; `spans`
  // runs from the outer to the inner)
  edits.sort(
    (a, b) =>
      a.at - b.at ||
      Number(b.ends) - Number(a.ends) ||
      (a.ends ? a.size - b.size || b.k - a.k : b.size - a.size || a.k - b.k),
  );
  let text = "";
  let from = 0;
  for (const edit of edits) {
    text += source.slice(from, edit.at) + edit.text;
    from = edit.at;
  }
  const offset = (at: number): number =>
    at + edits.reduce((moved, edit) => (edit.at <= at ? moved + edit.text.length : moved), 0);
  text += `${source.slice(from)}\n`;
  const markers = text.length;
  for (const [marker, said] of [
    [enter, "enter"],
    [done, "done"],
  ])
    text += `function ${marker}(k: integer): integer {\n  say "${said} \${k}"\n  return 0\n}\n`;
  return { text, markers, offset };
}

/**
 * `session` played to its end, answered where it asks (`answer`), at most `COMPLETIONS` times, stepped through every
 * statement where `stepped` (a debug build's): what it said, where, and the statements it stopped at, by span and call
 * depth, in order; or why it did not end.
 */
function played(
  session: GeneratedRuntimeSession,
  stepped: boolean,
):
  | {
      readonly said: readonly { readonly text: string; readonly at: number }[];
      readonly stops: readonly Stop[];
    }
  | string {
  const said: { readonly text: string; readonly at: number }[] = [];
  const stops: Stop[] = [];
  for (let completions = 0; ; completions += 1) {
    const events: GeneratedEvent[] = [];
    if (!stepped) events.push(...session.run().events);
    // (a step asks for the next statement's stop, the first one's at the start and the one after a stop's there, and the
    // run after it goes to it)
    else
      for (let steps = 0; ; steps += 1) {
        if (steps > 100_000) throw new Error("A stepped run does not end.");
        events.push(...session.step().events, ...session.run().events);
        const stop = session.statementStop();
        if (stop === null) break;
        stops.push({ so: stop.span.so, eo: stop.span.eo, depth: session.callStack().length });
      }
    for (const event of events)
      if (event.kind === "say") said.push({ text: event.text, at: event.span.start.offset });
    const failure = events.find((event) => event.kind === "runtimeFailure");
    if (failure !== undefined) return JSON.stringify(failure);
    const view = session.view();
    if (view.status === "halted") return { said, stops };
    const request = answer(view);
    const action = view.foregroundAction;
    const awaited = action?.kind === "interaction" ? action.interactionKind : action?.kind;
    if (request === undefined || completions === COMPLETIONS)
      return `incomplete execution: ${view.status} for ${awaited ?? "nothing"} after ${completions} completions`;
    const { outcome } = session.completeAction(request);
    if (outcome.kind !== "completed")
      return `incomplete execution: the scripted answer to ${awaited} was not taken (${outcome.kind})`;
  }
}

/** `source` compiled as a one-file project. */
function compiledPaste(source: string) {
  return compileProject([{ path: "main.tease", source }]);
}

/**
 * long-comment -- how a run shows a pasted form ran, as #1586 and #1589 count it, which the generated code cannot show
 * Why a run does not show it evaluated the pasted code at `at`, or `null` (#1586; #1589). The innermost statement
 * around the code must end: a stepped debug build's run (`stops`) stops in it, outside the statements inside it, and
 * later at a statement outside it no deeper in calls. The code's marked form (`markedSource`) must end the code and, at
 * each position on the way down that a run may skip (`lazyPosition`), enter and end that position's expression: one
 * skipped is unproved, and one entered and not ended, or the code not ended, unreached. A statement with no instruction
 * of its own span (an `if`, a `switch`), or one whose own instruction comes first, proves nothing.
 */
function unevaluated(
  source: string,
  plan: InstructionPlan,
  stops: readonly Stop[],
  at: Pasted["at"],
): string | null {
  const path: Node[] = [];
  for (let node: Node | undefined = parse(source).program; node !== undefined;) {
    path.push(node);
    node = inside(node).find(
      ({ span }) => span.start.offset <= at.start && at.end <= span.end.offset,
    );
  }
  const code = source.slice(at.start, at.end);
  const unreached = `unreached: the run ended without executing '${code}'`;
  const depth = path.findLastIndex((node) => STATEMENT.test(node.kind ?? ""));
  if (depth === -1) return `unproved evaluation: no statement holds '${code}'`;
  const { start, end } = path[depth]!.span;
  if (!plan.instructions.some(({ span }) => span.so === start.offset && span.eo === end.offset))
    return `unproved evaluation: no instruction has the span of its '${path[depth]!.kind}'`;
  if (OWN_FIRST.has(path[depth]!.kind!))
    return `unproved evaluation: its '${path[depth]!.kind}' emits its own instruction before its operands`;
  const nested: Node[] = [];
  for (
    let pending = [...inside(path[depth]!)], node = pending.pop();
    node !== undefined;
    node = pending.pop()
  ) {
    if (STATEMENT.test(node.kind ?? "")) nested.push(node);
    else pending.push(...inside(node));
  }
  const within = (span: SourceSpan, { so, eo }: Stop): boolean =>
    span.start.offset <= so && eo <= span.end.offset;
  const ended = stops.some(
    (stop, index) =>
      within(path[depth]!.span, stop) &&
      !nested.some((node) => within(node.span, stop)) &&
      stops
        .slice(index + 1)
        .some((later) => later.depth <= stop.depth && !within(path[depth]!.span, later)),
  );
  if (!ended) return unreached;
  const lazy = path
    .slice(depth + 1)
    .flatMap((node, index) => lazyPosition(path[depth + index]!, node) ?? []);
  const marked = markedSource(source, [
    ...lazy.map(({ evaluated }) => ({
      start: evaluated.span.start.offset,
      end: evaluated.span.end.offset,
    })),
    { ...at, statement: at.start === start.offset && at.end === end.offset },
  ]);
  const compiled = compiledPaste(marked.text);
  const errors = compiled.diagnostics.flatMap((diagnostic) =>
    diagnostic.severity === "error" ? [diagnostic.code] : [],
  );
  if (compiled.plan === null || errors.length > 0)
    return `unproved evaluation: '${code}' marked does not compile (${errors.join(", ")})`;
  const run = played(emittedSession(compiled.plan), false);
  if (typeof run === "string") return `unproved evaluation: '${code}' marked does not end: ${run}`;
  const said = (marker: string, k: number): boolean =>
    run.said.some(({ text, at }) => at >= marked.markers && text === `${marker} ${k}`);
  for (const [k, { position }] of lazy.entries()) {
    if (!said("enter", k)) return `unproved evaluation: ${position}`;
    if (!said("done", k)) return unreached;
  }
  return said("done", lazy.length) ? null : unreached;
}

/**
 * Why a pasted form fails: its compile errors, its run's failure, or a run that does not show it runs (#1586); `null`
 * where it compiles, runs to its end and evaluated the code.
 */
export function pasteFailure({ source, at }: Omit<Pasted, "code">): string | null {
  const compiled = compiledPaste(source);
  const errors = compiled.diagnostics.filter((diagnostic) => diagnostic.severity === "error");
  if (errors.length > 0)
    return errors.map((error) => `${error.code}: ${error.message}`).join(" | ");
  const request = coreRequest([{ path: "main.tease", source }]);
  const all = request === null ? [] : analyseCore(request).diagnostics;
  const text = messageSource([source], all);
  const core = all.filter((diagnostic) => diagnostic.class === "compile-error");
  if (core.length > 0)
    return core
      .map((diagnostic) => `core ${diagnostic.code}: ${coreMessage(diagnostic, text)}`)
      .join(" | ");
  if (compiled.plan === null) return "no plan";
  const run = played(emittedSession(compiled.plan, "debug"), true);
  return typeof run === "string" ? run : unevaluated(source, compiled.plan, run.stops, at);
}
