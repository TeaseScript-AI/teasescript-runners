// One built tree's part of `base-head-play.mjs`, whose header is the contract: a case built with the tree's compiler
// and generator, and played as generated code plainly, restored at every stop and forked at every stop.
import { createHash } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { buildOf } from "./load-build.mjs";

/** The stops one play serves at most; past them it ends `stop limit`. */
const STOP_LIMIT = 200;
/** A session in one of these has not stopped at a wait, so no play restores or forks it there. */
const NOT_STOPPED = new Set(["ready", "running", "halted", "failed"]);
export const WAYS = ["plain", "restored", "forked"];

/** A tree whose `dist/` does not hold a module this tool loads. */
export class NotBuilt extends Error {}

/** The tree at `root` as `{ build, play }` over its `dist/src` modules. */
export async function treeAt(root) {
  const load = async (file) => {
    try {
      return await import(pathToFileURL(path.join(root, "dist/src", file)).href);
    } catch (error) {
      throw new NotBuilt(`${root}: cannot load dist/src/${file}: ${error.message}`);
    }
  };
  const { compileSource } = await load("compiler.js");
  const { generateJavaScript } = await load("compiler/javascript/generate.js");
  const { loadBuild } = await load("runtime/chain/build.js");
  const session = await load("runtime/chain/session.js");
  const { runtimeTimedWork } = await load("runtime/operations/timed-work.js");
  const api = { ...session, runtimeTimedWork };
  let counter = null;
  return {
    build: (c) => build({ compileSource, generateJavaScript, loadBuild, ...session }, c),
    async play(built, c, way) {
      try {
        if (!c.count) return play(api, built, c, way);
        counter ??= await memberIndexCounter(load);
        return counter(() => play(api, built, c, way));
      } catch (error) {
        return { threw: String(error?.stack ?? error).slice(0, 600) };
      }
    },
  };
}

/**
 * `{ diagnostics, built, refusal }`: each diagnostic as `{ severity, code, at, message }`, and the loaded build, or
 * `built: null` with `refusal` the error of the generator, the build load or a fresh session of the case's globals
 * where one refuses or throws.
 */
async function build(
  { compileSource, generateJavaScript, loadBuild, createFreshGeneratedSession },
  c,
) {
  const { plan, diagnostics } = compileSource(
    c.source,
    c.globals === undefined ? {} : { globals: Object.keys(c.globals) },
  );
  const listed = diagnostics.map(({ severity, code, span, message }) => ({
    severity,
    code,
    at: `${span.start.line + 1}:${span.start.column + 1}`,
    message,
  }));
  if (plan === null || diagnostics.some((d) => d.severity === "error"))
    return { diagnostics: listed, built: null, refusal: null };
  try {
    const program = generateJavaScript(
      plan,
      c.control === "pause-last" ? { form: "debug" } : undefined,
    );
    const code = await import(
      `data:text/javascript;charset=utf-8,${encodeURIComponent(program.module)}`
    );
    const built = buildOf(loadBuild, plan, program, code.default);
    createFreshGeneratedSession(built, freshOf(c));
    return { diagnostics: listed, built, refusal: null };
  } catch (error) {
    return { diagnostics: listed, built: null, refusal: `${error?.name}: ${error?.message}` };
  }
}

const candidates = ({ support }) => (support.kind === "candidates" ? support.candidates.length : 0);
const offer = ({ kind, natural, support }) => ({ kind, natural, support });
const plain = (value) => JSON.parse(JSON.stringify(value ?? null));

/** A case's fresh session options: seed 7, a reading time only where it asks for delays, and its globals. */
const freshOf = (c) => ({
  seed: 7,
  baseDelayMs: c.delays ? 1000 : 0,
  delayPerWordMs: 0,
  delayPerCharacterMs: 0,
  ...(c.globals === undefined ? {} : { globals: c.globals }),
});

/**
 * One play of `built`: each stop served (a due time observed, a draw's last candidate taken, a choice answered with
 * the case's next answer), and after each operation that leaves the session stopped, the session `way` gives there.
 */
function play(api, built, c, way) {
  const offered = [];
  const control =
    c.control === "last"
      ? {
          decide(draw) {
            offered.push(offer(draw));
            const n = candidates(draw);
            return n > 0
              ? { kind: "choose", outcome: { kind: "index", index: n - 1 } }
              : { kind: "natural" };
          },
        }
      : c.control === "pause-last"
        ? { mayPause: true }
        : undefined;
  const random = control === undefined ? undefined : { randomControl: control };
  const again = {
    plain: (s) => s,
    restored: (s) => api.restoreGeneratedSession(built, s.exportSave(), undefined, random),
    forked: (s) => s.fork(random),
  }[way];
  let session = api.createFreshGeneratedSession(built, freshOf(c), undefined, random);
  const events = [];
  const buttons = [];
  const answers = [...(c.answers ?? [])];
  let end = null;
  const step = (result) => {
    events.push(...result.events);
    if (!NOT_STOPPED.has(session.view().status)) session = again(session);
  };
  step(session.run());
  for (let stops = 0; ; stops += 1) {
    const view = session.view();
    const pending = view.randomDraw ?? null;
    if (view.status !== "waiting" && pending === null) break;
    if (stops === STOP_LIMIT) {
      end = "stop limit";
      break;
    }
    if (pending !== null) {
      offered.push(offer(pending));
      const n = candidates(pending);
      const outcome = n > 0 ? { kind: "index", index: n - 1 } : "natural";
      step(session.resumeRandomDraw({ drawId: pending.drawId, outcome }));
      step(session.run());
      continue;
    }
    const due = api
      .runtimeTimedWork(view)
      .flatMap((w) => (w.kind === "media" ? [] : [w.deadlineMs]));
    if (due.length > 0) {
      step(session.observeTime(Math.min(...due), []));
      step(session.run());
      continue;
    }
    const action = view.foregroundAction;
    if (
      action?.kind === "interaction" &&
      action.interactionKind === "choice" &&
      answers.length > 0
    ) {
      buttons.push(plain(action.ui));
      step(
        session.completeAction({
          actionId: action.actionId,
          actionKind: "interaction",
          interactionKind: "choice",
          payload: { kind: "selectedOption", optionIndex: answers.shift() },
        }),
      );
      step(session.run());
      continue;
    }
    const kind =
      action === null
        ? "no action"
        : [action.kind, action.interactionKind].filter(Boolean).join(" ");
    end = `unserved stop: ${kind}${action?.interactionKind === "choice" ? ", no answer left" : ""}`;
    break;
  }
  const view = session.view();
  return {
    said: events.filter((e) => e.kind === "say").map((e) => e.text),
    warnings: events.filter((e) => e.kind === "developerWarning").map((e) => e.code),
    status: view.status,
    failure:
      view.failure === null
        ? null
        : { code: view.failure.code, message: String(view.failure.message) },
    end,
    buttons,
    offered: plain(offered),
    save: session.exportSave(),
  };
}

/**
 * Runs a play with the tree's member-index finds and adds counted, each with its value's key (its length, digest and
 * start), and its `NativeSet.has` calls, and returns the play with `counts`. Patches the tree's own classes meanwhile.
 */
async function memberIndexCounter(load) {
  const { MemberIndex, valueKey } = await load("runtime/values/serializable-values.js");
  const { NativeSet } = await load("runtime/native/values/native-set.js");
  const { NativeObject, NativeDict } = await load("runtime/native/values/native-value.js");
  const { nativeValueKey } = await load("runtime/native/values/value-key.js");
  const native = (v) =>
    Array.isArray(v) ||
    v instanceof NativeSet ||
    v instanceof NativeObject ||
    v instanceof NativeDict;
  const keyOf = (v) => {
    const key =
      v === null || typeof v !== "object"
        ? `${typeof v} ${String(v)}`
        : native(v)
          ? nativeValueKey(v)
          : valueKey(v);
    const digest = createHash("sha256").update(key).digest("hex").slice(0, 16);
    return `${key.length}:${digest} ${key.slice(0, 40)}`;
  };
  return (fn) => {
    const { find, add } = MemberIndex.prototype;
    const { has } = NativeSet.prototype;
    const counts = { find: 0, add: 0, has: 0, keys: [] };
    MemberIndex.prototype.find = function (value) {
      counts.find += 1;
      counts.keys.push(`find ${keyOf(value)}`);
      return find.call(this, value);
    };
    MemberIndex.prototype.add = function (...args) {
      counts.add += 1;
      counts.keys.push(`add ${keyOf(args[0])}`);
      return add.apply(this, args);
    };
    NativeSet.prototype.has = function (value) {
      counts.has += 1;
      return has.call(this, value);
    };
    try {
      const played = fn();
      return { ...played, counts };
    } finally {
      MemberIndex.prototype.find = find;
      MemberIndex.prototype.add = add;
      NativeSet.prototype.has = has;
    }
  };
}
