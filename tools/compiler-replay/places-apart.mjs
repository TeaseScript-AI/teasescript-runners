// Where two JSON values differ, place by place: what the queue jobs of `apart` and of `apart-packages` print. Both give it
// to those jobs through `--in`, beside the program that reads it, so it imports nothing.

/** The most characters of a value that is shown. */
export const SHOWN = 200;

/** How many characters two texts begin with alike. */
export function alike(a, b) {
  let same = 0;
  while (same < a.length && a[same] === b[same]) same += 1;
  return same;
}

/** The indexes of the texts in `list` that `other` does not hold as often. */
export function beyond(list, other) {
  const held = new Map();
  for (const text of other) held.set(text, (held.get(text) ?? 0) + 1);
  return list.flatMap((text, at) => {
    const left = held.get(text) ?? 0;
    held.set(text, left - 1);
    return left > 0 ? [] : [at];
  });
}

/** Each place where two lists of other lengths differ: an index into one of them names no item of the other. */
function* itemsApart(a, b, at, field) {
  yield [`${at}.length`, a.length, b.length, undefined, `${field}.length`];
  const [was, is] = [a, b].map((list) => list.map((item) => JSON.stringify(item)));
  const [lost, gained] = [beyond(was, is), beyond(is, was)];
  // (a long item is told from the one of the other list that begins most like it)
  const beside = (text, texts, list, others) =>
    text.length <= SHOWN || others.length === 0
      ? undefined
      : list[
          others.reduce((best, i) => (alike(text, texts[i]) > alike(text, texts[best]) ? i : best))
        ];
  const items = [
    ...lost.map((i) => [i, a[i], undefined, beside(was[i], is, b, gained)]),
    ...gained.map((i) => [i, undefined, b[i], beside(is[i], was, a, lost)]),
  ];
  for (const [i, ...values] of items.sort(([i], [j]) => i - j))
    yield [`${at}[${i}]`, ...values, `${field}[]`];
  const rest = [was.filter((_, i) => !lost.includes(i)), is.filter((_, i) => !gained.includes(i))];
  const first = rest[0].findIndex((text, i) => text !== rest[1][i]);
  if (first !== -1)
    yield [
      `${at} (the others' order)`,
      ...rest.map((texts) => JSON.parse(texts[first])),
      undefined,
      `${field} (the others' order)`,
    ];
}

/** Where two values differ: each such place, and of two objects or lists alike in form each pair of members, `{ members }`. */
function* stepsApart(a, b, at, field) {
  if (Object.is(a, b)) return;
  const nested = [a, b].every((v) => v !== null && typeof v === "object");
  if (!nested || Array.isArray(a) !== Array.isArray(b))
    yield [at || "(whole)", a, b, undefined, field];
  else if (Array.isArray(a) && a.length !== b.length) yield* itemsApart(a, b, at, field);
  else {
    const own = (value, key) => (Object.hasOwn(value, key) ? value[key] : undefined);
    const order = [Object.keys(a), Object.keys(b)];
    for (const key of new Set(order.flat())) {
      const members = [own(a, key), own(b, key)];
      yield Array.isArray(a)
        ? { members, at: `${at}[${key}]`, field: `${field}[]` }
        : { members, at: `${at}.${key}`, field: key };
    }
    const [was, is] = [
      order[0].filter((k) => order[1].includes(k)),
      order[1].filter((k) => order[0].includes(k)),
    ];
    if (was.some((key, i) => key !== is[i]))
      yield [`${at} (key order)`, was, is, undefined, `${field} (key order)`];
  }
}

/**
 * Each place where two values differ, however deep they are (a plan of 30,000 levels, #9639): `[path, base, head, beside,
 * field]`, `beside` the other list's item most like one that one list alone has, `field` the last name of the path.
 */
export function* placesApart(a, b, at = "") {
  const open = [stepsApart(a, b, at, "")];
  while (open.length > 0) {
    const { done, value } = open.at(-1).next();
    if (done) open.pop();
    else if (Array.isArray(value)) yield value;
    else open.push(stepsApart(...value.members, value.at, value.field));
  }
}
