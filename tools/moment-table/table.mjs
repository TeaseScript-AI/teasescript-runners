// Two walks' tables of moments beside each other, each written out whole by content, so that neither a number a walk gave
// a value nor the order it made them in counts. It reads what a walk found (`Found`, `walk.ts`): each value's own fields
// (`Value`, `values.ts`) but `id` and `depth`, which follow from its making and its content, and its maps (`Tree`,
// `maps.ts`). A field that holds anything else than a plain value, a value or a map stops it.

/** Fields that say nothing of what a value may be. */
const OWN = new Set(["id", "depth"]);

/** What a map holds, by key. */
function entriesOf(tree) {
  const found = [];
  const left = [tree];
  while (left.length > 0) {
    const at = left.pop();
    if (at.value === null) left.push(at.low, at.high);
    else found.push([at.key, at.value]);
  }
  return found;
}

/** The contents of values, a number each, the same for two of one content whichever walk made them. */
export class Contents {
  #ids = new Map();
  #of = [];

  /** The number of `value`'s content; `known` holds those of its walk's values, `names` its properties' names. */
  idOf(value, known, names) {
    let id = known.get(value);
    if (id !== undefined) return id;
    const content = {};
    for (const field of Object.keys(value).sort())
      if (!OWN.has(field)) content[field] = this.#written(field, value[field], known, names);
    const key = JSON.stringify(content);
    id = this.#ids.get(key);
    if (id === undefined) {
      this.#ids.set(key, (id = this.#of.length));
      this.#of.push(content);
    }
    known.set(value, id);
    return id;
  }

  #written(field, held, known, names) {
    if (held === undefined) return { undefined: true };
    if (held === null || Number.isFinite(held) || ["boolean", "string"].includes(typeof held))
      return held;
    if (typeof held === "object" && "kinds" in held)
      return { value: this.idOf(held, known, names) };
    if (typeof held !== "object" || !("bit" in held))
      throw new Error(`a value's ${field} is no plain value, no value and no map`);
    return {
      map: entriesOf(held)
        .map(([key, value]) => [
          field === "parts" ? names.get(key) : key,
          this.idOf(value, known, names),
        ])
        .sort(([a], [b]) => (a < b ? -1 : 1)),
    };
  }

  /**
   * Where the contents `base` and `head` first part, `{ steps, field, base, head }`: the fields and keys that lead there,
   * and what each side has in the last (`undefined`: nothing). `null` where they are one content.
   */
  parting(base, head) {
    const steps = [];
    while (base !== head) {
      const [was, is] = [this.#of[base], this.#of[head]];
      const field = Object.keys({ ...was, ...is }).find(
        (name) => JSON.stringify(was[name]) !== JSON.stringify(is[name]),
      );
      const [a, b] = [was[field], is[field]];
      if (a?.value !== undefined && b?.value !== undefined) {
        steps.push(field);
        [base, head] = [a.value, b.value];
      } else if (a?.map !== undefined && b?.map !== undefined) {
        const [left, right] = [new Map(a.map), new Map(b.map)];
        const key = [...left.keys(), ...right.keys()].find((at) => left.get(at) !== right.get(at));
        steps.push({ field, key });
        if (!left.has(key) || !right.has(key))
          return { steps, field: null, base: left.get(key), head: right.get(key) };
        [base, head] = [left.get(key), right.get(key)];
      } else return { steps, field, base: a ?? undefined, head: b ?? undefined };
    }
    return null;
  }

  /**
   * The steps that lead a question on from the contents `ids`, base's and head's: each property that either has, and
   * `element` of either, had it any or not. Each with the contents it leads to (`undefined` where a side has none).
   */
  stepsOf(ids) {
    const steps = new Map();
    for (const [side, id] of ids.entries()) {
      if (id === undefined) continue;
      const { element, parts } = this.#of[id];
      for (const [step, own] of [...(parts?.map ?? []), ["element", element?.value]]) {
        if (!steps.has(step)) steps.set(step, [undefined, undefined]);
        steps.get(step)[side] = own;
      }
    }
    return steps;
  }
}

/** Each place's own key: where it stands, what it is, and which of its like, whatever number its program gave it. */
function keysOf(places) {
  const met = new Map();
  return places.map(({ site, kind }) => {
    const { owner: _owner, fn: _fn, written: _written, ...own } = kind;
    const like = JSON.stringify([site?.file, site?.start, site?.end, own]);
    met.set(like, (met.get(like) ?? 0) + 1);
    return `${like} ${met.get(like)}`;
  });
}

/**
 * The table of a walk of `program`: by which question (`now`, `ever`) and place, the place itself, its value's content in
 * `contents`, and `ask`, the answer `Moments` gives about the part of it at a path.
 */
export function tableOf({ program, moments }, contents) {
  const { seen, took, names } = moments.found;
  const named = new Map([...names].map(([name, id]) => [id, name]));
  const known = new Map();
  const keys = keysOf(program.places);
  const table = new Map();
  for (const [when, values, ask] of [
    ["now", seen, (id, path) => moments.now(id, path)],
    ["ever", took, (id, path) => moments.mayHold(id, path)],
  ])
    for (const [id, value] of values)
      table.set(`${when} ${keys[id]}`, {
        when,
        place: program.places[id],
        content: contents.idOf(value, known, named),
        ask: (path) => ask(id, path),
      });
  return table;
}

/** What an answer says beside which question it answers: a mark that is not set says nothing. */
const fieldsOf = (answer) =>
  Object.entries(answer)
    .filter(([name, held]) => name !== "when" && held !== false)
    .sort(([a], [b]) => (a < b ? -1 : 1));

/** The text of an answer: its kinds, and the names of its marks and of what else it holds. */
export const said = (answer) =>
  answer.answer !== "known"
    ? answer.answer
    : [
        ...answer.kinds,
        ...fieldsOf(answer).flatMap(([name]) => (["answer", "kinds"].includes(name) ? [] : [name])),
      ].join("|");

/** What an answer has beside kinds (`Answer`, `moments.ts`). */
export const MARKS = ["outside", "unsettled", "unasked", "unmet"];

/** Whether whatever `few` allows, `many` allows too; data from outside is of any kind. */
const within = (few, many) =>
  few.answer === "nothing" ||
  (many.answer !== "nothing" &&
    (few.outside === many.outside
      ? few.kinds.every(
          (kind) =>
            many.kinds.includes(kind) || (kind === "integer" && many.kinds.includes("number")),
        )
      : many.outside));

/** What became of an answer that head gives otherwise than base (`report.mjs` says each in words). */
function sortOf(base, head) {
  if (head.answer === "not known") return "lost";
  if (base.answer === "not known") return "gained";
  if (within(base, head)) return within(head, base) ? "marks" : "wider";
  return within(head, base) ? "narrower" : "kinds";
}

const NOT_KNOWN = { answer: "not known" };

/**
 * The answers that differ about a place, of its value and of every part of it, each `{ path, sort, base, head }`. What
 * stands below two parts that hold the same two values and answer alike is asked once: a value can hold another many times.
 */
function answersApart(sides, contents) {
  const found = [];
  const opened = new Set();
  const left = [{ path: [], ids: sides.map((side) => side?.content) }];
  for (const { path, ids } of left) {
    const [base, head] = sides.map((side) => side?.ask(path) ?? NOT_KNOWN);
    const [was, is] = [base, head].map((answer) => JSON.stringify(fieldsOf(answer)));
    if (was !== is)
      found.push({ path, sort: sortOf(base, head), base: said(base), head: said(head) });
    const pair = `${ids} ${was} ${is}`;
    if (opened.has(pair)) continue;
    opened.add(pair);
    for (const [step, own] of contents.stepsOf(ids)) left.push({ path: [...path, step], ids: own });
  }
  return found;
}

/**
 * Each place that the two tables have otherwise, its value or an answer about any part of it: `{ sides, answers }`, base's
 * entry and head's (`undefined` where one lacks it) and the answers that differ.
 */
export function differences(base, head, contents) {
  const found = [];
  for (const key of new Set([...base.keys(), ...head.keys()])) {
    const sides = [base.get(key), head.get(key)];
    const answers = answersApart(sides, contents);
    if (answers.length > 0 || sides[0]?.content !== sides[1]?.content)
      found.push({ sides, answers });
  }
  return found;
}
