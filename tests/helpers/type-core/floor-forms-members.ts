/**
 * `tests/families/floor-forms.mjs --members`: #4006's tested step × edge × consumer and refused read roles; #4007's edge
 * × other store's receiving role × order × place read. The dispatch's axes are tables keyed by its own types
 * (`PathStep["kind"]`, `Supply["kind"]`, `readNode`'s roles), so a form it gains fails to compile here until it has a
 * row; the receiving roles, the order and the read's place are fixed lists.
 */
import type { PathStep } from "../../../src/type-inference/core/narrowing/narrowings.js";
import type { Supply } from "../../../src/type-inference/core/narrowing/transport.js";
import type { ProjectionKind } from "../../../src/type-inference/core/program.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";

const OBJ = (fields: Record<string, SerializableRuntimeValue>): SerializableRuntimeValue => ({
  kind: "object",
  properties: Object.entries(fields).map(([name, value]) => ({ name, value })),
});
const LIST = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
  kind: "list",
  items,
});
const DICT = (entries: Record<string, SerializableRuntimeValue>): SerializableRuntimeValue => ({
  kind: "dict",
  entries: Object.entries(entries).map(([key, value]) => ({ key, value })),
});

/** A tested step: the outside value's shape, the lines before the test, its spelling and the read role it takes. */
interface Step {
  readonly value: (inside: SerializableRuntimeValue) => SerializableRuntimeValue;
  readonly before: readonly string[];
  readonly spelled: string;
  readonly read: ReadRole;
}

/** Each path step kind, as `pathAt` makes it; a fixed and a held step's number and text both (an index, a key). */
const STEPS = {
  property: [{ value: (v) => OBJ({ p0: v }), before: [], spelled: ".p0", read: "property" }],
  fixed: [
    { value: (v) => LIST(v, 3), before: [], spelled: "[0]", read: "index" },
    { value: (v) => DICT({ k: v }), before: [], spelled: '["k"]', read: "index" },
  ],
  variable: [
    { value: (v) => LIST(v, 3), before: ["let i = 0"], spelled: "[i]", read: "index" },
    { value: (v) => DICT({ k: v }), before: ['let key = "k"'], spelled: "[key]", read: "index" },
  ],
  // (`.random()` selects anew, so no tested path names it: a read `carry` refuses)
  element: [{ value: (v) => LIST(v, v), before: [], spelled: ".random()", read: "selection" }],
} satisfies Record<PathStep["kind"], readonly Step[]>;

/** A supplying edge: the lines that make `b` from the tested `a`, and how `b`'s read reaches the tested path. */
interface Edge {
  readonly name: string;
  readonly lines: readonly string[];
  readonly reach: string;
}

/**
 * Each supply kind's edges: a read through a stretch, a store, a prefix's store or a list, dict or record literal's
 * cell (a held index among them); a join's ways, every way supplied or one.
 */
const SUPPLIES = {
  read: [
    { name: "direct", lines: [], reach: "a" },
    { name: "copy", lines: ["let b = a"], reach: "b" },
    { name: "stretch", lines: ["let t = a", "let b = t"], reach: "b" },
    { name: "prefix-store", lines: ["let b = {box: u}", "b.box = a"], reach: "b.box" },
    { name: "list-cell", lines: ["let b = [a, u]"], reach: "b[0]" },
    { name: "held-cell", lines: ["let b = [a, u]", "let j = 0"], reach: "b[j]" },
    { name: "dict-cell", lines: ["let b = dict{ box: a, other: u }"], reach: 'b["box"]' },
    { name: "object-cell", lines: ["let b = {box: a}"], reach: "b.box" },
  ],
  ways: [
    { name: "all-ways", lines: ["let b = a", "if flag { b = a }"], reach: "b" },
    { name: "some-ways", lines: ["let b = u", "if flag { b = a }"], reach: "b" },
  ],
} satisfies Record<Supply["kind"], readonly Edge[]>;

/**
 * `readNode`'s roles: an index (`a[0]`, `a[i]`, its own arm) or else a projection's kind (`ProjectionKind`), where
 * `element` is a synthetic visit (a pair loop's value, an `add`'s target).
 */
type ReadRole = "index" | ProjectionKind;

/**
 * Whether `readNode` takes each role: an index, a property's and a selection's read; a synthetic element visit, a
 * loop's visit and a length borrow their owner's node and answer alone.
 */
const READS = {
  index: true,
  property: true,
  selection: true,
  element: false,
  iteration: false,
  length: false,
} as const satisfies Record<ReadRole, boolean>;

/** The roles `readNode` refuses (`READS`). */
type Refused = { [R in ReadRole]: (typeof READS)[R] extends false ? R : never }[ReadRole];

/** A source per refused role: the tested value reached through the visit, its copy's later store checked. */
const REFUSED = {
  element: {
    source:
      "let a = w\nif a is dict[string, string] {\nlet b = a\nfor key, x in b {\nlet c = x\nc = v\nsay c\n}\n}\nexit\n",
    value: DICT({ k: "seed" }),
  },
  iteration: {
    source:
      "let a = w\nif a is list[string] {\nlet b = a\nfor x in b {\nlet c = x\nc = v\nsay c\n}\n}\nexit\n",
    value: LIST("seed"),
  },
  length: {
    source:
      "let a = w\nif a is list[string] {\nlet b = a\nlet c = b.length\nc = v\nsay c\n}\nexit\n",
    value: LIST("seed"),
  },
} satisfies Record<Refused, { readonly source: string; readonly value: SerializableRuntimeValue }>;

/** A consumer of the read: a copy whose later store of `v` is checked, or a place written `string`. */
const CONSUMERS = {
  decision: (read: string) => [`let c = ${read}`, "c = v", "say c"],
  written: (read: string) => [`let s: string = ${read}`, "say s"],
} as const;

/**
 * The store beside the deciding one, by the receiving slot it owes: a store of another proved kind, and outside data's
 * store, whose landing is checked; a budget stop makes no source-made store.
 */
const OTHER = { store: "2", ingress: "v", stopped: null } as const;

/** The other store before the deciding one (it stores first) or after it. */
const ORDER = ["before", "after"] as const;

/** No read of the place, a read between its two stores (the first store's occurrence), or one after both. */
const PLACE_READS = ["none", "occurrence", "receiving"] as const;

interface Member {
  readonly name: string;
  readonly tags: Readonly<Record<string, string>>;
  readonly source: string;
  readonly globals: readonly string[];
  readonly runs: readonly Readonly<Record<string, SerializableRuntimeValue>>[];
}

/** `v`, the later store into the copy: a number that a `string` place refuses, and a text. */
const STORED: readonly SerializableRuntimeValue[] = [2, "seed"];

/** Every member, in a fixed order: step × edge × consumer, each refused read role, then the receiving decision's. */
export function members(): Member[] {
  const made: Member[] = [];
  const steps: readonly (readonly [string, readonly Step[]])[] = Object.entries(STEPS);
  const supplies: readonly (readonly [string, readonly Edge[]])[] = Object.entries(SUPPLIES);
  for (const [stepKind, kinds] of steps)
    for (const [index, step] of kinds.entries())
      for (const [supply, edges] of supplies)
        for (const edge of edges)
          for (const [consumer, lines] of Object.entries(CONSUMERS)) {
            const read = `${edge.reach}${step.spelled}`;
            const source = [
              "let a = w",
              ...step.before,
              `if a${step.spelled} is string {`,
              ...edge.lines,
              ...lines(read),
              "}",
              "exit",
              "",
            ].join("\n");
            const tags = {
              step: stepKind,
              variant: String(index),
              read: step.read,
              supply,
              edge: edge.name,
              consumer,
            };
            made.push({
              name: Object.values(tags).join("/"),
              tags,
              source,
              globals: ["flag", "u", "v", "w"],
              runs: [false, true].flatMap((flag) =>
                STORED.map((v) => ({ w: step.value("seed"), u: step.value(3), flag, v })),
              ),
            });
          }
  for (const [role, { source, value }] of Object.entries(REFUSED))
    made.push({
      name: `refused-read/${role}`,
      tags: { read: role },
      source,
      globals: ["v", "w"],
      runs: STORED.map((v) => ({ w: value, v })),
    });
  const step = STEPS.property[0]!;
  for (const [supply, edges] of supplies)
    for (const edge of edges)
      for (const [role, other] of Object.entries(OTHER)) {
        if (other === null) continue;
        for (const order of ORDER)
          for (const placeRead of PLACE_READS) {
            const decider = `${edge.reach}${step.spelled}`;
            const [first, second] = order === "before" ? [other, decider] : [decider, other];
            const source = [
              "let a = w",
              `if a${step.spelled} is string {`,
              ...edge.lines,
              `let c = ${first}`,
              ...(placeRead === "occurrence" ? ["say c"] : []),
              `c = ${second}`,
              ...(placeRead === "receiving" ? ["say c"] : []),
              "}",
              "exit",
              "",
            ].join("\n");
            const tags = { decision: "receiving", supply, edge: edge.name, role, order, placeRead };
            // (only a join reads `flag` and only an ingress store `v`: each other source runs once per input it reads)
            const flags = supply === "ways" ? [false, true] : [false];
            const stored = other === OTHER.ingress ? STORED : STORED.slice(0, 1);
            made.push({
              name: Object.values(tags).join("/"),
              tags,
              source,
              globals: ["flag", "u", "v", "w"],
              runs: flags.flatMap((flag) =>
                stored.map((v) => ({ w: step.value("seed"), u: step.value(3), flag, v })),
              ),
            });
          }
      }
  return made;
}
