import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { ProjectImageFile } from "../../../src/image-catalog.js";
import { createFreshGeneratedSession } from "../../../src/runtime/chain/session.js";
import type { TagQueryConstant } from "../../../src/runtime/entries/stage-images.js";
import { RuntimeFault } from "../../../src/runtime/errors.js";
import { toCanonical } from "../../../src/runtime/native/values/codec.js";
import { startValueMessage } from "../../../src/start-value-rules.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { directState } from "../../helpers/expected-play/direct-state.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The Stage image entries and tag queries called directly on a session of generated code's own state: the forms its
// generated code cannot reach yet (photos, which only a capture adds; a pick among scripts, which only `goto tagged`
// makes) and a draw inside a start value. What the interpreter gave on an equal state is stated as literals, recorded
// once from it (#1695): the found list, the picked photo and script, and the generator after the pick.

const images: readonly ProjectImageFile[] = [
  { path: "images/bedroom.jpg", keywords: ["bedroom"] },
  { path: "images/hall.jpg", keywords: ["hall"] },
];

/** The generator's state after today's pick, from the seed 7: one draw. */
const ONE_DRAW = { algorithm: "xorshift32-v1", state: 1_892_583 };

const query = (
  catalog: TagQueryConstant["catalog"],
  select: TagQueryConstant["select"],
  steps: TagQueryConstant["steps"],
  operands: readonly number[] = [],
): TagQueryConstant => ({ catalog, from: null, select, steps, operands });

test("a photo taken with tags follows the plan's images in a list and is drawn as today's pick draws it", async () => {
  const plan = compileValidPlan(
    [
      'let photo = takePhoto(tags: ["bedroom", "punishment: 3"])',
      'let found = findImages(where: "bedroom")',
      'showImage tagged "punishment" > 2',
      "exit",
    ].join("\n"),
    { images },
  );
  // The photo, taken by the session of the compiler's output, its capture answered as the host answers it.
  const generated = generateJavaScript(plan);
  const session = createFreshGeneratedSession(await loadPlay(plan, generated), { seed: 7 });
  session.run();
  const asked = session.view().foregroundAction;
  assert.ok(asked?.kind === "capture");
  const reference = "captured-media:photo:1";
  session.completeAction(
    {
      actionId: asked.actionId,
      actionKind: "capture",
      payload: { kind: "captured", media: { kind: "image", reference } },
    },
    { capturedMedia: { holds: (held: string) => held === reference } },
  );
  const { rt, state } = directState(plan, {
    built: generated.table,
    adopt: session.inspectState(),
  });

  const found = rt.tagQuery(query("images", "list", [{ kind: "tag", name: "bedroom" }]), 0, []);
  assert.deepEqual(toCanonical(found), { kind: "list", items: ["images/bedroom.jpg", reference] });
  const picked = rt.tagQuery(
    query("images", "random", [{ kind: "tagCompare", name: "punishment", operator: ">" }], [0]),
    0,
    [2],
  );
  assert.equal(picked, reference);
  assert.deepEqual(state.snapshot.rng, ONE_DRAW);
});

test("a pick among the scripts draws the file today's `goto tagged` goes to", () => {
  const room = (path: string, punishment: number) => ({
    path,
    source: `---\ntags: punishment: ${punishment}\n---\nsay "${path}", instant\nexit`,
  });
  const result = compileProject([
    { path: "main.tease", source: 'goto tagged "punishment" > 1' },
    room("rooms/soft.tease", 1),
    room("rooms/strict.tease", 4),
    room("rooms/public.tease", 5),
  ]);
  const plan = result.plan!;
  const { rt, state } = directState(plan);
  const picked = rt.tagQuery(
    query("scripts", "random", [{ kind: "tagCompare", name: "punishment", operator: ">" }], [0]),
    0,
    [1],
  );
  // Today's `goto tagged` went to `rooms/public.tease`, which says its path.
  assert.deepEqual(toCanonical(picked), { kind: "script", path: "rooms/public.tease" });
  assert.deepEqual(state.snapshot.rng, ONE_DRAW);
});

test("a pick inside a start value fails as today's draw there fails, drawing nothing", () => {
  const plan = compileValidPlan("exit", { images });
  const { rt, state } = directState(plan);
  const owner = { kind: "global", name: "first" } as const;
  state.startValue = owner;
  const rng = { ...state.snapshot.rng };
  assert.throws(
    () => rt.tagQuery(query("images", "random", []), 0, []),
    (error: unknown) =>
      error instanceof RuntimeFault &&
      error.code === "TSR067" &&
      error.message === startValueMessage(owner, { kind: "call" }) &&
      error.place === 0,
  );
  assert.deepEqual(state.snapshot.rng, rng);
});
