import assert from "node:assert/strict";
import test from "node:test";

import { compileSourceWithBackend } from "../../../src/compiler.js";
import {
  createSerializableList as list,
  createSerializableObject as object,
} from "../../../src/runtime/values/serializable-values.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { planCheckList } from "../../helpers/plan-checks.js";
import { runGlobals } from "../../helpers/type-core-route.js";

/*
 * How deep a store's check goes (#7071; V30 §12: a place of known type checks the value it takes): no deeper than the
 * literal the store writes has parts, and whole wherever the check reads more than that literal.
 */

const planned = (source: string) => {
  const { plan, diagnostics } = compileSourceWithBackend(
    source,
    { globals: ["hostValue", "hostOther"] },
    CORE_BACKEND,
  );
  assert.ok(plan !== null, `${source}${diagnostics.map(({ message }) => message).join("\n")}`);
  return plan;
};

test("values that name each other play with a saved number in them, whatever literal each link starts as", () => {
  for (const [link, stores] of [
    ["north: null", "hall.north = kitchen\nkitchen.north = hall"],
    ["exits: []", "hall.exits = [kitchen]\nkitchen.exits = [hall]"],
    ["exits: dict{}", 'hall.exits["door"] = kitchen\nkitchen.exits["door"] = hall'],
  ] as const) {
    const room = `{visits: load("n", default: 1), ${link}}`;
    const source = `let hall = ${room}\nlet kitchen = ${room}\n${stores}\nsay "\${hall.visits}", instant\nexit\n`;
    const run = runGlobals(planned(source), {}, [{ key: "n", value: 4 }]);
    assert.deepEqual([run.failure, run.said.map(({ text }) => text)], [null, ["4"]], link);
  }
});

const START = "{score: 1, friend: {score: 2}}";
const NEW = "{score: hostValue, friend: null}";
const SHORT = "{score: integer, friend: null|{}}";
const WHOLE = "{score: integer, friend: null|{score: integer}}";

test("a store's check ends where its literal has no part, and is whole where it reads more than the literal", () => {
  // (each source's checks, all of them: a value in the literal has no second check of its own, whose message would not
  // name the variable)
  const rows: readonly (readonly [string, readonly string[]])[] = [
    [`let me = ${START}\nme = ${NEW}`, [SHORT]],
    [`let game = {me: ${START}}\ngame.me = ${NEW}`, [SHORT]],
    [`let d = dict{"a": ${START}}\nd = dict{"a": ${NEW}}`, [`dict<${SHORT}>`]],
    [`let xs = []\nxs.add(${NEW})\nxs.add({score: 1, friend: {score: 2}})`, [SHORT]],
    // (a contract cut for one literal, a level down too, cannot serve a whole value)
    [
      `let game = {me: ${START}}\ngame = {me: ${NEW}}\ngame = hostOther`,
      [`{me: ${SHORT}}`, `{me: ${WHOLE}}`],
    ],
    // (nor a literal with its parts in other places)
    [
      "let x = {at: {a: {n: 1}, b: {n: 1}}}\nx = {at: {a: null, b: {n: hostValue}}}\nx = {at: {a: {n: hostValue}, b: null}}",
      ["{at: {a: null|{}, b: null|{n: integer}}}", "{at: {a: null|{n: integer}, b: null|{}}}"],
    ],
    // (another value beside the literal, or beside its `null`)
    [`let xs = [${START}]\nxs = [${NEW}, hostOther]`, [`list<${WHOLE}>`]],
    [`let d = dict{"a": ${START}}\nd = dict{"a": ${NEW}, "b": hostOther}`, [`dict<${WHOLE}>`]],
    [`let xs = [${START}]\nxs = [${NEW}, {score: 1, friend: hostOther}]`, [`list<${WHOLE}>`]],
    // (a `+=` checks the joined list, not the literal added)
    [
      `function grow { xs += [] }\nlet xs = hostValue\ngrow()\nxs = [{score: 1, friend: null}]\nxs[0].friend = {score: 2}`,
      [`list<${WHOLE}>`, `list<${WHOLE}>`],
    ],
  ];
  for (const [lines, types] of rows)
    assert.deepEqual(
      planCheckList(planned(`${lines}\nexit\n`)).map(({ field, type }) => `${field} ${type}`),
      types.map((type) => `typeCheck ${type}`),
      lines,
    );
});

test("an outside value stops at each store it does not fit, below a literal's null too", () => {
  const me = (score: SerializableRuntimeValue): SerializableRuntimeValue =>
    object([
      { name: "score", value: 1 },
      { name: "friend", value: object([{ name: "score", value: score }]) },
    ]);
  const source = `let me = ${START}\nme = ${NEW}\nme = hostOther\nsay "stored", instant\nexit\n`;
  const plan = planned(source);
  const stored = (hostValue: SerializableRuntimeValue, hostOther: SerializableRuntimeValue) => {
    const { failure, said } = runGlobals(plan, { hostValue, hostOther });
    return failure === null ? said.map(({ text }) => text) : failure.split(":")[0];
  };
  assert.deepEqual(stored(5, me(3)), ["stored"]);
  assert.equal(stored("text", me(3)), `TSR058@${source.indexOf(NEW)}`);
  assert.equal(stored(5, me("text")), `TSR058@${source.indexOf("hostOther")}`);
  assert.equal(stored(5, list([])), `TSR058@${source.indexOf("hostOther")}`);
});

test("a value in a copied bare list stops where it does not fit, after a store whose literal had no part there", () => {
  // (`day` from outside: without it the clearing store has no check to share)
  const row = (items: string) => `{day: hostOther, items: ${items}, sale: null}`;
  const cleared = row("[{maker: null}]");
  const filled = row("hostValue");
  // (the store with an outside value took the check made for the clearing one, which the function above asks first)
  for (const [above, start, whole] of [
    ["", "null", true],
    ["let unrelated = 1\n", "null", true],
    ["", "{age: 3}", true],
    ["", "null", false],
  ] as const) {
    const store = (value: string) => (whole ? `shops = [${value}]` : `shops[0] = ${value}`);
    const source = `${above}function clear {\n  ${store(cleared)}\n}
let start: list = [{maker: ${start}}]
let shops = [{day: 1, items: start, sale: null}]
clear()
${store(filled)}
say "stored", instant
shops = [{day: 3, items: [{maker: {age: 3}}], sale: {percent: 10}}]
exit
`;
    const plan = planned(source);
    const stored = (age: SerializableRuntimeValue) => {
      const maker = object([{ name: "age", value: age }]);
      const hostValue = list([object([{ name: "maker", value: maker }])]);
      const { failure, said } = runGlobals(plan, { hostValue, hostOther: 2 });
      return failure === null ? said.map(({ text }) => text) : failure.split(":")[0];
    };
    assert.deepEqual(stored(30), ["stored"], source);
    assert.equal(stored("old"), `TSR058@${source.indexOf(whole ? `[${filled}` : filled)}`, source);
  }
});
