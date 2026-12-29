import assert from "node:assert/strict";

import type { RuntimeForegroundActionSnapshot } from "../../../src/runtime/actions/model.js";
import type { GeneratedBuild } from "../../../src/runtime/chain/build.js";
import { createFreshGeneratedSession } from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import { PlayHost } from "../../helpers/generated-play/fixtures.js";
import { fieldOf } from "../../helpers/expected-play/expected-play.js";
import {
  admitted,
  type OperationTrace,
  type PlayOperation,
} from "../../helpers/expected-play/trace.js";

// The plays of the `file-*` and `lock-*` fixtures whose host answers each file conversion or lock as the test says:
// a driver for `play` (its `more`), and the saves a session of generated code writes at the stops of the same play.

/** The kinds a host answers with a payload of its choosing. */
type AnsweredKind = "fileStore" | "lock";

/** The host's answer to an action of `Kind`, by its index among the answers given. */
export type Answers<Kind extends AnsweredKind> = (
  action: Extract<RuntimeForegroundActionSnapshot, { readonly kind: Kind }>,
  index: number,
  host: PlayHost,
) => Readonly<Record<string, unknown>>;

/**
 * The driver that plays a session on after its first run as a host does: a run after each other operation; at a run's
 * stop, a delay observed at its deadline or an action of `kind` answered by `answers` (with one `PlayHost` for the
 * play), any other stop an error; `null` once the session ended. Each operation is made once per place in the play and
 * given again when asked again, so the play's replays meet the same answers.
 */
export function answering<Kind extends AnsweredKind>(
  kind: Kind,
  answers: Answers<Kind>,
): (before: readonly OperationTrace[]) => PlayOperation | null {
  const host = new PlayHost();
  const made = new Map<number, PlayOperation | null>();
  return (before) => {
    const known = made.get(before.length);
    if (known !== undefined) return known;
    const last = before.at(-1);
    assert.ok(last !== undefined, "the driver comes after the play's first run");
    const status = fieldOf(last.state, "status");
    let next: PlayOperation | null = null;
    if (last.operation.kind !== "run") next = { kind: "run" };
    else if (status === "waiting") {
      const action = fieldOf(last.state, "foregroundAction");
      if (fieldOf(action, "kind") === "delay") {
        const deadline = fieldOf(action, "deadlineMs");
        assert.ok(typeof deadline === "number");
        next = { kind: "observeTime", nowMs: deadline, reports: [] };
      } else {
        assert.equal(fieldOf(action, "kind"), kind, "the play waits on an action its host answers");
        const index = before.filter(({ operation }) => operation.kind === "completeAction").length;
        const projected: unknown = action;
        // EVIDENCE: invariant: a projected foreground action of `kind` is the session's, in today's snapshot shape.
        const waiting = projected as Extract<
          RuntimeForegroundActionSnapshot,
          { readonly kind: Kind }
        >;
        next = {
          kind: "completeAction",
          request: {
            actionId: fieldOf(action, "actionId"),
            actionKind: kind,
            payload: answers(waiting, index, host),
          },
        };
      }
    }
    made.set(before.length, next);
    return next;
  };
}

/**
 * The save a session of `build` writes after each of `operations`, a play's resolved operations, applied as the play
 * applied them.
 */
export function savesOf(
  build: GeneratedBuild<GeneratedLibrary>,
  fresh: FreshRuntimeOptions,
  operations: readonly PlayOperation[],
): string[] {
  const session = createFreshGeneratedSession(build, fresh);
  const host = new PlayHost();
  const saves: string[] = [];
  for (const operation of operations) {
    if (operation.kind === "run") session.run();
    else if (operation.kind === "observeTime")
      session.observeTime(operation.nowMs, operation.reports);
    else if (operation.kind === "completeAction")
      session.completeAction(operation.request, admitted(operation.admission, host));
    else assert.fail(`no ${operation.kind} in an answered play`);
    saves.push(session.exportSave());
  }
  return saves;
}
