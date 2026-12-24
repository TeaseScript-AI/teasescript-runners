// The common harness of the candidate route's ask tests: an ask's answers, today's compiler and the route in each held
// mode, and the comparisons of the two.

import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";

import { compileProject, compileProjectWithBackend } from "../../../src/compiler.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import type { GeneratedSessionView } from "../../../src/runtime/chain/host-operations.js";
import {
  type GeneratedEvent,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { HELD_MODES } from "../type-core-held-host.js";
import { MODES, inMode, publishedRoute } from "../type-core-oracles.js";
import type { ImmediatePacingRuntimeOptions } from "../immediate-pacing-runtime.js";
import { emittedBuild, firstStop } from "./emitted-build.js";

export const OPTIONS = { globals: ["hostValue"] };
// (blank text too: every prefill takes it as none, V30 §20)
export const DOMAIN: readonly SerializableRuntimeValue[] = [2, "text", true, 2.5, null, "", "  "];

const TEMPORAL: Readonly<Record<string, string>> = {
  date: "2027-04-17",
  time: "14:30",
  datetime: "2027-04-17T18:00",
};
function answer(
  ui: { readonly kind: string; readonly temporalKind?: string; readonly cancel?: unknown },
  cancel: boolean,
) {
  switch (ui.kind) {
    case "text":
      return { kind: "submittedText", submittedText: "x" };
    case "number":
      return { kind: "submittedText", submittedText: "2" };
    case "temporal":
      return { kind: "submittedText", submittedText: TEMPORAL[ui.temporalKind!]! };
    case "password":
      return { kind: "submittedPassword", hash: "a".repeat(64) };
    case "choice":
      return { kind: "selectedOption", optionIndex: 0 };
    case "form":
      return cancel && ui.cancel !== null ? { kind: "cancel" } : { kind: "submit" };
    default:
      throw new Error(`no answer to a ${ui.kind}`);
  }
}

/** The text a form field typed in the composer is given before a submit, by its kind. */
const TYPED: Readonly<Record<string, string>> = {
  integer: "2",
  number: "4.5",
  text: "x",
  ...TEMPORAL,
};

/**
 * A run of `plan` with `hostValue`, its first four asks answered (`answer`; a form cancelled where `cancel` and it can
 * be, else its typed fields without a value, or with `edit` each typed field, given `TYPED`'s text): how it ends, what it
 * said, each ask's prefill or preselected button as it opened (a form's: each field's text and start, its cancel
 * button's text), and how many answers; with `restored`, saved and restored before each edit, answer and run after it.
 */
export function answered(
  plan: InstructionPlan,
  hostValue: SerializableRuntimeValue,
  cancel = false,
  options: {
    readonly restored?: boolean;
    readonly edit?: boolean;
    readonly scriptStorage?: FreshRuntimeOptions["scriptStorage"];
  } = {},
): string {
  const fresh = {
    globals: { hostValue },
    ...(options.scriptStorage === undefined ? {} : { scriptStorage: options.scriptStorage }),
  };
  const played = play(plan, fresh, options.restored === true);
  let answers = 0;
  const opened: string[] = [];
  for (
    let action = played.action();
    played.status() === "waiting" && action?.kind === "interaction" && answers < 4;
    action = played.action()
  ) {
    const { ui } = action;
    const prefill = "prefill" in ui ? ui.prefill : undefined;
    const preselected = "preselected" in ui ? ui.preselected : undefined;
    const form =
      ui.kind === "form"
        ? ` ${ui.fields.map((field, at) => `${field.text}=${JSON.stringify(action.form?.values[at])}`).join(",")} ${ui.cancel?.text ?? "-"}`
        : "";
    opened.push(`${prefill ?? "-"}/${preselected ?? "-"}${form}`);
    if (ui.kind === "form" && !(cancel && ui.cancel !== null))
      ui.fields.forEach((field, at) => {
        if (!Object.hasOwn(TYPED, field.kind)) return;
        if (options.edit !== true && action.form?.values[at] !== null) return;
        for (const update of [
          { kind: "edit", fieldId: field.id },
          { kind: "draft", fieldId: field.id, text: TYPED[field.kind] },
          { kind: "commit", fieldId: field.id },
        ]) {
          const outcome = played.update({
            actionId: action.actionId,
            actionKind: "interaction",
            interactionKind: "form",
            update,
          });
          assert.equal(outcome.kind, "updated", JSON.stringify(outcome));
        }
      });
    const outcome = played.complete({
      actionId: action.actionId,
      actionKind: "interaction",
      interactionKind: action.interactionKind,
      payload: answer(action.ui, cancel),
    });
    assert.equal(outcome.kind, "completed", JSON.stringify(outcome));
    answers += 1;
  }
  const { events } = played;
  const failure = events.find((event) => event.kind === "runtimeFailure");
  const said = events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
  const failed =
    failure?.kind === "runtimeFailure"
      ? `${failure.code}@${failure.span.start.offset}:${failure.span.end.offset}`
      : "-";
  const prefills = opened.length === 0 ? "" : ` {${opened.join(" ")}}`;
  return `${played.status()} ${failed} after ${answers} [${said.join(" | ")}]${prefills}`;
}

/**
 * A run as `answered` plays it: its events so far, where it stands, an edit of its form, and an answer, after which it
 * runs on to its next stop. Each operation gives its outcome.
 */
interface Played {
  readonly events: readonly GeneratedEvent[];
  status(): string;
  action(): GeneratedSessionView["foregroundAction"];
  update(request: unknown): { readonly kind: string };
  complete(request: unknown): { readonly kind: string };
}

/**
 * `plan` played on its generated code from `fresh`, to its first stop; with `restored`, its session saved and restored
 * (the save read back as written) before each step: an edit, an answer, the run after an answer.
 */
function play(
  plan: InstructionPlan,
  fresh: ImmediatePacingRuntimeOptions,
  restored: boolean,
): Played {
  const build = restored ? emittedBuild(plan) : null;
  const { events: first, session: started } = firstStop(plan, fresh);
  let session = started;
  const kept = (): void => {
    if (build === null) return;
    const save = session.exportSave();
    session = restoreGeneratedSession(build, save);
    assert.equal(session.exportSave(), save, "a save reads back as written");
  };
  const events = [...first];
  return {
    events,
    status: () => session.view().status,
    action: () => session.view().foregroundAction,
    update(request) {
      kept();
      return session.updateInteraction(request).outcome;
    },
    complete(request) {
      kept();
      const done = session.completeAction(request);
      if (done.outcome.kind !== "completed") return done.outcome;
      events.push(...done.events);
      kept();
      events.push(...session.run().events);
      return done.outcome;
    },
  };
}

/** Today's compile errors of a source, its diagnostics and its plan. */
export function today(source: string) {
  const compiled = compileProject([{ path: "main.tease", source }], OPTIONS);
  return {
    plan: compiled.plan,
    diagnostics: compiled.diagnostics,
    errors: compiled.diagnostics
      .filter((diagnostic) => diagnostic.severity === "error")
      .map((diagnostic) => diagnostic.code),
  };
}

/** The route's refusal of a source in a mode, `what: text`, or its plan. */
export function route(
  source: string,
  mode: (typeof HELD_MODES)[number],
): { readonly refused: string } | { readonly plan: InstructionPlan | null } {
  try {
    const { plan } = mode.run(() =>
      compileProjectWithBackend([{ path: "main.tease", source }], OPTIONS, CORE_BACKEND),
    );
    return { plan };
  } catch (error) {
    if (!(error instanceof CandidateOutsideSlice)) throw error;
    return { refused: `${error.what}: ${source.slice(error.site.start, error.site.end)}` };
  }
}

/** What a row states beside its plan; left out, it has no warning and each run ends halted. */
export interface Stated {
  /** Its warnings, each `CODE «text»`; `null` where the caller judges them. */
  readonly warns?: readonly string[] | null;
  /** How each run ends: `halted`, or the code it fails with. */
  readonly ends?: readonly string[];
  /** What each run says. */
  readonly says?: readonly string[];
}

/** A diagnostic as a row states it. */
const told = (source: string, { code, span }: ReturnType<typeof today>["diagnostics"][number]) =>
  `${code} «${source.slice(span.start.offset, span.end.offset)}»`;

/**
 * A source the route publishes alike in every mode, with the warnings and the ends of its answered runs over `domain`
 * that `stated` gives, its forms also cancelled where `cancel`.
 */
export function asToday(
  source: string,
  domain = DOMAIN,
  cancel = false,
  stated: Stated = {},
): {
  readonly current: InstructionPlan;
  readonly modes: readonly InstructionPlan[];
  readonly diagnostics: ReturnType<typeof today>["diagnostics"];
} {
  // (the compiler's own route is the first held mode)
  const current = today(source);
  assert.ok(current.plan !== null, `${source}: today ${current.errors.join(" ")}`);
  const modes: InstructionPlan[] = [current.plan];
  for (const mode of HELD_MODES.slice(1)) {
    const own = route(source, mode);
    const at = `${source} [${mode.name}]`;
    assert.ok("plan" in own && own.plan !== null, `${at}: ${JSON.stringify(own)}`);
    modes.push(own.plan);
    assert.ok(isDeepStrictEqual(own.plan, current.plan), `${at}: another plan`);
  }
  // (each run ends, its asks answered; one plan runs one way, so no mode plays it again)
  if (stated.warns !== null)
    assert.deepEqual(
      current.diagnostics.map((each) => told(source, each)),
      stated.warns ?? [],
      source,
    );
  const runs = (cancel ? [false, true] : [false]).flatMap((cancelled) =>
    domain.map((hostValue) => answered(current.plan!, hostValue, cancelled)),
  );
  assert.deepEqual(
    runs.map((run) => /^failed (\w+)|^\w+/u.exec(run)!).map((end) => end[1] ?? end[0]),
    stated.ends ?? runs.map(() => "halted"),
    source,
  );
  if (stated.says !== undefined)
    assert.deepEqual(
      runs.map((run) => /\[(.*)\]/u.exec(run)![1]),
      stated.says,
      source,
    );
  return { current: current.plan, modes, diagnostics: current.diagnostics };
}

/** A source today's checker refuses with `code` and the route refuses in every mode with `refused`. */
export function refusedAsToday(source: string, code: string, refused: string): void {
  const current = today(source);
  assert.equal(current.plan, null, source);
  assert.ok(current.errors.includes(code), `${source}: today ${current.errors.join(" ")}`);
  for (const mode of HELD_MODES)
    assert.deepEqual(route(source, mode), { refused }, `${source} [${mode.name}]`);
}

/**
 * A source today's checker rejects with errors that the route gives in every mode, each with today's code, site and
 * sentence, publishing nothing (#3971).
 */
export function errorsAsToday(
  source: string,
  stated?: readonly string[],
): ReturnType<typeof today>["diagnostics"] {
  const errors = (diagnostics: ReturnType<typeof publishedRoute>["diagnostics"]): string[] =>
    diagnostics
      .filter((diagnostic) => diagnostic.severity === "error")
      .map(
        ({ code, span, message }) =>
          `${code}@${span.start.offset}:${span.end.offset} «${source.slice(span.start.offset, span.end.offset)}» ${message}`,
      );
  const current = today(source);
  assert.ok(current.plan === null, source);
  if (stated !== undefined)
    assert.deepEqual(
      current.diagnostics.map((each) => `${each.severity} ${told(source, each)}`),
      stated,
      source,
    );
  for (const mode of MODES.slice(1)) {
    const own = inMode(mode, () =>
      publishedRoute([{ path: "main.tease", source }], OPTIONS.globals),
    );
    assert.ok(own.plan === null, `${source} ${JSON.stringify(mode)}: ${own.outside ?? ""}`);
    assert.deepEqual(errors(own.diagnostics), errors(current.diagnostics), source);
  }
  return current.diagnostics;
}

/** A source today's checker plans and the route refuses in every mode with `refused`: an under-offer. */
export function refusedWhereTodayPlans(source: string, refused: string): void {
  assert.ok(today(source).plan !== null, source);
  for (const mode of HELD_MODES)
    assert.deepEqual(route(source, mode), { refused }, `${source} [${mode.name}]`);
}

/** The ask a source's `let r = …` line holds, as the route names the site it refuses. */
export function askOf(source: string): string {
  const line = source.split("\n").find((text) => text.trimStart().startsWith("let r = "))!;
  return line.trimStart().slice("let r = ".length);
}

/** The refusal of a prefill the route does not take, at the prefill. */
export const NOT_TAKEN = "an operand its instruction does not take";

/** Each form's prepared shape in a plan, in the order of one walk of it. */
function formShapesOf(plan: InstructionPlan): string[] {
  const found: string[] = [];
  const pending: unknown[] = [plan];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (Array.isArray(next)) pending.push(...next);
    else if (next !== null && typeof next === "object") {
      if ("shape" in next && "requestTemporary" in next) found.push(JSON.stringify(next.shape));
      pending.push(...Object.values(next));
    }
  }
  return found;
}

/** A form source the route plans as today (`asToday`), with today's form shapes, one of them holding `shown`. */
export function formAsToday(
  source: string,
  domain: readonly SerializableRuntimeValue[] = [null],
  shown = '"object"',
  stated: Stated = {},
): void {
  const { current, modes } = asToday(source, domain, false, stated);
  const shapes = formShapesOf(current);
  assert.ok(
    shapes.some((shape) => shape.includes(shown)),
    `${source}: today's shapes ${shapes.join(" ")}`,
  );
  modes.forEach((plan, index) =>
    assert.deepEqual(formShapesOf(plan), shapes, `${source} [${HELD_MODES[index]!.name}]: shapes`),
  );
}
/**
 * A source today's checker refuses with `code` and the route answers with an error of `code` too, publishing nothing;
 * with `sameMessage`, the error's message is today's.
 */
export function erredAsToday(body: string, code: string, sameMessage = false): void {
  const source = `${body}\nexit\n`;
  const current = today(source);
  assert.ok(current.errors.includes(code), `${source}: today`);
  const message = current.diagnostics.find((found) => found.code === code)?.message;
  assert.equal(current.plan, null, source);
  for (const mode of HELD_MODES.slice(1)) {
    const files = [{ path: "main.tease", source }];
    const own = mode.run(() => compileProjectWithBackend(files, OPTIONS, CORE_BACKEND));
    assert.equal(own.plan, null, `${source} [${mode.name}]`);
    assert.ok(
      own.diagnostics.some(
        (diagnostic) => diagnostic.severity === "error" && diagnostic.code === code,
      ),
      `${source} [${mode.name}]: ${own.diagnostics.map((diagnostic) => diagnostic.code).join(" ")}`,
    );
    if (sameMessage)
      assert.equal(
        own.diagnostics.find((found) => found.code === code)?.message,
        message,
        `${source} [${mode.name}]: message`,
      );
  }
}
