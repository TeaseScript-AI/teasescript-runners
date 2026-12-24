import assert from "node:assert/strict";
import baseTest from "node:test";
import { FRAME_LOCALS, NATIVE_BINDINGS } from "../../src/compiler/javascript/expressions.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../src/plan/model.js";
import { planNames } from "../../src/plan/names.js";
import { regionSlots } from "../../src/plan/slot-order.js";
import { loadPlay, type PlayStep, playTrace } from "../helpers/expected-play/trace.js";
import { checkNamesAgainstPlan } from "../helpers/plan-names-check.js";
import { moduleBindings } from "./bindings.js";
import { compiled } from "./literals.js";
import {
  closing,
  Compared,
  type Expected,
  says,
  stack,
  type Stores,
  waited,
  wrongLines,
} from "./played.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A region's frame slots from `FRAME_LOCALS` on are elements of the array `f`, at their own `regionSlots` index: a
// region of many slots gives what V30 gives it, played on generated code, and its function's native frame stays
// bounded. Sibling loops and blocks make such regions from source.

function plan(source: string): InstructionPlan {
  const result = compiled(source);
  assert.ok(result !== null, source.slice(-200));
  sourceOf.set(result, source);
  return result;
}

function slotsOf(compiledPlan: InstructionPlan): ReturnType<typeof regionSlots> {
  return regionSlots(compiledPlan, planNames(compiledPlan), { kind: "root", file: 0 });
}

/** The module's statements, trimmed. */
function lines(compiledPlan: InstructionPlan): string[] {
  return generateJavaScript(compiledPlan)
    .module.split("\n")
    .map((line) => line.trim());
}

/** `compiledPlan`'s names against the plan, and its play of `operations` against `lines` and `stores`, as `what`. */
async function plays(
  compiledPlan: InstructionPlan,
  what: string,
  lines: readonly Expected[],
  stores: Stores = {},
  operations: readonly PlayStep[] = [{ kind: "run" }],
): Promise<void> {
  assert.deepEqual(checkNamesAgainstPlan(compiledPlan), [], what);
  const trace = playTrace({
    build: await loadPlay(compiledPlan, generateJavaScript(compiledPlan)),
    fresh: { seed: 7 },
    operations,
  });
  const source = sourceOf.get(compiledPlan)!;
  assert.equal(wrongLines(trace, { "main.tease": source }, lines, stores), null, what);
}

/** Each plan's source, as `plan` compiled it. */
const sourceOf = new WeakMap<InstructionPlan, string>();

/** `count` empty `repeat`s, one slot each, so the next slot's index is `count`. */
const repeats = (count: number): string => "repeat 0 {\n}\n".repeat(count);

test("a slot below FRAME_LOCALS is a native local and one at or above it is f at its own index", async () => {
  const declaration = `let [${Array.from({ length: FRAME_LOCALS }, (_, at) => `r${at}`).join(", ")}] = f;`;
  // A `for` whose variable and source are the last two native slots, and whose position is the first of `f`: a loop's
  // variables come before its state in `regionSlots`.
  const looping = plan(`${repeats(FRAME_LOCALS - 2)}for x in [1, 2] {\n  say x, instant\n}\nexit`);
  const loopSlots = slotsOf(looping);
  assert.deepEqual(
    [
      loopSlots.findIndex((slot) => slot.kind === "variable" && slot.variable.name === "x"),
      loopSlots.findIndex((slot) => slot.kind === "loop" && slot.part === "source"),
      loopSlots.findIndex((slot) => slot.kind === "loop" && slot.part === "position"),
    ],
    [FRAME_LOCALS - 2, FRAME_LOCALS - 1, FRAME_LOCALS],
  );
  const source = `r${FRAME_LOCALS - 1}`;
  const position = `f[${FRAME_LOCALS}]`;
  const loop = lines(looping);
  assert.ok(loop.includes(declaration));
  assert.ok(loop.some((line) => line.startsWith(`${source} = rt.forSource(`)));
  assert.ok(loop.includes(`${position} = 0;`));
  assert.ok(
    loop.includes(
      `r${FRAME_LOCALS - 2} = ${source}.items === null ? ${source}.start + ${position} : ${source}.items[${position} - ${source}.base];`,
    ),
  );
  assert.ok(loop.includes(`${position} += 1;`));
  await plays(looping, "a for at the bound", [...says("1", "2"), closing()]);

  // A block's locals in the last native slot and the first two of `f`, each read by the next.
  const block = plan(
    `${repeats(FRAME_LOCALS - 1)}if true {\n  let a = 1\n  let b = a + 1\n  let c = b + 1\n  say [a, b, c], instant\n}\nexit`,
  );
  assert.deepEqual(
    ["a", "b", "c"].map((name) =>
      slotsOf(block).findIndex((slot) => slot.kind === "variable" && slot.variable.name === name),
    ),
    [FRAME_LOCALS - 1, FRAME_LOCALS, FRAME_LOCALS + 1],
  );
  const stored = lines(block);
  assert.ok(stored.includes(declaration));
  assert.ok(stored.includes(`r${FRAME_LOCALS - 1} = 1;`));
  for (const at of [FRAME_LOCALS, FRAME_LOCALS + 1])
    assert.ok(stored.some((line) => line.startsWith(`f[${at}] = `)));
  await plays(block, "a block's locals at the bound", [...says("[1, 2, 3]"), closing()]);
});

test("sibling loops, blocks and switches past FRAME_LOCALS slots give what V30 gives them", async () => {
  // Each source's last unit reads what it keeps, so a slot of `f` is written and read in a run; each says what its
  // last unit gives (V30 §23, §12, §32).
  const sources: Readonly<Record<string, readonly [body: string, says: readonly string[]]>> = {
    repeat: [`${"repeat 1 {\n}\n".repeat(1100)}repeat 2 {\n  say "r", instant\n}\n`, ["r", "r"]],
    for: [
      `${"for item in [1] {\n}\n".repeat(400)}for item in [1, 2] {\n  say item, instant\n}\n`,
      ["1", "2"],
    ],
    "for k, v": [
      `${"for k, v in dict{ a: 1 } {\n}\n".repeat(300)}for k, v in dict{ a: 1, b: 2 } {\n  say k, instant\n  say v, instant\n}\n`,
      ["a", "1", "b", "2"],
    ],
    "block let": [
      `${"if true {\n  let v = 1\n}\n".repeat(1100)}if true {\n  let v = 1\n  v += 1\n  say v, instant\n}\n`,
      ["2"],
    ],
    // Each switch's subject is a temporary of its own slot.
    "switch subject": [
      `let n = 1\n${"switch n {\n  case 1 {\n  }\n}\n".repeat(1100)}switch n {\n  case 1 {\n    say "one", instant\n  }\n}\n`,
      ["one"],
    ],
  };
  const compared = new Compared(Object.entries(sources).map(([name, row]) => [row, name] as const));
  for (const [name, row] of Object.entries(sources)) {
    const [body, said] = row;
    const compiledPlan = plan(`${body}exit`);
    assert.ok(slotsOf(compiledPlan).length > FRAME_LOCALS + 50, name);
    assert.ok(
      lines(compiledPlan).some((line) => line.includes(`f[${FRAME_LOCALS}]`)),
      name,
    );
    await plays(compiledPlan, name, [...says(...said), closing()]);
    compared.add(row);
  }
  assert.equal(compared.wrong(), null);
});

test("no function of a wide program of any admitted form declares more native bindings than NATIVE_BINDINGS", async () => {
  // Each unit needs expression slots or frame slots, or both; so many of them would overflow the bound if either
  // grew with the plan. Each program then says what each unit says, its top-level `x` still 1: a condition's and a
  // say's are `c` and `2`, a kept join's `1` (V30 §5: its left side read before the say); a timer of 0 s continues at
  // once, with no action event (V30 §27, `docs/runtime/INTERACTIONS.md`).
  const WIDTH = NATIVE_BINDINGS + 105;
  const units: Readonly<Record<string, readonly [unit: string, says?: string]>> = {
    "switch subject": ["switch x {\n  case 1 {\n  }\n}\n"],
    "top-level store": ["x = x + x - x\n"],
    "block let": ["if true {\n  let v = x + x\n}\n"],
    "local store": ["if true {\n  let v = 1\n  v = v + x\n}\n"],
    condition: ['if x + x > 0 {\n  say "c", instant\n}\n', "c"],
    "while condition": ["while x + x < 0 {\n}\n"],
    "repeat header": ["repeat x - x {\n}\n"],
    "for header": ["for item in [x, x + x] {\n}\n"],
    "pair for header": ["for k, v in dict{ a: x + x } {\n}\n"],
    say: ["say x + x, instant\n", "2"],
    // A display and a label checked.
    timer: ['timer(duration: 0 s, display: "hidden", label: "L")\n'],
    // A join's current value kept across a change before it.
    "kept join": [
      'if true {\n  let v = [1]\n  v += [(say "${v.removeFirst()}", instant).text.length]\n}\n',
      "1",
    ],
  };
  const compared = new Compared(Object.entries(units).map(([name, row]) => [row, name] as const));
  for (const [name, row] of Object.entries(units)) {
    const [unit, said] = row;
    const compiledPlan = plan(`let x = 1\n${unit.repeat(WIDTH)}exit`);
    const bindings = moduleBindings(generateJavaScript(compiledPlan).module);
    assert.ok(bindings.slots > 0, name);
    assert.deepEqual(bindings.nested, [], name);
    assert.ok(bindings.most <= NATIVE_BINDINGS, `${name}: ${bindings.most}`);
    const lines = said === undefined ? [] : says(...Array.from({ length: WIDTH }, () => said));
    await plays(compiledPlan, name, [...lines, closing()], { variables: { x: 1 } });
    compared.add(row);
  }
  assert.equal(compared.wrong(), null);
  // Saturate both slot caps in one dispatched region.
  const sum = `${"(-1) + (".repeat(74)}1${")".repeat(74)}`;
  const dispatched = plan(
    `let x = 1\n${"repeat 0 {\n}\n".repeat(WIDTH)}let y = ${sum}\nif x > 0 {\n  wait 1 s\n}\nexit`,
  );
  assert.equal(moduleBindings(generateJavaScript(dispatched).module).most, NATIVE_BINDINGS);
  // `y` is 74 times -1 and 1 (V30 §4); the wait resumes in the saturated region.
  await plays(
    dispatched,
    "the dispatched region",
    [...waited(1000), closing()],
    { variables: { x: 1, y: -73 } },
    [{ kind: "run" }, { kind: "observeTime", nowMs: 1000, reports: [] }, { kind: "run" }],
  );
  // And in a timer's block, which reads a record it shares with its creator as `fr.captures[0]`, no binding of its own.
  const blockSource = [
    "function f {",
    "  let s = 1",
    "  timer async 1 ms {",
    `    let x = s\n${"    repeat 0 {\n    }\n".repeat(FRAME_LOCALS + 1)}    let y = ${sum}`,
    "    if x > 0 {\n      wait 1 s\n    }",
    "    s += y",
    "  }",
    "  wait 2 s",
    "}",
    "f()",
    "exit",
  ].join("\n");
  const block = plan(blockSource);
  assert.equal(moduleBindings(generateJavaScript(block).module).most, NATIVE_BINDINGS);
  // The timer falls due at 1 ms and its block waits a second while `f`'s 2 s wait stands still: nothing is due at 2000,
  // and the wait ends at 3000, moved by the second the block ran (V30 §27; a timer's display is `visible`).
  // RECORDED: the block's frame's position, the block itself as the runtime gives it, since neither V30 nor
  // `docs/DEBUGGER.md` settles whether it is the block or the position it interrupted (#3897).
  const expiry = blockSource.slice(
    blockSource.indexOf("{", blockSource.indexOf("timer async")),
    blockSource.indexOf("s += y\n  }") + "s += y\n  }".length,
  );
  // The block's frame is named as the plan names the timer's block.
  const expiryName = block.functions.find((each) => each.handler === "timer")!.name;
  const both = stack(["f", "f()"], [expiryName, expiry, "timer"]);
  await plays(
    block,
    "a timer's block",
    [
      'request timer timer(roundDurationMs=1 display="visible")',
      waited(2000)[0],
      stack(["f", "f()"]),
      "observe 1",
      "completed timer finished",
      waited(1001)[0],
      both,
      // `f`'s wait stands still from the block's start at 1 until it returns (V30 §27).
      'suspended delay deadlineMs=2000 display="hidden" at 1',
      ...waited(1001).slice(1),
      stack(["f", "f()"]),
      "resumed",
      // Nothing at 2000: the wait was moved to 3000.
      "observe 2000",
      ...waited(3000).slice(1),
      closing(),
      "stack",
    ],
    {},
    [
      { kind: "run" },
      ...[1, 1001, 2000, 3000].flatMap((nowMs): PlayStep[] => [
        { kind: "observeTime", nowMs, reports: [] },
        { kind: "run" },
      ]),
    ],
  );
});
