/**
 * Random scripts in the forms that the new type checker takes, the same for the same seed.
 *
 * Every name is declared before it is used, so a script has faults of type and none of name. A piece that lets the
 * checker take a form adds it here: a form that no random script holds is missed at any number of them.
 */
import assert from "node:assert/strict";

/** A pseudorandom number below `n`, from a seed: the same row for the same seed. */
export function randomFrom(seed: number): (n: number) => number {
  let state = seed | 0;
  return (n) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

export interface Mix {
  /** How many lines stand at the top. */
  readonly size: number;
  /** How often a value is of the kind that its place was made for, from 0 to 1. */
  readonly fit: number;
  /** How many `null`s there are, against the usual 1. */
  readonly nulls: number;
  /** Whether there are written unions, and a value from outside, `page`. */
  readonly unions: boolean;
  readonly outside: boolean;
}

/** What a place was made for. */
type Kind = "whole" | "half" | "text" | "list" | "rows";
interface Name {
  readonly name: string;
  readonly kind: Kind | "either" | "items" | "one of two";
  readonly isConstant: boolean;
}
interface Made {
  readonly name: string;
  readonly takes: readonly Kind[];
  readonly gives: Kind | null;
  /** Whether a call may leave out its last argument. */
  readonly hasDefault: boolean;
  readonly isWritten: boolean;
}
const KINDS: readonly Kind[] = ["whole", "text", "half", "list", "rows"];
const WRITTEN: Readonly<Record<Name["kind"], string>> = {
  whole: "integer",
  half: "number",
  text: "string",
  list: "integer[]",
  rows: "integer[][]",
  either: "integer | string",
  items: "(integer | string)[]",
  "one of two": "integer[] | string[]",
};

function randomScript(seed: number, { size, fit, nulls, unions, outside }: Mix): string {
  const below = randomFrom(seed * 7919 + 17);
  const of = <T>(all: readonly T[]): T => all[below(all.length)]!;
  const chance = (share: number): boolean => below(1000) < share * 1000;
  let names = 0;
  // The function whose lines are being written, and whether an answer decides if they run.
  let inside = -1;
  let isAsked = false;
  const lines: string[] = [];
  const functions: readonly Made[] = Array.from({ length: 1 + below(3) }, (_, i) => {
    const takes = Array.from({ length: below(3) }, () => of(KINDS));
    const gives = chance(0.7) ? of(KINDS) : null;
    const hasDefault = takes.length > 0 && chance(0.25);
    return { name: `f${i}`, takes, gives, hasDefault, isWritten: gives !== null && chance(0.15) };
  });

  /** The functions that may be called here: one that calls itself, also through another, does so only after an answer. */
  const able = (): readonly Made[] => functions.filter((_, i) => i > inside || isAsked);

  // DEPTH: a value holds others at most three deep.
  function value(kind: Kind, scope: readonly Name[], deep = 0): string {
    const made = bare(kind, scope, deep);
    return chance(0.04) ? `(${made})` : made;
  }
  // DEPTH: as above.
  function bare(kind: Kind, scope: readonly Name[], deep: number): string {
    const own = chance(fit) ? kind : of(KINDS);
    const known = scope.filter((each) => each.kind === own);
    if (known.length > 0 && chance(0.55)) return of(known).name;
    if (deep < 2 && chance(0.25)) {
      const giving = able().filter(({ gives }) => gives === own);
      if (giving.length > 0) return call(of(giving), scope, deep + 1);
    }
    if (outside && chance(0.03)) return kind === "list" && chance(0.3) ? "[page]" : "page";
    if (chance(0.06 * nulls)) return "null";
    const lists = scope.filter((each) => each.kind === "list");
    const rows = scope.filter((each) => each.kind === "rows");
    switch (own) {
      case "whole":
        if (deep < 2 && chance(0.3))
          return `${value("whole", scope, deep + 1)} ${of(["+", "-"])} ${1 + below(5)}`;
        if (lists.length > 0 && chance(0.3)) return part(of(lists), scope);
        return `${below(9)}`;
      case "half":
        return deep < 2 && chance(0.3) ? `${value("half", scope, deep + 1)} + 1` : `${below(9)}.5`;
      case "text":
        if (scope.length > 0 && chance(0.3)) return `"t\${${of(scope).name}}"`;
        return deep < 2 && chance(0.2)
          ? `${value("text", scope, deep + 1)} + "u"`
          : `"${of(["a", "b", "c"])}"`;
      case "list": {
        if (rows.length > 0 && chance(0.3)) return part(of(rows), scope);
        if (chance(0.25)) return "[]";
        return `[${Array.from({ length: 1 + below(2) }, () => value("whole", scope, deep + 1)).join(", ")}]`;
      }
      case "rows":
        return chance(0.2) ? "[]" : `[${value("list", scope, deep + 1)}]`;
    }
  }
  /** An item, by an index that is written out, stands in a variable or is calculated. */
  function part(from: Name, scope: readonly Name[]): string {
    const numbers = scope.filter(({ kind }) => kind === "whole");
    if (numbers.length === 0 || chance(0.6)) return `${from.name}[${below(2)}]`;
    return `${from.name}[${of(numbers).name}${chance(0.3) ? " + 1" : ""}]`;
  }
  function call({ name, takes, hasDefault }: Made, scope: readonly Name[], deep: number): string {
    const given = hasDefault && chance(0.4) ? takes.slice(0, -1) : takes;
    return `${name}(${given.map((kind) => value(kind, scope, deep + 1)).join(", ")})`;
  }
  /** A condition, and the part of a list that holds no `null` where it is met. */
  function condition(scope: readonly Name[]): { readonly asks: string; readonly tested?: Name } {
    const roll = below(10);
    const lists = scope.filter(({ kind }) => kind === "list" || kind === "rows");
    if (roll === 0 && lists.length > 0) {
      const from = of(lists);
      const name = part(from, scope);
      const kind = from.kind === "rows" ? "list" : "whole";
      return { asks: `${name} != null`, tested: { name, kind, isConstant: true } };
    }
    if (roll < 4 && scope.length > 0) return { asks: `${of(scope).name} ${of(["==", "!="])} null` };
    const numbers = scope.filter(({ kind }) => kind === "whole");
    if (roll < 6 && numbers.length > 0) return { asks: `${of(numbers).name} < ${below(9)}` };
    return { asks: roll === 6 ? of(["true", "false", "1 < 2"]) : `askChoice("Q?")` };
  }

  function declare(scope: Name[], indent: string, mayBeGlobal: boolean): void {
    const isUnion = unions && chance(0.15);
    const kind = isUnion ? of(["either", "items", "one of two"] as const) : of(KINDS);
    const name = `v${(names += 1)}`;
    const start = startOf(kind, scope);
    const isWritten = isUnion || chance(0.2);
    const type = isWritten ? `: ${WRITTEN[kind]}${start === "null" ? "?" : ""}` : "";
    const word =
      mayBeGlobal && chance(0.1) ? "global" : chance(0.08) && start !== "null" ? "const" : "let";
    lines.push(`${indent}${word} ${name}${type} = ${start}`);
    scope.push({ name, kind, isConstant: word === "const" });
  }
  function startOf(kind: Name["kind"], scope: readonly Name[]): string {
    if (kind === "either") return value(of(["whole", "text"] as const), scope);
    if (kind === "items") return of(["[]", `[${below(9)}]`, `["a", ${below(9)}]`]);
    if (kind === "one of two") return of(["[]", `[${below(9)}]`, `["a"]`, "page"]);
    return chance(0.12 * nulls) ? "null" : value(kind, scope);
  }
  function store(place: Name, scope: readonly Name[]): string {
    const { name, kind } = place;
    if (kind === "one of two") return `${name} = ${startOf(kind, scope)}`;
    const taken =
      kind === "either" ? of(["whole", "text"] as const) : kind === "items" ? "list" : kind;
    const sign = kind === "text" ? "+=" : of(["+=", "-="]);
    const isSum = (kind === "whole" || kind === "text") && chance(0.25);
    // (`v = v` stores nothing new, and V30 does not say which way of telling its `null` is right)
    const others = isSum ? scope : scope.filter((each) => each !== place);
    return `${name} ${isSum ? sign : "="} ${chance(0.1 * nulls) ? "null" : value(taken, others)}`;
  }

  // DEPTH: blocks nest at most four deep.
  function line(
    scope: Name[],
    indent: string,
    depth: number,
    where: "top" | "function" | "block",
  ): void {
    const add = (text: string): void => void lines.push(`${indent}${text}`);
    const roll = below(20);
    const open = scope.filter(({ isConstant }) => !isConstant);
    if (roll < 4) return declare(scope, indent, depth === 0 && where === "top");
    if (roll < 9 && open.length > 0) return add(store(of(open), scope));
    if (roll < 11) {
      const text = scope.length > 0 ? `"\${${of(scope).name}}"` : `"x"`;
      return add(`say ${text}${chance(0.5) ? ", instant" : ""}`);
    }
    if (roll < 13 && able().length > 0) return add(call(of(able()), scope, 1));
    if (roll === 13) return add("wait 1 s");
    if (depth > 2) return add(`say "y", instant`);
    const inner = (own: readonly Name[] = [], at = where): void =>
      block([...scope, ...own], `${indent}  `, depth + 1, at);
    if (roll < 16) {
      const { asks, tested } = condition(scope);
      const before = isAsked;
      add(`if ${asks} {`);
      isAsked ||= asks.startsWith("askChoice");
      inner(tested === undefined ? [] : [tested]);
      isAsked = before;
      if (chance(0.4)) {
        add("} else {");
        inner();
      }
    } else if (roll === 16) {
      add(`while ${chance(0.7) ? `askChoice("Q?")` : condition(scope).asks} {`);
      inner();
    } else if (roll === 17) {
      add(`repeat ${chance(0.6) ? below(3) : value("whole", scope)} {`);
      inner();
    } else if (roll === 18) {
      const lists = scope.filter(({ kind }) => kind === "list" || kind === "rows");
      const from = lists.length > 0 ? of(lists) : { name: "[1, 2]", kind: "list" };
      const name = `i${(names += 1)}`;
      add(`for ${name} in ${from.name} {`);
      inner([{ name, kind: from.kind === "rows" ? "list" : "whole", isConstant: true }]);
    } else {
      add(`showPermanentButton "B${(names += 1)}" {`);
      inner([], "block");
    }
    add("}");
  }
  function block(
    scope: Name[],
    indent: string,
    depth: number,
    where: "top" | "function" | "block",
  ): void {
    for (let count = 1 + below(3); count > 0; count -= 1) line(scope, indent, depth, where);
    if (where === "function" && chance(0.15)) lines.push(`${indent}return`);
    else if (chance(0.04)) lines.push(`${indent}exit`);
  }

  const top: Name[] = [];
  const half = Math.ceil(size / 2);
  for (let i = 0; i < half; i += 1) line(top, "", 0, "top");
  // (a function stands between the lines, so that a call may come before what it reads has its value)
  for (const [i, { name, takes, gives, hasDefault, isWritten }] of functions.entries()) {
    inside = i;
    const own = takes.map((kind, i) => ({
      name: `p${name.slice(1)}${i}`,
      kind,
      isConstant: false,
    }));
    const given = own.map((each, i) => {
      const type = chance(0.2) ? `: ${WRITTEN[each.kind]}` : "";
      const isLast = i === own.length - 1;
      const fallback = isLast && hasDefault ? ` = ${value(each.kind, top)}` : "";
      return `${each.name}${type}${fallback}`;
    });
    const result = isWritten ? `: ${WRITTEN[gives!]}` : "";
    lines.push(`function ${name}${own.length > 0 ? `(${given.join(", ")})` : ""}${result} {`);
    const scope: Name[] = [...top, ...own];
    for (let count = 1 + below(4); count > 0; count -= 1) {
      line(scope, "  ", 1, "function");
      if (gives !== null && chance(0.2)) {
        isAsked = true;
        lines.push(`  if askChoice("Q?") { return ${value(gives, scope)} }`);
        isAsked = false;
      }
    }
    if (gives !== null) lines.push(`  return ${value(gives, scope)}`);
    lines.push("}");
  }
  inside = -1;
  for (let i = half; i < size; i += 1) line(top, "", 0, "top");
  return [...lines, "exit", ""].join("\n");
}

const FROM = Number(process.env["TEASESCRIPT_CHECKER_FROM"] ?? 0);
const RANDOM_SCRIPTS = Number(process.env["TEASESCRIPT_CHECKER_SCRIPTS"] ?? 120);
const MIXED: Mix = { size: 8, fit: 0.9, nulls: 0.7, unions: true, outside: true };
const RIGHT: Mix = { ...MIXED, fit: 1, nulls: 0.2 };

/**
 * Runs `check` on every random script, one in two of which is right for the most part, and names each fault with it. It
 * gives null for a script that holds a form which the checker does not take: of those there may be few.
 */
export async function onRandomScripts(
  check: (
    source: string,
    seed: number,
  ) => readonly string[] | null | Promise<readonly string[] | null>,
): Promise<void> {
  const faults: string[] = [];
  let notTaken = 0;
  for (let seed = FROM; seed < FROM + RANDOM_SCRIPTS; seed += 1) {
    const source = randomScript(seed, seed % 2 === 0 ? MIXED : RIGHT);
    let found: readonly string[] | null;
    try {
      found = await check(source, seed);
    } catch (error) {
      found = [`it throws ${String(error)}`];
    }
    if (found === null) notTaken += 1;
    for (const fault of found ?? []) faults.push(`script ${seed}: ${fault}\n${source}`);
  }
  assert.deepEqual(faults.slice(0, 3), []);
  assert.ok(notTaken * 4 < RANDOM_SCRIPTS, `${notTaken} of ${RANDOM_SCRIPTS} are not taken`);
}
