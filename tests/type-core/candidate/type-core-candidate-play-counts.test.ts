// #3742: a play's `repeat: <count> times` is a whole-number use (V30 §12) on the candidate route, judged by the rule a
// `repeat` count has. The members (`play-count-members.ts`) cross the count's forms with its static types, each with the
// answer V30 and ADR 0021 give; a member an issue holds is left out.

import assert from "node:assert/strict";
import test from "node:test";

import { compileSourceWithBackend } from "../../../src/compiler.js";
import { MEDIA_REPEAT_COUNT_RULE } from "../../../src/handle-rules.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { firstStop } from "../../helpers/type-core/emitted-build.js";
import { MODES, publicationHashes } from "../../helpers/type-core-oracles.js";
import { OPTIONS } from "../../helpers/type-core/type-core-candidate-setup.js";
import {
  LOOP,
  type Member,
  members,
  PLAYS,
  sourceOf,
} from "../../helpers/type-core/play-count-members.js";

/**
 * The route's answer: its refusal, or each diagnostic's severity, code and source text (a loop's TSV011 read as a play's
 * TSV036), with its errors' messages.
 */
function answer(
  source: string,
  loop = false,
): {
  readonly plan: InstructionPlan | null;
  readonly shown: string;
  readonly erred: readonly string[];
} {
  try {
    const result = compileSourceWithBackend(source, OPTIONS, CORE_BACKEND);
    const shown = result.diagnostics.map(
      (d) =>
        `${d.severity} ${loop && d.code === "TSV011" ? "TSV036" : d.code}@${source.slice(d.span.start.offset, d.span.end.offset)}`,
    );
    const errors = result.diagnostics.filter((d) => d.severity === "error");
    return {
      plan: errors.length > 0 ? null : result.plan,
      shown: shown.join("; "),
      erred: errors.map((d) => d.message),
    };
  } catch (error) {
    if (!(error instanceof CandidateOutsideSlice)) throw error;
    return { plan: null, shown: `refused: ${error.what}`, erred: [] };
  }
}

const unparenthesized = (text: string): string =>
  text.startsWith("(") && text.endsWith(")") ? unparenthesized(text.slice(1, -1).trim()) : text;

/** A run to its first wait: its status, messages, failure (code and site) and each play it requests, by its repeat. */
function ran(plan: InstructionPlan, hostValue: SerializableRuntimeValue) {
  const result = firstStop(plan, { globals: { hostValue } });
  const failure = result.events.find((event) => event.kind === "runtimeFailure");
  return {
    status: result.status,
    says: result.events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
    plays: result.events.flatMap((event) =>
      event.kind === "actionRequested" && event.action.kind === "media"
        ? [event.action.media.repeat]
        : [],
    ),
    failure:
      failure?.kind === "runtimeFailure"
        ? `${failure.code}@${failure.span.start.offset}:${failure.span.end.offset}`
        : null,
  };
}

const name = (form: string, type: string, member: Member): string =>
  `${form}, ${type}: ${member.count}${member.around === undefined ? "" : ` in ${member.around}`}`;

test("each count gets the answer V30 states, the same in every play and mode", () => {
  for (const { form, type, member } of members()) {
    if (member.held !== undefined) continue;
    const label = name(form, type, member);
    const source = sourceOf(member, PLAYS[0]);
    const first = answer(source);
    for (const play of PLAYS) {
      const files = [{ path: "main.tease", source: sourceOf(member, play) }];
      const published = MODES.map((mode) => publicationHashes(files, mode, OPTIONS.globals));
      for (const [index, hashes] of published.entries())
        assert.deepEqual(hashes, published[0], `${label}: ${play}, mode ${index}`);
      if (play !== PLAYS[0])
        assert.equal(answer(files[0]!.source).shown, first.shown, `${label}: ${play}`);
    }
    if (member.expect === "plan") {
      assert.ok(first.plan !== null, `${label}: ${first.shown}`);
      continue;
    }
    const errors = first.shown.split("; ").filter((shown) => shown.startsWith("error "));
    assert.deepEqual(
      errors.map((shown) => {
        const at = shown.indexOf("@");
        return `${shown.slice(0, at)}@${unparenthesized(shown.slice(at + 1))}`;
      }),
      [`error TSV036@${unparenthesized(member.count)}`],
      label,
    );
    const lead =
      member.mayBeNull === true
        ? `'${unparenthesized(member.count)}' must be checked for null`
        : `${MEDIA_REPEAT_COUNT_RULE}, but `;
    assert.ok(first.erred[0]!.startsWith(lead), `${label}: ${first.erred[0]}`);
    // (a play's count is at least 1, V30 §22: the fallback a null check names is 1)
    if (member.mayBeNull === true) assert.match(first.erred[0]!, /otherwise 1'\.$/u, label);
  }
});

test("a play's count answers as its `repeat` loop twin does (a known value below one aside)", () => {
  for (const { form, type, member } of members()) {
    // (a loop takes a count of 0, a play does not: V30 §22)
    if (type === "below one" || member.held !== undefined) continue;
    assert.equal(
      answer(sourceOf(member, PLAYS[0])).shown,
      answer(sourceOf(member, LOOP), true).shown,
      name(form, type, member),
    );
  }
});

test("each play a planned count requests counts a whole number of at least 1", () => {
  for (const { form, type, member } of members()) {
    if (member.held !== undefined || member.expect !== "plan") continue;
    for (const play of PLAYS) {
      const label = `${name(form, type, member)}: ${play}`;
      const source = sourceOf(member, play);
      const plan = answer(source).plan;
      assert.ok(plan !== null, label);
      // (outside data once per class of host value: whole, below one, fractional, text)
      for (const hostValue of source.includes("hostValue") ? [2, 0, 2.5, "x"] : [2]) {
        const route = ran(plan, hostValue);
        for (const repeat of route.plays)
          assert.ok(
            repeat.kind === "count" && Number.isInteger(repeat.passes) && repeat.passes >= 1,
            `${label}: ${JSON.stringify(repeat)}`,
          );
        if (hostValue === 2) assert.equal(route.plays.length, 1, label);
      }
    }
  }
});

test("a host count of 2 requests two passes, and one no play can count stops at the count before any play (TSR050)", () => {
  for (const play of PLAYS) {
    const source = `${play.replace("{}", "hostValue")}\nsay "done"\nexit\n`;
    const plan = answer(source).plan;
    assert.ok(plan !== null, play);
    const start = source.indexOf("hostValue");
    assert.deepEqual(ran(plan, 2).plays, [{ kind: "count", passes: 2 }], play);
    for (const hostValue of [0, -1, 2.5, "x", null, true]) {
      const stopped = ran(plan, hostValue);
      assert.deepEqual(
        [stopped.status, stopped.plays, stopped.failure],
        ["failed", [], `TSR050@${start}:${start + "hostValue".length}`],
        `${play}, hostValue ${JSON.stringify(hostValue)}`,
      );
    }
  }
});
