// #4006's deciding cases on the candidate route in the four held modes: a tested outside value keeps its type through
// a selection, a cell, a copy, a join and a stretch (#4006, #4028, #4030, #4031), less what live null and negative tests
// on the way exclude; a moved selector, a reorder and a removal end it; it never narrows a place's own `number`. Ends
// were stated before either compiler ran; #4848 is a residual (#4007, #3986, #4029: the receiving decision's test).

import assert from "node:assert/strict";
import test from "node:test";

import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { publishedRoute } from "../../helpers/type-core-oracles.js";
import { firstStop } from "../../helpers/type-core/emitted-build.js";

interface Case {
  readonly name: string;
  readonly source: string;
  readonly globals: readonly string[];
  /** Each run's globals and its end: a failed check's code at a line (`TSR058@L`) or what it says (`said:X`). */
  readonly runs: readonly (readonly [Readonly<Record<string, SerializableRuntimeValue>>, string])[];
}

/** The stretch row's outside value: `w.p.q.r`, a text. */
const STRETCHED: SerializableRuntimeValue = {
  kind: "object",
  properties: [
    {
      name: "p",
      value: {
        kind: "object",
        properties: [
          { name: "q", value: { kind: "object", properties: [{ name: "r", value: "seed" }] } },
        ],
      },
    },
  ],
};

const CASES: readonly Case[] = [
  {
    name: "i4006/fixed-index/read",
    // V30 §13: a stable selected path keeps its own fact; V30 §12: a copy takes its source's kind (r4-472)
    source: "let a=[w]\nif a[0] is string {\nlet c=a[0]\nc=v // target\nsay c\n}",
    globals: ["v", "w"],
    runs: [
      [{ w: "seed", v: 2 }, "TSR058@4"],
      [{ w: "seed", v: "seed" }, "said:seed"],
    ],
  },
  {
    name: "i4006/fixed-key/copy/read",
    // V30 §13: a stable selected path keeps its own fact; V30 §12: a copy takes its source's kind (r4-472)
    source:
      'let a = w\nif a["k"] is string {\nlet b = a\nlet c = b["k"]\nc = v // target\nsay c\n}',
    globals: ["v", "w"],
    runs: [
      [{ w: { kind: "dict", entries: [{ key: "k", value: "seed" }] }, v: 2 }, "TSR058@5"],
      [{ w: { kind: "dict", entries: [{ key: "k", value: "seed" }] }, v: "seed" }, "said:seed"],
    ],
  },
  {
    name: "i4006/held-key/copy/read",
    // V30 §13: a stable selected path keeps its own fact; V30 §12: a copy takes its source's kind (r4-472)
    source:
      'let a = w\nlet key = "k"\nif a[key] is string {\nlet b = a\nlet c = b[key]\nc = v // target\nsay c\n}',
    globals: ["v", "w"],
    runs: [
      [{ w: { kind: "dict", entries: [{ key: "k", value: "seed" }] }, v: 2 }, "TSR058@6"],
      [{ w: { kind: "dict", entries: [{ key: "k", value: "seed" }] }, v: "seed" }, "said:seed"],
    ],
  },
  {
    name: "i4006/held-index/read",
    // V30 §13: a stable selected path keeps its own fact; V30 §12: a copy takes its source's kind (r4-472)
    source: "let a = [w]\nlet i = 0\nif a[i] is string {\nlet c = a[i]\nc = v // target\nsay c\n}",
    globals: ["v", "w"],
    runs: [
      [{ w: "seed", v: 2 }, "TSR058@5"],
      [{ w: "seed", v: "seed" }, "said:seed"],
    ],
  },
  {
    name: "i4028/later-whole/read",
    // V30 §12 first settling store; r4-472: outside data reaching the copy is checked by its decided type
    source:
      "let a = w\nlet b = u\nif a.p0 is string {\nb = a\nlet c = b.p0\nc = v // target\nsay c\n}",
    globals: ["u", "v", "w"],
    runs: [
      [
        {
          w: { kind: "object", properties: [{ name: "p0", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p0", value: "seed" }] },
          v: 2,
        },
        "TSR058@6",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p0", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p0", value: "seed" }] },
          v: "seed",
        },
        "said:seed",
      ],
    ],
  },
  {
    name: "i4028/later-whole/store, early-host-ingress",
    // V30 §12 first settling store, and the decided type holds before the store that decides it; r4-472: outside
    // data reaching the copy is checked by its decided type
    source: "let a = w\nlet b = u\nif a.p0 is string {\nb = a\nb.p0 = v // target\nsay b.p0\n}",
    globals: ["u", "v", "w"],
    runs: [
      [
        {
          w: { kind: "object", properties: [{ name: "p0", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p0", value: "seed" }] },
          v: 2,
        },
        "TSR058@5",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p0", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p0", value: "seed" }] },
          v: "seed",
        },
        "said:seed",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p0", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p0", value: 5 }] },
          v: 2,
        },
        "TSR058@2",
      ],
    ],
  },
  {
    name: "i4029/two-cells/read",
    // V30 §13: a stable selected path keeps its own fact; V30 §12: a copy takes its source's kind (r4-472)
    source:
      "let a = w\nif a.p0 is string {\nlet b = [a, u]\nlet c = b[0].p0\nc = v // target\nsay c\n}",
    globals: ["u", "v", "w"],
    runs: [
      [
        {
          w: { kind: "object", properties: [{ name: "p0", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p0", value: "seed" }] },
          v: 2,
        },
        "TSR058@5",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p0", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p0", value: "seed" }] },
          v: "seed",
        },
        "said:seed",
      ],
    ],
  },
  {
    name: "i4029/unproved-replacement/store",
    // V30 §12 first settling store; r4-472: outside data reaching the copy is checked by its decided type
    source: "let a = w\nif a.p0 is string {\nlet b = a\nb = u\nb.p0 = v // target\nsay b.p0\n}",
    globals: ["u", "v", "w"],
    runs: [
      [
        {
          w: { kind: "object", properties: [{ name: "p0", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p0", value: "seed" }] },
          v: 2,
        },
        "TSR058@5",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p0", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p0", value: "seed" }] },
          v: "seed",
        },
        "said:seed",
      ],
    ],
  },
  {
    name: "i4029/unproved-replacement/read",
    // V30 §12 first settling store; r4-472: outside data reaching the copy is checked by its decided type
    source:
      "let a = w\nif a.p0 is string {\nlet b = a\nb = u\nlet c = b.p0\nc = v // target\nsay c\n}",
    globals: ["u", "v", "w"],
    runs: [
      [
        {
          w: { kind: "object", properties: [{ name: "p0", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p0", value: "seed" }] },
          v: 2,
        },
        "TSR058@6",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p0", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p0", value: "seed" }] },
          v: "seed",
        },
        "said:seed",
      ],
    ],
  },
  {
    name: "i4030/literal-field/read",
    // V30 §13: a stable selected path keeps its own fact; V30 §12: a copy takes its source's kind (r4-472)
    source:
      "let a = [w]\nif a[0].p0 is string {\nlet b = {box: [a[0]]}\nlet c = b.box[0].p0\nc = v // target\nsay c\n}",
    globals: ["v", "w"],
    runs: [
      [{ w: { kind: "object", properties: [{ name: "p0", value: "seed" }] }, v: 2 }, "TSR058@5"],
      [
        { w: { kind: "object", properties: [{ name: "p0", value: "seed" }] }, v: "seed" },
        "said:seed",
      ],
    ],
  },
  {
    name: "i4030/nested-literal-cell/store",
    // V30 §13: a stable selected path keeps its own fact; V30 §12: a copy takes its source's kind (r4-472)
    source:
      "let a = {box: [w]}\nif a.box[0].p0 is string {\nlet b = [{box: a.box[0]}]\nb[0].box.p0 = v // target\nsay b[0].box.p0\n}",
    globals: ["v", "w"],
    runs: [
      [{ w: { kind: "object", properties: [{ name: "p0", value: "seed" }] }, v: 2 }, "TSR058@4"],
      [
        { w: { kind: "object", properties: [{ name: "p0", value: "seed" }] }, v: "seed" },
        "said:seed",
      ],
    ],
  },
  {
    name: "i4031/inherited-sibling/read",
    // V30 §12 first settling store; r4-472: outside data reaching the copy is checked by its decided type
    source:
      "let a=w\nif a.p0 is string {\nlet cap = a\ncap.spare = u\nlet b = cap\nlet c=b.p0\nc = v // target\nsay c\n}",
    globals: ["u", "v", "w"],
    runs: [
      [
        {
          w: {
            kind: "object",
            properties: [
              { name: "p0", value: "seed" },
              { name: "spare", value: 1 },
            ],
          },
          u: 3,
          v: 2,
        },
        "TSR058@7",
      ],
      [
        {
          w: {
            kind: "object",
            properties: [
              { name: "p0", value: "seed" },
              { name: "spare", value: 1 },
            ],
          },
          u: 3,
          v: "seed",
        },
        "said:seed",
      ],
    ],
  },
  {
    name: "i4031/same-proof-repeated/read",
    // V30 §12 first settling store; r4-472: outside data reaching the copy is checked by its decided type
    source:
      "let a=w\nif a.p0 is string {\nlet cap = a\nlet b = cap\nb = cap\nlet c=b.p0\nc = v // target\nsay c\n}",
    globals: ["v", "w"],
    runs: [
      [{ w: { kind: "object", properties: [{ name: "p0", value: "seed" }] }, v: 2 }, "TSR058@7"],
      [
        { w: { kind: "object", properties: [{ name: "p0", value: "seed" }] }, v: "seed" },
        "said:seed",
      ],
    ],
  },
  {
    name: "i4031/same-proof-joined/read",
    // V30 §12 first settling store; r4-472: outside data reaching the copy is checked by its decided type
    source:
      "let a=w\nif a.p0 is string {\nlet cap = a\nlet b = cap\nif flag { b = cap } else { b = cap }\nlet c=b.p0\nc = v // target\nsay c\n}",
    globals: ["flag", "v", "w"],
    runs: [
      [
        { w: { kind: "object", properties: [{ name: "p0", value: "seed" }] }, flag: true, v: 2 },
        "TSR058@7",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p0", value: "seed" }] },
          flag: true,
          v: "seed",
        },
        "said:seed",
      ],
    ],
  },
  {
    name: "i4031/inherited-sibling/store",
    // V30 §12 first settling store; r4-472: outside data reaching the copy is checked by its decided type
    source:
      "let a=w\nif a.p0 is string {\nlet cap = a\ncap.spare = u\nlet b = cap\nb.p0 = v // target\nsay b.p0\n}",
    globals: ["u", "v", "w"],
    runs: [
      [
        {
          w: {
            kind: "object",
            properties: [
              { name: "p0", value: "seed" },
              { name: "spare", value: 1 },
            ],
          },
          u: 3,
          v: 2,
        },
        "TSR058@6",
      ],
      [
        {
          w: {
            kind: "object",
            properties: [
              { name: "p0", value: "seed" },
              { name: "spare", value: 1 },
            ],
          },
          u: 3,
          v: "seed",
        },
        "said:seed",
      ],
    ],
  },
  {
    name: "i4031/same-proof-repeated/store",
    // V30 §12 first settling store; r4-472: outside data reaching the copy is checked by its decided type
    source:
      "let a=w\nif a.p0 is string {\nlet cap = a\nlet b = cap\nb = cap\nb.p0 = v // target\nsay b.p0\n}",
    globals: ["v", "w"],
    runs: [
      [{ w: { kind: "object", properties: [{ name: "p0", value: "seed" }] }, v: 2 }, "TSR058@6"],
      [
        { w: { kind: "object", properties: [{ name: "p0", value: "seed" }] }, v: "seed" },
        "said:seed",
      ],
    ],
  },
  {
    name: "i4031/same-proof-joined/store",
    // V30 §12 first settling store; r4-472: outside data reaching the copy is checked by its decided type
    source:
      "let a=w\nif a.p0 is string {\nlet cap = a\nlet b = cap\nif flag { b = cap } else { b = cap }\nb.p0 = v // target\nsay b.p0\n}",
    globals: ["flag", "v", "w"],
    runs: [
      [
        { w: { kind: "object", properties: [{ name: "p0", value: "seed" }] }, flag: true, v: 2 },
        "TSR058@6",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p0", value: "seed" }] },
          flag: true,
          v: "seed",
        },
        "said:seed",
      ],
    ],
  },
  {
    name: "capture before the selector moves",
    // V30 §13: the test proves `a[i]` for the `i` it read, so a copy read before `i` moves keeps the proof
    source:
      "let a = w\nlet i = 0\nif a[i] is string {\nlet b = a\nlet c = b[i]\ni = 1\nc = v\nsay c\n}",
    globals: ["v", "w"],
    runs: [
      [{ w: { kind: "list", items: ["seed", null] }, v: 2 }, "TSR058@7"],
      [{ w: { kind: "list", items: ["seed", null] }, v: "seed" }, "said:seed"],
    ],
  },
  {
    name: "capture after the selector moves",
    // V30 §13: once `i` moves, `b[i]` may select another cell, so nothing carries the proof
    source:
      "let a = w\nlet i = 0\nif a[i] is string {\nlet b = a\ni = 1\nlet c = b[i]\nc = v\nsay c\n}",
    globals: ["v", "w"],
    runs: [[{ w: { kind: "list", items: ["seed", null] }, v: 2 }, "said:2"]],
  },
  {
    name: "a reorder on one way",
    // V30 §13: a reorder on one way may move the tested cell, so the join carries no proof
    source:
      "let a = w\nif a[0] is string {\nlet b = a\nif flag { b.reverse() }\nlet c = b[0]\nc = v\nsay c\n}",
    globals: ["flag", "v", "w"],
    runs: [[{ w: { kind: "list", items: ["seed", 3] }, flag: false, v: 2 }, "said:2"]],
  },
  {
    name: "a removal on one way",
    // V30 §13: a removal on one way may move the tested cell, so the join carries no proof
    source:
      "let a = w\nif a[0] is string {\nlet b = a\nif flag { b.removeAt(0) }\nlet c = b[0]\nc = v\nsay c\n}",
    globals: ["flag", "v", "w"],
    runs: [[{ w: { kind: "list", items: ["seed", 3] }, flag: false, v: 2 }, "said:2"]],
  },
  {
    name: "a join of an untested way",
    // #4028: the proved way decides `b.p0`, so the outside store on the other way is checked at its own line
    source:
      "let a = w\nlet b = u\nif a.p0 is string {\nif flag { b = a } else { b = x }\nlet c = b.p0\nc = v\nsay c\n}",
    globals: ["flag", "u", "v", "w", "x"],
    runs: [
      [
        {
          w: { kind: "object", properties: [{ name: "p0", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p0", value: "ok" }] },
          x: { kind: "object", properties: [{ name: "p0", value: 3 }] },
          flag: false,
          v: 2,
        },
        "TSR058@4",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p0", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p0", value: "ok" }] },
          x: { kind: "object", properties: [{ name: "p0", value: 3 }] },
          flag: true,
          v: 2,
        },
        "TSR058@6",
      ],
    ],
  },
  {
    name: "a bypass that keeps a proved value",
    // a way that stores nothing keeps the proved value the branch point had, so the join carries it
    source:
      "let a = w\nif a[0] is string {\nlet b = a\nif flag { b = a }\nlet c = b[0]\nc = v\nsay c\n}",
    globals: ["flag", "v", "w"],
    runs: [
      [{ w: { kind: "list", items: ["seed", 3] }, flag: false, v: 2 }, "TSR058@6"],
      [{ w: { kind: "list", items: ["seed", 3] }, flag: true, v: "seed" }, "said:seed"],
    ],
  },
  {
    name: "a stretch of projected copies",
    // clause 5: a stretch of projected copies carries the tested path in the source's order of steps
    source:
      "let a = w\nif a.p.q.r is string {\nlet b = a.p\nlet c = b.q\nlet d = c.r\nd = v\nsay d\n}",
    globals: ["v", "w"],
    runs: [
      [{ w: STRETCHED, v: 2 }, "TSR058@6"],
      [{ w: STRETCHED, v: "seed" }, "said:seed"],
    ],
  },
  {
    name: "a copy keeps its source's number beside a carried integer",
    // V30 §§12–13: `b` is a `number` by its first store, so its copy is one though `b = a` carries an `integer`
    source:
      "let a = w\nlet b = 1.5\nif flag { b = u }\nif a is integer {\nb = a\nlet c = b\nc = v\nsay c\n}",
    globals: ["flag", "u", "v", "w"],
    runs: [
      [{ w: 3, u: 2, flag: false, v: 2.5 }, "said:2.5"],
      [{ w: 3, u: 2, flag: true, v: "seed" }, "TSR058@7"],
    ],
  },
  {
    name: "a dict literal's fixed key",
    // V30 §13: a dict literal's fixed key selects the tested cell, so the copy's later store is checked
    source:
      'let a = w\nif a.p is string {\nlet b = dict{ keep: a, other: u }\nlet c = b["keep"].p\nc = v\nsay c\n}',
    globals: ["u", "v", "w"],
    runs: [
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          v: 7,
        },
        "TSR058@5",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          v: "fit",
        },
        "said:fit",
      ],
    ],
  },
  {
    name: "a held index set after the literal",
    // a held index selects the literal's cell where it is read (`k` is 0 there), whatever it held before
    source:
      "let a = w\nif a.p is string {\nlet b = [a, u]\nlet k = 0\nlet c = b[k].p\nc = v\nsay c\n}",
    globals: ["u", "v", "w"],
    runs: [
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          v: 7,
        },
        "TSR058@6",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          v: "fit",
        },
        "said:fit",
      ],
    ],
  },
  {
    name: "a held selector across both ways",
    // both ways store the tested `a` and `k` keeps its value, so `b[k]` keeps `a[k]`'s proof
    source:
      "let a = w\nlet k = 0\nif a[k] is string {\nlet b = a\nif flag { b = a } else { b = a }\nlet c = b[k]\nc = v\nsay c\n}",
    globals: ["flag", "v", "w"],
    runs: [
      [{ w: { kind: "list", items: ["seed", 3] }, flag: false, v: 7 }, "TSR058@7"],
      [{ w: { kind: "list", items: ["seed", 3] }, flag: true, v: 7 }, "TSR058@7"],
      [{ w: { kind: "list", items: ["seed", 3] }, flag: true, v: "fit" }, "said:fit"],
    ],
  },
  {
    name: "a null test on a carried optional",
    // r4-462: the read's own `!= null` removes the carried `null`; a `null` from outside still passes (V30 §12)
    source:
      "let a = w\nif a[0] is string? {\nlet b = a\nif b[0] != null {\nlet c = b[0]\nc = v\nsay c\n}\n}",
    globals: ["v", "w"],
    runs: [
      [{ w: { kind: "list", items: ["seed"] }, v: null }, "said:null"],
      [{ w: { kind: "list", items: ["seed"] }, v: "fit" }, "said:fit"],
      [{ w: { kind: "list", items: [null] }, v: 7 }, "said:"],
    ],
  },
  {
    name: "one held selector through eight wrappers",
    // one held selector repeated through eight wrappers is held once per point: it compiles and checks
    source:
      "let a = w\nlet k = 0\nif a[k][k][k][k] is string {\nlet b0 = a\nlet b1 = { box: b0 }\nlet b2 = { box: b1 }\nlet b3 = { box: b2 }\nlet b4 = { box: b3 }\nlet b5 = { box: b4 }\nlet b6 = { box: b5 }\nlet b7 = { box: b6 }\nlet b8 = { box: b7 }\nlet c = b8.box.box.box.box.box.box.box.box[k][k][k][k]\nc = v\nsay c\n}",
    globals: ["v", "w"],
    runs: [
      [
        {
          w: {
            kind: "list",
            items: [
              {
                kind: "list",
                items: [{ kind: "list", items: [{ kind: "list", items: ["seed"] }] }],
              },
            ],
          },
          v: 7,
        },
        "TSR058@14",
      ],
      [
        {
          w: {
            kind: "list",
            items: [
              {
                kind: "list",
                items: [{ kind: "list", items: [{ kind: "list", items: ["seed"] }] }],
              },
            ],
          },
          v: "fit",
        },
        "said:fit",
      ],
    ],
  },
  {
    name: "a store that replaces the path ends its null test",
    // V30 §§12, 13: `b = z` ends the null test, so `c` copies `z[0]`, text or `null` by its own test, and takes no number
    source:
      "let a = w\nlet z = x\nif a[0] is string? {\nif z[0] is string? {\nlet b = a\nif b[0] != null {\nb = z\nlet c = b[0]\nc = v\nsay c\n}\n}\n}",
    globals: ["v", "w", "x"],
    runs: [
      [
        { w: { kind: "list", items: ["seed"] }, x: { kind: "list", items: [null] }, v: null },
        "said:null",
      ],
      [
        { w: { kind: "list", items: ["seed"] }, x: { kind: "list", items: [null] }, v: "fit" },
        "said:fit",
      ],
      [
        { w: { kind: "list", items: ["seed"] }, x: { kind: "list", items: [null] }, v: 7 },
        "TSR058@9",
      ],
    ],
  },
  {
    name: "a held index moved across a copy",
    // report 53163 clause 1: `k` is read at the consumer, where it holds 0, so the copy's `d[0]` is `a`
    source:
      "let a = w\nif a.p is string {\nlet d = [a, u]\nlet k = 1\nlet e = d\nk = 0\nlet c = e[k].p\nc = v\nsay c\n}",
    globals: ["u", "v", "w"],
    runs: [
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          v: 7,
        },
        "TSR058@8",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          v: null,
        },
        "said:null",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          v: "fit",
        },
        "said:fit",
      ],
    ],
  },
  {
    name: "a held index moved after a prefix store",
    // clause 1: `k` holds 0 at the read, so `e.box[k]` is the stored `d`'s `a`, whatever `k` held at the store
    source:
      "let a = w\nif a.p is string {\nlet d = [a, u]\nlet k = 1\nlet e = { box: [u, u] }\ne.box = d\nk = 0\nlet c = e.box[k].p\nc = v\nsay c\n}",
    globals: ["u", "v", "w"],
    runs: [
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          v: 7,
        },
        "TSR058@9",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          v: null,
        },
        "said:null",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          v: "fit",
        },
        "said:fit",
      ],
    ],
  },
  {
    name: "a held index both ways of a join set",
    // clause 1: `k` holds 0 on every live way into the read, so the cell is `a`
    source:
      "let a = w\nif a.p is string {\nlet d = [a, u]\nlet k = 1\nif flag { k = 0 } else { k = 0 }\nlet c = d[k].p\nc = v\nsay c\n}",
    globals: ["flag", "u", "v", "w"],
    runs: [
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          flag: true,
          v: 7,
        },
        "TSR058@7",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          flag: true,
          v: null,
        },
        "said:null",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          flag: true,
          v: "fit",
        },
        "said:fit",
      ],
    ],
  },
  {
    name: "a second capture's index read at its own point",
    // clause 1: `o[k]` takes `k`'s 1 at the capture and `d[k]` its 0 at the read, so the cell is `a`
    source:
      "let a = w\nif a.p is string {\nlet o = [[u, u], [a, u]]\nlet k = 1\nlet d = o[k]\nk = 0\nlet c = d[k].p\nc = v\nsay c\n}",
    globals: ["u", "v", "w"],
    runs: [
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          v: 7,
        },
        "TSR058@8",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          v: null,
        },
        "said:null",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          v: "fit",
        },
        "said:fit",
      ],
    ],
  },
  {
    name: "a computed dict key before the exact entry",
    // V30's dictionaries: a later entry replaces an earlier one, so `keep` is `a` whatever `key` holds
    source:
      'let a = w\nif a.p is string {\nlet d = dict{ [key]: u, keep: a, other: u }\nlet c = d["keep"].p\nc = v\nsay c\n}',
    globals: ["key", "u", "v", "w"],
    runs: [
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          key: "spare",
          v: 7,
        },
        "TSR058@5",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          key: "spare",
          v: null,
        },
        "said:null",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          key: "spare",
          v: "fit",
        },
        "said:fit",
      ],
    ],
  },
  {
    name: "a computed dict key after the entry may replace it",
    // V30's dictionaries: `key` may be `keep`, then the cell is `u`'s number, so nothing is proved
    source:
      'let a = w\nif a.p is string {\nlet d = dict{ keep: a, [key]: u, other: u }\nlet c = d["keep"].p\nc = v\nsay c\n}',
    globals: ["key", "u", "v", "w"],
    runs: [
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          key: "spare",
          v: 7,
        },
        "said:7",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          key: "spare",
          v: null,
        },
        "said:null",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          key: "spare",
          v: "fit",
        },
        "said:fit",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          key: "keep",
          v: 7,
        },
        "said:7",
      ],
    ],
  },
  {
    name: "a live null test at a read before a copy",
    // r4-462: `d[0].p != null` still holds where the copy reads `d`, so it filters the `string?` it carries
    source:
      "let a = w\nif a.p is string? {\nlet d = [a, u]\nif d[0].p != null {\nlet e = d\nlet c = e[0].p\nc = v\nsay c\n}\n}",
    globals: ["u", "v", "w"],
    runs: [
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          v: 7,
        },
        "TSR058@7",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          v: null,
        },
        "said:null",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          v: "fit",
        },
        "said:fit",
      ],
    ],
  },
  {
    name: "a null test within a stretch of copies",
    // r4-462: the stretch stops at the tested `t`, whose test holds where `let e = t` reads it
    source:
      "let a = w\nif a.p is string? {\nlet d = [a, u]\nlet t = d\nif t[0].p != null {\nlet e = t\nlet c = e[0].p\nc = v\nsay c\n}\n}",
    globals: ["u", "v", "w"],
    runs: [
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          v: 7,
        },
        "TSR058@8",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          v: null,
        },
        "said:null",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          v: "fit",
        },
        "said:fit",
      ],
    ],
  },
  {
    name: "a negative test beneath the null test",
    // r4-462: both tests hold at the read, each filtering what the type test proved
    source:
      "let a = w\nif a.p is string? {\nlet d = [a, u]\nif d[0].p != null {\nif d[0].p is not integer {\nlet c = d[0].p\nc = v\nsay c\n}\n}\n}",
    globals: ["u", "v", "w"],
    runs: [
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          v: 7,
        },
        "TSR058@7",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          v: null,
        },
        "said:null",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          v: "fit",
        },
        "said:fit",
      ],
    ],
  },
  {
    name: "a record field's null test at a read before a copy",
    // r4-462: the field's proof, carried by the literal, is filtered by the test still holding at `d`
    source:
      "let a = w\nif a.p is string? {\nlet d = { box: a }\nif d.box.p != null {\nlet e = d\nlet c = e.box.p\nc = v\nsay c\n}\n}",
    globals: ["u", "v", "w"],
    runs: [
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          v: 7,
        },
        "TSR058@7",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          v: null,
        },
        "said:null",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          v: "fit",
        },
        "said:fit",
      ],
    ],
  },
  {
    name: "a held index's null test across a join's ways",
    // clause 1: each way reads `d[k]` with `k` unchanged since the test, so the test filters there
    source:
      "let a = w\nif a.p is string? {\nlet d = [a, u]\nlet k = 0\nif d[k].p != null {\nlet e = d\nif flag { e = d } else { e = d }\nlet c = e[k].p\nc = v\nsay c\n}\n}",
    globals: ["flag", "u", "v", "w"],
    runs: [
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          flag: true,
          v: 7,
        },
        "TSR058@9",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          flag: true,
          v: null,
        },
        "said:null",
      ],
      [
        {
          w: { kind: "object", properties: [{ name: "p", value: "seed" }] },
          u: { kind: "object", properties: [{ name: "p", value: 4 }] },
          flag: true,
          v: "fit",
        },
        "said:fit",
      ],
    ],
  },
  {
    name: "a null test on a projected copy's source",
    // r4-462: the stretch stops at `t`, whose test names the path `let e = t.box` reads there, so it filters
    source:
      "let a = w\nif a.p is string? {\nlet d = { box: a }\nlet t = d\nif t.box.p != null {\nlet e = t.box\nlet c = e.p\nc = v\nsay c\n}\n}",
    globals: ["v", "w"],
    runs: [
      [{ w: { kind: "object", properties: [{ name: "p", value: "seed" }] }, v: 7 }, "TSR058@8"],
      [{ w: { kind: "object", properties: [{ name: "p", value: "seed" }] }, v: null }, "said:null"],
      [{ w: { kind: "object", properties: [{ name: "p", value: "seed" }] }, v: "fit" }, "said:fit"],
    ],
  },
  {
    name: "a held index in the cell and in the tested path",
    // clause 1: `j` and `i` each hold 0 where `b[j][i]` reads them, so it is `a[i]`, which the test names as read
    source:
      "let a = w\nlet i = 0\nif a[i] is string {\nlet b = [a, u]\nlet j = 0\nlet c = b[j][i]\nc = v\nsay c\n}",
    globals: ["u", "v", "w"],
    runs: [
      [
        { w: { kind: "list", items: ["seed", 3] }, u: { kind: "list", items: [3, 3] }, v: 2 },
        "TSR058@7",
      ],
      [
        { w: { kind: "list", items: ["seed", 3] }, u: { kind: "list", items: [3, 3] }, v: "fit" },
        "said:fit",
      ],
    ],
  },
  {
    name: "a held index moved after a join beside one read as tested",
    // clause 1: `j` holds 0 where read, past the join; `i` is unchanged from the test, so each way's `d[0][i]` is `a[i]`
    source:
      "let a = w\nlet i = 0\nif a[i] is string {\nlet d = [a, u]\nlet j = 1\nlet e = d\nif flag { e = d } else { e = d }\nj = 0\nlet c = e[j][i]\nc = v\nsay c\n}",
    globals: ["flag", "u", "v", "w"],
    runs: [
      [
        {
          w: { kind: "list", items: ["seed", 3] },
          u: { kind: "list", items: [3, 3] },
          flag: true,
          v: 2,
        },
        "TSR058@10",
      ],
      [
        {
          w: { kind: "list", items: ["seed", 3] },
          u: { kind: "list", items: [3, 3] },
          flag: false,
          v: 2,
        },
        "TSR058@10",
      ],
      [
        {
          w: { kind: "list", items: ["seed", 3] },
          u: { kind: "list", items: [3, 3] },
          flag: true,
          v: "fit",
        },
        "said:fit",
      ],
    ],
  },
  {
    name: "a null test leaves a copy nothing to carry",
    // V30 §12: under `b[0] == null` the copy's cell holds only `null`, which settles no kind, so a number fits `c`
    source:
      "let a = w\nif a[0] is string? {\nlet b = a\nif b[0] == null {\nlet d = [b]\nlet c = d[0][0]\nc = v\nsay c\n}\n}",
    globals: ["v", "w"],
    runs: [
      [{ w: { kind: "list", items: [null] }, v: 7 }, "said:7"],
      [{ w: { kind: "list", items: [null] }, v: "fit" }, "said:fit"],
    ],
  },
  {
    name: "a join of two families carries nothing",
    // decision 54665: a proof of a text or a truth value is no one family, so the copy takes no kind and 7 fits
    source:
      "let a = w\nlet z = x\nif a[0] is string {\nif z[0] is boolean {\nlet d = [a]\nif f { d = [z] }\nlet c = d[0][0]\nc = v\nsay c\n}\n}",
    globals: ["f", "v", "w", "x"],
    runs: [
      [
        {
          w: { kind: "list", items: ["seed"] },
          x: { kind: "list", items: [true] },
          f: false,
          v: 7,
        },
        "said:7",
      ],
      [
        { w: { kind: "list", items: ["seed"] }, x: { kind: "list", items: [true] }, f: true, v: 7 },
        "said:7",
      ],
    ],
  },
  {
    name: "a join of integer and number decides number",
    // ADR 0021 rule 2.1: one family, so the copy is a number; a text is refused, a fraction fits
    source:
      "let a = w\nlet z = x\nif a[0] is integer {\nif z[0] is number {\nlet d = [a]\nif f { d = [z] }\nlet c = d[0][0]\nc = v\nsay c\n}\n}",
    globals: ["f", "v", "w", "x"],
    runs: [
      [
        { w: { kind: "list", items: [3] }, x: { kind: "list", items: [2.5] }, f: false, v: 2.5 },
        "said:2.5",
      ],
      [
        { w: { kind: "list", items: [3] }, x: { kind: "list", items: [2.5] }, f: true, v: "fit" },
        "TSR058@8",
      ],
    ],
  },
  {
    name: "a selection's optional proof decides no copy",
    // decision 54665: under `a == null` the copy starts as `null`, which settles no kind, so a text fits
    source:
      "let seed = w\nif seed[0] is number? {\nlet a = seed[0]\nif a == null {\nlet c = a\nc = v\nsay c\n}\n}",
    globals: ["v", "w"],
    runs: [[{ w: { kind: "list", items: [null] }, v: "fit" }, "said:fit"]],
  },
  {
    name: "a store on an arm that exits carries no proof past it",
    // (V30 §13: only `a` reaches the read, whose first element is text, so the copy holds text)
    source:
      "let a = w\nif a[0] is string {\nlet b = a\nif f {\nb = s\nexit\n}\nlet c = b[0]\nc = v\nsay c\n}",
    globals: ["f", "s", "v", "w"],
    runs: [
      [
        {
          w: { kind: "list", items: ["seed"] },
          s: { kind: "list", items: [null] },
          f: false,
          v: 7,
        },
        "TSR058@9",
      ],
      [
        {
          w: { kind: "list", items: ["seed"] },
          s: { kind: "list", items: [null] },
          f: false,
          v: "fit",
        },
        "said:fit",
      ],
    ],
  },
];

for (const row of CASES)
  test(`a tested value keeps its type along a selection, a cell or a copy: ${row.name} (#4006)`, () => {
    const files = [{ path: "main.tease", source: `${row.source}\nexit\n` }];
    const routes = HELD_MODES.map((mode) => mode.run(() => publishedRoute(files, row.globals)));
    for (const [index, mode] of HELD_MODES.entries())
      assert.equal(
        routes[index]!.text,
        routes[0]!.text,
        `${mode.name} differs from ${HELD_MODES[0]!.name}`,
      );
    const { plan, diagnostics } = routes[0]!;
    assert.ok(plan !== null && plan !== "outside", JSON.stringify(diagnostics));
    for (const [globals, end] of row.runs) {
      const ran = firstStop(plan, { globals });
      const failure = ran.events.find((event) => event.kind === "runtimeFailure");
      const said = ran.events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
      const actual =
        failure === undefined
          ? `said:${said.join(",")}`
          : `${failure.code}@${failure.span.start.line + 1}`;
      assert.equal(actual, end, JSON.stringify(globals));
    }
  });
