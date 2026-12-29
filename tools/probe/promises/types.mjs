// The types of a plan's checks and of the published facts (`typeKey`'s text), compared by their kinds.

const TEMPORAL = new Set(["date", "time", "datetime", "instant", "absoluteDatetime", "dateTime"]);
/** A type's kind as a message words it: every date and time one kind, every handle one. */
export const plain = (kind) =>
  kind === "calendarDuration"
    ? "duration"
    : TEMPORAL.has(kind) || /date|time$/i.test(kind)
      ? "temporal"
      : /handle|speaker|camera|button|timer|media|message/i.test(kind)
        ? "handle"
        : kind;

/** Every type a check tests at some depth, each as its set of kinds. */
export function typesIn(type, out = []) {
  if (type == null) return out;
  const members = type.kind === "union" ? type.members : [type];
  out.push(new Set(members.map((member) => plain(member.kind))));
  for (const member of members)
    if (member.kind === "object") for (const each of member.properties) typesIn(each.type, out);
    else if (member.element) typesIn(member.element, out);
  return out;
}

export const within = (kinds, allowed) =>
  [...kinds].every((kind) => allowed.has(kind) || (kind === "integer" && allowed.has("number")));

/** A part check's path as a place's steps are written here: `.p` for a property, `[]` for an element or dict value. */
export const pathText = (path) =>
  path.map((step) => ("property" in step ? `.${step.property}` : "[]")).join("");

/** The kinds a check of `type` at `above` lets through at the place `path`; `null` where it does not look there. */
function kindsAt(type, above, path) {
  if (!path.startsWith(above) || !/^([.[]|$)/.test(path.slice(above.length))) return null;
  let level = [type];
  for (const step of [...(path.slice(above.length).match(/\[\]|\.[^.[]+/g) ?? []), null]) {
    level = level.flatMap((each) => (each?.kind === "union" ? each.members : [each]));
    if (level.some((each) => each == null || each.kind === "unknown")) return null;
    if (step === null) break;
    level = level.flatMap((each) =>
      step === "[]"
        ? ["list", "set", "dict"].includes(each.kind)
          ? [each.element]
          : []
        : each.kind === "object"
          ? [each.properties.find(({ name }) => `.${name}` === step)?.type]
          : [],
    );
  }
  return level.length === 0 ? null : new Set(level.map((each) => plain(each.kind)));
}

/**
 * The kinds a check of `type` at `above` lets through where a sentence says it: at `path`, or with `parts` (it does not
 * name which) at the part checked; `null` where it does not look there. Where the store writes a `list` with its
 * elements, the sentence gives theirs: a check of anything but a list there has kinds no sentence takes.
 */
export function kindsInto(type, above, { path, parts = false, list = false }) {
  if (parts && above === "") return null;
  const at = parts ? above : path;
  const outer = kindsAt(type, above, at);
  if (!list || outer === null) return outer;
  return [...outer].every((kind) => kind === "list")
    ? kindsAt(type, above, `${at}[]`)
    : new Set([...outer].map((kind) => `${kind} in place of a list`));
}

/** A published type's text (`typeKey` with its detail) as a type; `unknown` for what it leaves open. */
export function typeOfText(text) {
  let at = 0;
  /** Past the braces that open here, a quoted text's own passed over. */
  const braces = () => {
    let depth = 0;
    do {
      if (text[at] === '"') {
        at += 1;
        while (at < text.length && text[at] !== '"') at += text[at] === "\\" ? 2 : 1;
      }
      if (text[at] === "{") depth += 1;
      if (text[at] === "}") depth -= 1;
      at += 1;
    } while (depth > 0 && at < text.length);
  };
  const one = () => {
    let type;
    if (text[at] === "(") {
      const members = [];
      do {
        at += 1;
        members.push(one());
      } while (text[at] === "|");
      at += 1;
      type = { kind: "union", members };
    } else if (text[at] === "{") {
      braces();
      type = { kind: "object" };
    } else {
      const word = /^\??[A-Za-z]*/.exec(text.slice(at))[0];
      at += word.length;
      type = { kind: word === "" || word.startsWith("?") ? "unknown" : word };
      if (text[at] === "<") {
        at += 1;
        type.element = one();
        at += 1;
      } else if (text[at] === "{") braces();
    }
    if (text[at] !== "!") return type;
    at += 1;
    return { kind: "unknown" };
  };
  return one();
}

/** Whether every value of the published type `from` passes a check of `to`; an object's properties are not compared. */
export function passes(from, to) {
  if (to == null) return true;
  if (from == null || from.kind === "unknown") return false;
  if (from.kind === "union") return from.members.every((member) => passes(member, to));
  return (to.kind === "union" ? to.members : [to]).some(
    (goal) =>
      (goal.kind === from.kind ||
        (from.kind === "integer" && goal.kind === "number") ||
        plain(goal.kind) === from.kind) &&
      (goal.element == null || passes(from.element, goal.element)) &&
      (goal.kind !== "object" || (goal.properties ?? []).length === 0),
  );
}

/** The kinds a published type names, `null` and what it leaves open aside. */
export function kindsNamed(type) {
  if (type.kind === "union") return type.members.flatMap(kindsNamed);
  return ["null", "unknown", "any"].includes(type.kind) ? [] : [type.kind];
}
