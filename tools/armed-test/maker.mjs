// Random scripts for the armed test, the same for a seed on every tree, and every script one step smaller than another.
// A script is a list of `{ line, body?, other? }`: a line, or one with a block and an `else` block. `ordinary` ones hold
// variables that mostly keep the kind their author means; in `pairs` ones, functions are called with unlike kinds and
// their own variables take now one argument, now another.
import { HOST_VALUES } from "./play.mjs";

export const KINDS_OF_SCRIPT = ["ordinary", "pairs"];
const HOSTS = ["hostA", "hostB"];
const RUNS = 5;
const KEYS = ["k0", "k1"];

function dice(seed) {
  let state = (seed % 2_147_483_646) + 1;
  const roll = () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647;
  for (let skipped = 0; skipped < 5; skipped += 1) roll();
  return {
    int: (below) => Math.floor(roll() * below),
    pick: (list) => list[Math.floor(roll() * list.length)],
    maybe: (chance) => roll() < chance,
    /** Of `[weight, make]` rows, one that applies (a row may be `false`), as often as its weight says, made. */
    weighted: (rows) => {
      const open = rows.filter(Boolean);
      let left = roll() * open.reduce((sum, [weight]) => sum + weight, 0);
      return (open.find(([weight]) => (left -= weight) < 0) ?? open.at(-1))[1]();
    },
  };
}

/** The script number `seed` of a `kind`: its `script`, and its `runs`, each with its own host and stored values. */
export function madeScript(kind, seed) {
  const random = dice(seed * 7_919 + KINDS_OF_SCRIPT.indexOf(kind) * 13);
  const { pick, maybe } = random;
  const script = kind === "pairs" ? pairs(random) : ordinary(random);
  const stored = HOST_VALUES.filter((value) => value !== null);
  const runs = Array.from({ length: RUNS }, () => ({
    globals: { hostA: pick(HOST_VALUES), hostB: pick(HOST_VALUES), flag: maybe(0.6) },
    storage: KEYS.filter(() => maybe(0.6)).map((key) => ({ key, value: pick(stored) })),
  }));
  return { script, runs };
}

const text = (list, pad = "") =>
  list
    .map(({ line, body, other }) => {
      if (body === undefined) return `${pad}${line}\n`;
      const block = (inner) => ` {\n${text(inner, `${pad}  `)}${pad}}`;
      return `${pad}${line}${block(body)}${other === undefined ? "" : ` else${block(other)}`}\n`;
    })
    .join("");
/** The script's source: it waits for its timers and ends. */
export const sourceOf = (script) => `${text(script)}wait 9 ms\nexit\n`;

/** Every script one step smaller: a line less, a block's lines without the block, or a value written plainly. */
export function* smaller(script) {
  for (const [index, one] of script.entries()) {
    const others = (...now) => [...script.slice(0, index), ...now, ...script.slice(index + 1)];
    const { line, body, other } = one;
    yield others();
    if (body === undefined) {
      const [, before, value] =
        /^(let \w+(?:: [^=]+)? = |[\w.[\]"]+ = |return )(.+)$/.exec(line) ?? [];
      if (value !== undefined && !/^(\d|"\w*"|null|host\w|[a-z]\d+)$/.test(value))
        for (const plain of ["1", '"a"', "null", HOSTS[0]]) yield others({ line: before + plain });
      continue;
    }
    if (!/^(function|for) /.test(line)) yield others(...body);
    if (other !== undefined) {
      yield others({ line, body });
      yield others(...other);
      for (const less of smaller(other))
        if (less.length > 0) yield others({ line, body, other: less });
    }
    for (const less of smaller(body)) if (less.length > 0) yield others({ ...one, body: less });
  }
}

const MOST_TRIES = 90;
/** A smaller script for which `shows` still gives something, and what it gives: `shown`, by `script` itself. */
export function madeSmall(script, shown, shows) {
  let now = { script, shown };
  let tries = 0;
  for (let again = true; again;) {
    again = false;
    for (const less of smaller(now.script)) {
      if ((tries += 1) > MOST_TRIES) return now;
      const still = shows(less);
      if (!still) continue;
      now = { script: less, shown: still };
      again = true;
      break;
    }
  }
  return now;
}

/** Numbered names, over the whole script. */
function namer() {
  let count = 0;
  return (letter) => `${letter}${count++}`;
}

const VALUE_KINDS = ["int", "int", "text", "frac", "bool", "ints", "texts", "obj", "dict"];
const WRITTEN_TYPES = [
  ["integer", "int"],
  ["string", "text"],
  ["number", "frac"],
  ["integer?", "int"],
  ["list[integer]", "ints"],
  ["integer | string", "text"],
];
const TESTED = ["integer", "number", "string", "boolean", "list", "object"];

function ordinary({ int, pick, maybe, weighted }) {
  const fresh = namer();
  const functions = [];

  /** An expression of the kind an author means. */
  const value = (kind, view, depth = 0) => {
    const named = (of) => view.filter((each) => each.kind === of).map(({ name }) => name);
    const inner = (of) => value(of, view, depth + 1);
    const deeper = depth < 2;
    if (named(kind).length > 0 && maybe(0.45)) return pick(named(kind));
    const giving = functions.filter(({ returns }) => returns === kind);
    if (deeper && giving.length > 0 && maybe(0.25)) return call(pick(giving), view);
    if (deeper && maybe(0.07)) return `(${outside()} otherwise ${inner(kind)})`;
    const [object, numbers, texts, dict] = ["obj", "ints", "texts", "dict"].map(
      (of) => named(of).length > 0 && pick(named(of)),
    );
    const number = () => String(int(5));
    switch (kind) {
      case "int":
        return weighted([
          [2, number],
          object && [1, () => `${object}.n`],
          numbers && [1, () => `${numbers}[0]`],
          numbers && [1, () => `${numbers}.length`],
          numbers && [1, () => `(${numbers}.first otherwise 0)`],
          numbers && [1, () => `sum(${numbers})`],
          dict && [1, () => `${dict}["a"]`],
          deeper && [1, () => `${inner("int")} + ${inner("int")}`],
          deeper && [1, () => `max(${inner("int")}, ${inner("int")})`],
          [1, () => 'load("k0", default: 1)'],
        ]);
      case "frac":
        return weighted([
          [1, () => "0.5"],
          [1, () => "2.5"],
          deeper && [1, () => `${inner("int")} / 2`],
          deeper && [1, () => `${inner("int")} + 0.5`],
        ]);
      case "text":
        return weighted([
          [2, () => pick(['"a"', '"b"', '"red"'])],
          object && [1, () => `${object}.t`],
          texts && [1, () => `${texts}[0]`],
          deeper && [1, () => `${inner("text")} + "x"`],
          [1, () => 'load("k1", default: "z")'],
        ]);
      case "bool":
        return weighted([
          [1, () => "true"],
          [1, () => "flag"],
          deeper && [1, () => `${inner("int")} > 1`],
        ]);
      case "ints":
        return weighted([
          [1, () => "[1, 2]"],
          [1, () => "[]"],
          deeper && [1, () => `[${inner("int")}, ${inner("int")}]`],
          numbers && [1, () => `${numbers} + [3]`],
        ]);
      case "texts":
        return weighted([
          [1, () => '["a", "b"]'],
          deeper && [1, () => `[${inner("text")}]`],
          texts && [1, () => `${texts} + ["d"]`],
        ]);
      case "obj":
        return weighted([
          [1, () => '{n: 1, t: "a"}'],
          [1, () => '{n: null, t: "c"}'],
          deeper && [1, () => `{n: ${inner("int")}, t: ${inner("text")}}`],
          deeper && [1, () => `{n: ${inner("int")}, t: null}`],
        ]);
      default:
        return deeper && maybe(0.5) ? `dict{a: ${inner("int")}}` : "dict{a: 1, b: 2}";
    }
  };
  const outside = () => (maybe(0.7) ? pick(HOSTS) : `load("${pick(KEYS)}", default: null)`);
  /** What is written where `kind` is meant: mostly that, else a value from outside, `null` or another kind. */
  const given = (kind, view) =>
    weighted([
      [72, () => value(kind, view)],
      [21, outside],
      [3, () => "null"],
      [4, () => value(pick(VALUE_KINDS), view)],
    ]);
  const call = ({ name, parameters }, view) =>
    `${name}(${parameters.map(({ kind }) => given(kind, view)).join(", ")})`;
  const condition = (view) => {
    const { name } = view.length > 0 ? pick(view) : { name: HOSTS[0] };
    return pick([
      "flag",
      `${name} != null`,
      `${name} == null`,
      `${name} is ${pick(TESTED)}`,
      `${name} is not ${pick(["integer", "string"])}`,
      `${value("int", view, 1)} > ${int(3)}`,
      `${name} != null and flag`,
      `flag or ${name} is integer`,
    ]);
  };

  const statements = (count, outer, depth, inFunction) => {
    const view = [...outer];
    const local = inFunction ? "l" : "v";
    const block = (most, more = []) =>
      statements(1 + int(most), [...view, ...more], depth + 1, inFunction);
    /** The name of a variable that holds one of `kinds`, `false` for none. */
    const held = (...kinds) => {
      const found = view.filter(({ kind }) => kinds.includes(kind));
      return found.length > 0 && pick(found);
    };
    const one = () => {
      const object = held("obj");
      const list = held("ints", "texts");
      const dict = held("dict");
      const element = list && (list.kind === "ints" ? "int" : "text");
      const parameters = view.filter(({ name }) => name.startsWith("p"));
      const kept = view.filter(({ name }) => /^[gl]/.test(name));
      const declare = (kind, line) => {
        const name = fresh(local);
        const declared = { line: line(name) };
        view.push({ name, kind });
        return declared;
      };
      return weighted([
        [
          14,
          () => {
            const kind = pick(VALUE_KINDS);
            const start = maybe(0.2) ? "null" : given(kind, view);
            return declare(kind, (name) => `let ${name} = ${start}`);
          },
        ],
        view.length > 0 && [
          6,
          () => {
            const from = pick(view);
            return declare(from.kind, (name) => `let ${name} = ${from.name}`);
          },
        ],
        [
          8,
          () => {
            const [type, kind] = pick(WRITTEN_TYPES);
            const start = given(kind, view);
            return declare(kind, (name) => `let ${name}: ${type} = ${start}`);
          },
        ],
        view.length > 0 && [
          14,
          () => {
            const { name, kind } = pick(view);
            return { line: `${name} = ${given(kind, view)}` };
          },
        ],
        parameters.length > 0 &&
          kept.length > 0 && [
            10,
            () => ({ line: `${pick(kept).name} = ${pick(parameters).name}` }),
          ],
        object && [3, () => ({ line: `${object.name}.n = ${given("int", view)}` })],
        object && [2, () => ({ line: `${object.name}.t = ${given("text", view)}` })],
        list && [4, () => ({ line: `${list.name}.add(${given(element, view)})` })],
        list && [2, () => ({ line: `${list.name}[0] = ${given(element, view)}` })],
        list && [
          1,
          () => ({ line: `${list.name}.${pick(["removeFirst", "clear", "reverse"])}()` }),
        ],
        dict && [
          3,
          () => ({ line: `${dict.name}["${pick(["a", "b"])}"] = ${given("int", view)}` }),
        ],
        depth < 2 && [
          12,
          () => ({
            line: `if ${condition(view)}`,
            body: block(2),
            ...(maybe(0.35) ? { other: block(1) } : {}),
          }),
        ],
        depth < 2 && [4, () => ({ line: "repeat 2", body: block(2) })],
        depth < 2 &&
          list && [
            5,
            () => {
              const name = fresh("x");
              return {
                line: `for ${name} in ${list.name}`,
                body: block(2, [{ name, kind: element }]),
              };
            },
          ],
        depth < 2 && [3, () => ({ line: "timer async hidden 1 ms", body: block(1) })],
        !inFunction && [20, () => ({ line: call(pick(functions), view) })],
        [2, () => ({ line: "wait 3 ms" })],
      ]);
    };
    return Array.from({ length: count }, one);
  };

  const shared = [];
  const script = [];
  for (let left = int(3); left > 0; left -= 1) {
    const kind = pick(VALUE_KINDS);
    const name = fresh("g");
    script.push({ line: `global ${name} = ${maybe(0.4) ? "null" : value(kind, [], 2)}` });
    shared.push({ name, kind });
  }
  for (let left = 1 + int(2); left > 0; left -= 1) {
    const name = fresh("f");
    const parameters = Array.from({ length: int(3) }, () => ({
      name: fresh("p"),
      kind: pick(VALUE_KINDS),
    }));
    const view = [...shared, ...parameters];
    const body = statements(1 + int(3), view, 1, true);
    const returns = maybe(0.6) ? pick(VALUE_KINDS) : null;
    if (returns !== null) body.push({ line: `return ${given(returns, view)}` });
    script.push({
      line: header(
        name,
        parameters.map((parameter) => parameter.name),
      ),
      body,
    });
    functions.push({ name, parameters, returns });
  }
  return [...script, ...statements(4 + int(6), shared, 0, false)];
}
const header = (name, parameters) =>
  `function ${name}${parameters.length === 0 ? "" : `(${parameters.join(", ")})`}`;

const SAMPLES = {
  int: ["1", "3", "0"],
  text: ['"a"', '"red"'],
  frac: ["2.5"],
  bool: ["true"],
  ints: ["[1, 2]", "[]"],
  texts: ['["a"]'],
  obj: ['{n: 1, t: "a"}', "{n: 2, t: null}"],
};
const CALLED_WITH = ["int", "int", "text", "text", "bool", "ints", "texts", "obj", "frac"];

function pairs({ int, pick, maybe, weighted }) {
  const fresh = namer();
  const sample = (kind) => pick(SAMPLES[kind]);
  const functions = [];
  const shared = [];
  const script = [];

  /** The lines of the function with `parameters`, which `view` names with the variables around them. */
  const lines = (count, parameters, view, depth) => {
    const out = [];
    const block = (most) => lines(1 + int(most), parameters, [...view], depth + 1);
    const own = () => view.filter((name) => /^[lp]/.test(name));
    const declare = (line) => {
      const name = fresh("l");
      out.push({ line: line(name) });
      return name;
    };
    while (out.length < count) {
      const locals = view.filter((name) => name.startsWith("l"));
      const any = pick(own());
      weighted([
        [
          locals.length === 0 ? 60 : 20,
          () => {
            const parameter = pick(parameters);
            const start = weighted([
              [5, () => parameter],
              [1, () => "null"],
              [1, () => `[${parameter}]`],
              [1, () => `{v: ${parameter}}`],
              [1, () => pick(HOSTS)],
            ]);
            view.push(declare((name) => `let ${name} = ${start}`));
          },
        ],
        locals.length > 0 && [
          22,
          () => {
            const from = weighted([
              [8, () => any],
              [1, () => pick(HOSTS)],
              [1, () => sample(pick(CALLED_WITH))],
            ]);
            out.push({ line: `${pick(locals)} = ${from}` });
          },
        ],
        [5, () => out.push({ line: `${pick(parameters)} = ${any}` })],
        [
          6,
          () => {
            const name = declare((made) => `let ${made} = {v: ${any}}`);
            out.push({ line: `${name}.v = ${pick(own())}` });
          },
        ],
        [
          6,
          () => {
            const name = declare((made) => `let ${made} = [${any}]`);
            out.push({ line: `${name}.add(${pick(own())})` });
          },
        ],
        shared.length > 0 && [7, () => out.push({ line: `${pick(shared)} = ${any}` })],
        depth < 2 && [
          14,
          () =>
            out.push({
              line: `if ${pick(["flag", `${any} != null`, `${any} is ${pick(TESTED)}`, `${any} is not string`])}`,
              body: block(2),
              ...(maybe(0.3) ? { other: block(1) } : {}),
            }),
        ],
        depth < 2 && [5, () => out.push({ line: "repeat 2", body: block(2) })],
        depth < 2 && [5, () => out.push({ line: "timer async hidden 1 ms", body: block(1) })],
        functions.length > 0 && [
          5,
          () => {
            const called = pick(functions);
            const asked = `${called.name}(${called.parameters.map(() => pick(own())).join(", ")})`;
            if (called.returns) view.push(declare((name) => `let ${name} = ${asked}`));
            else out.push({ line: asked });
          },
        ],
        [2, () => out.push({ line: "wait 1 ms" })],
      ]);
    }
    return out;
  };

  for (let left = int(3); left > 0; left -= 1) {
    const name = fresh("g");
    script.push({
      line: `global ${name} = ${maybe(0.5) ? "null" : sample(pick(["int", "text", "ints"]))}`,
    });
    shared.push(name);
  }
  for (let left = 1 + int(2); left > 0; left -= 1) {
    const name = fresh("f");
    const parameters = Array.from({ length: 1 + int(3) }, () => fresh("p"));
    const view = [...parameters, ...shared];
    const body = lines(2 + int(4), parameters, view, 0);
    const returns = maybe(0.5);
    if (returns) body.push({ line: `return ${pick(view.filter((each) => /^[lp]/.test(each)))}` });
    script.push({ line: header(name, parameters), body });
    functions.push({ name, parameters, returns });
  }
  for (let left = 2 + int(3); left > 0; left -= 1) {
    const { name, parameters, returns } = maybe(0.8) ? functions.at(-1) : pick(functions);
    const kind = pick(CALLED_WITH);
    const argument = () =>
      weighted([
        [50, () => sample(kind)],
        [36, () => pick(HOSTS)],
        [6, () => "null"],
        [8, () => sample(pick(CALLED_WITH))],
      ]);
    const line = `${name}(${parameters.map(argument).join(", ")})`;
    if (returns && maybe(0.6)) script.push({ line: `let ${fresh("v")} = ${line}` });
    else if (maybe(0.12)) script.push({ line: "timer async hidden 2 ms", body: [{ line }] });
    else script.push({ line });
    if (shared.length > 0 && maybe(0.2)) script.push({ line: `${pick(shared)} = ${pick(HOSTS)}` });
  }
  return script;
}
