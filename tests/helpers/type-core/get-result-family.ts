// #4306's generated family: a `get`'s result, by its receiver, its default, how it arrives at the use and the use, each
// case with V30's answer derived here from the case's axes before any run (V30 §§12, 16, 18; ADR 0021 1.3, 7.2).

/**
 * The receivers, each with the kind its element holds there: open (no element yet), possible (present where the outside
 * value is `7`), decided, outside.
 */
const RECEIVERS = {
  "list-open": { lines: ["let h = []"], key: "0", element: "open" },
  "list-possible": {
    lines: ["let h = []", "if hostValue == 7 { h.add(5) }"],
    key: "0",
    element: "possible",
  },
  "list-decided": { lines: ["let h = [5]"], key: "0", element: "integer" },
  "list-written": { lines: ["let h: list[integer] = []"], key: "0", element: "integer" },
  "list-outside": { lines: ["let h: list = [hostValue]"], key: "0", element: "outside" },
  "dict-open": { lines: ["let h = dict{}"], key: '"a"', element: "open" },
  "dict-decided": { lines: ["let h = dict{b: 5}"], key: '"a"', element: "integer" },
  "dict-written": {
    lines: ["let h: dict[string, integer] = dict{}"],
    key: '"a"',
    element: "integer",
  },
  "dict-outside": { lines: ["let h: dict = dict{a: hostValue}"], key: '"a"', element: "outside" },
} as const;

/** The defaults: a whole number, `null`, and outside data. */
const DEFAULTS = [
  ["one", "1"],
  ["null", "null"],
  ["host", "hostValue"],
] as const;
type DefaultName = (typeof DEFAULTS)[number][0];

/** How the result reaches the use: its setup lines and the expression the use reads, from the `get` `g`. */
const ARRIVALS: Readonly<
  Record<string, (g: string, d: string) => { lines: string[]; at: string }>
> = {
  stand: (g) => ({ lines: [], at: g }),
  bind: (g) => ({ lines: [`let v = ${g}`], at: "v" }),
  copy: (g) => ({ lines: [`let v = ${g}`, "let w = v"], at: "w" }),
  property: (g) => ({ lines: [`let box = {v: ${g}}`], at: "box.v" }),
  "outer-default": (g) => ({ lines: ["let k = []"], at: `k.get(0, default: ${g})` }),
  "otherwise-left": (g, d) => ({ lines: [], at: `(${g} otherwise ${d})` }),
};

/**
 * The uses: a literal beside text in both orders and a store into a written `string?`, which a whole number does not
 * fit; a literal beside a whole number, which it fits, `null` too; and a `repeat`'s count, which takes a whole number
 * and no `null` (V30 §18).
 */
const USES: Readonly<
  Record<string, { lines: (v: string) => string[]; says: string; fits: "text" | "whole" | "count" }>
> = {
  "literal-first": {
    lines: (v) => [`let ys = [${v}, "t"]`, "say ys.length"],
    says: "2",
    fits: "text",
  },
  "literal-last": {
    lines: (v) => [`let ys = ["t", ${v}]`, "say ys.length"],
    says: "2",
    fits: "text",
  },
  store: {
    lines: (v) => [`let s: string? = ${v}`, 'say s otherwise "none"'],
    says: "none",
    fits: "text",
  },
  "beside-whole": {
    lines: (v) => [`let ys = [${v}, 2]`, "say ys.length"],
    says: "2",
    fits: "whole",
  },
  repeat: { lines: (v) => [`repeat ${v} {}`, 'say "done"'], says: "done", fits: "count" },
};

/** The result's type by V30: a kind, its optional form, `null` alone, or a value the compiler cannot know. */
type ResultType = "integer" | "optional" | "null" | "unknown";

/**
 * V30 §16 and ADR 0021 7.2: the default types the result where the element is open, else it has the element's type,
 * optional with a `null` default; outside data checked at the `get` (ruling 63965 on #4217) leaves the default's type.
 */
function resultType(element: string, d: DefaultName): ResultType {
  if (element === "open") return d === "one" ? "integer" : d === "null" ? "null" : "unknown";
  if (element === "outside") return d === "one" ? "integer" : "unknown";
  return d === "null" ? "optional" : "integer";
}

/** V30's answer: a compile error on the use's first line (`code` where the text gives one, at `at` where it is fixed), a run, or a checked run. */
export type GetAnswer =
  | {
      readonly kind: "error";
      readonly code: string | null;
      readonly line: number;
      readonly at: string | null;
    }
  /** `host`: the outside value the run is given, a whole number where an outside default must be one. */
  | { readonly kind: "plays"; readonly says: string; readonly host: number | null }
  | {
      readonly kind: "checked";
      readonly fits: string | number;
      readonly says: string;
      readonly misfits: string | number;
    };

export interface GetCase {
  readonly name: string;
  readonly source: string;
  readonly answer: GetAnswer;
  /** The use's first line, from 1. */
  readonly line: number;
  /**
   * The issue that holds a row #4306 leaves at the base's answer, where V30 answers otherwise: an arm r4-482 does not
   * settle (#5342), outside data with a known default (#5170).
   */
  readonly residual?: string;
  /**
   * Of such a row, the outside values with which a whole number reaches the use (`7`, a possible receiver's element;
   * `8`, its default, unless `null`), each of whose runs stops with TSR058 on the use's line where no compile error
   * stands: no whole number where text is wanted unchecked (V30 §12, whatever the issue holds). Empty for other rows.
   */
  readonly floor: readonly number[];
}

/**
 * Every case, receiver × default × arrival × use, but an issue's row with no floor (#5342, #5343). A known (optional)
 * integer where text is wanted is the error, and plays beside a whole number; `null` fits every use but a count, where a
 * `null` default's result is the error; an unknown value, and a found outside element with a known default, are checked
 * where a known type takes them: of `"x"` and `7`, the one the use takes passes, the other fails the run.
 */
export function getResultCases(): GetCase[] {
  const cases: GetCase[] = [];
  for (const [receiverName, receiver] of Object.entries(RECEIVERS))
    for (const [defaultName, d] of DEFAULTS)
      for (const [arrivalName, arrival] of Object.entries(ARRIVALS))
        for (const [useName, use] of Object.entries(USES)) {
          const g = `h.get(${receiver.key}, default: ${d})`;
          const { lines, at } = arrival(g, d);
          const useLines = use.lines(at);
          const all = [...receiver.lines, ...lines, ...useLines];
          const line = receiver.lines.length + lines.length + 1;
          const type = resultType(receiver.element, defaultName);
          const text = use.fits === "text";
          const count = use.fits === "count";
          const found = receiver.element === "outside";
          const answer: GetAnswer =
            (type === "unknown" || (found && !text)) && !(count && defaultName === "null")
              ? text
                ? {
                    kind: "checked",
                    fits: "x",
                    says: useName === "store" ? "x" : use.says,
                    misfits: 7,
                  }
                : { kind: "checked", fits: 7, says: use.says, misfits: "x" }
              : !count && (type === "null" || !text)
                ? { kind: "plays", says: use.says, host: defaultName === "host" ? 7 : null }
                : count && type === "integer"
                  ? { kind: "plays", says: use.says, host: defaultName === "host" ? 7 : null }
                  : {
                      kind: "error",
                      code: text && useName !== "store" ? "TSV044" : null,
                      line,
                      at:
                        useName === "literal-first"
                          ? '"t"'
                          : useName === "literal-last" &&
                              (arrivalName === "bind" || arrivalName === "copy")
                            ? at
                            : null,
                    };
          const residual =
            receiver.element === "possible" ||
            (text && receiver.element === "integer" && defaultName === "host")
              ? "#5342"
              : text && receiverName.endsWith("-written") && defaultName === "null"
                ? "#5343"
                : found && type === "integer" && text
                  ? "#5170"
                  : undefined;
          const floor =
            residual !== undefined && residual !== "#5343" && text
              ? defaultName === "null"
                ? [7]
                : [7, 8]
              : [];
          if (residual !== undefined && floor.length === 0) continue;
          cases.push({
            name: `${receiverName}/${defaultName}/${arrivalName}/${useName}`,
            source: `${all.join("\n")}\nexit\n`,
            answer,
            line,
            floor,
            ...(residual === undefined ? {} : { residual }),
          });
        }
  return cases;
}
