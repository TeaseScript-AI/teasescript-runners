// One play of a generated build for `probe.mjs --play`: the session driven as a page drives it, answered from a case's
// answers (`play.mjs`' header), and what it did as lines.
import { createHash } from "node:crypto";
import { createContext, Script } from "node:vm";

import { endsForm, formWay, optionAt, takenHere } from "./play-way.mjs";
import { builtModule } from "./tree.mjs";

const maxSteps = 600;
const workLimitMs = 5_000;
const stepLimitMs = 4_000;
const mediaLengthMs = 10_000;
const mediaStepMs = 1_000;
const ASKING = new Set(["interaction", "capture", "lock", "fileStore"]);
// Any media reference or stored file an answer names counts as held.
const anyMedia = { capturedMedia: { holds: () => true } };
const limitScript = new Script("operate()");
const limitContext = createContext({ operate: null });

/** What a play takes of the built engine at `dist`. */
export async function engineOf(dist) {
  const { captureTemporalContext, DEFAULT_TEMPORAL_CONTEXT, runtimeTimedWork } = await builtModule(
    dist,
    "index.js",
  );
  const { createFreshGeneratedSession, restoreGeneratedSession } = await builtModule(
    dist,
    "runtime/chain/session.js",
  );
  const { routeComposerText } = await builtModule(dist, "interaction-completion.js");
  return {
    captureTemporalContext,
    DEFAULT_TEMPORAL_CONTEXT,
    runtimeTimedWork,
    createFreshGeneratedSession,
    restoreGeneratedSession,
    routeComposerText,
  };
}

/**
 * `(build, one, builtins, restores, later) => { lines, end, stored }` over the engine `own`: `restores()`, asked at each
 * wait, says whether the session is saved there and restored by `later`, an engine and its build, or left out by its
 * own; `{ limited }` beside the lines so far where the play is too much work.
 */
export function playerOf(own) {
  const { captureTemporalContext, DEFAULT_TEMPORAL_CONTEXT, createFreshGeneratedSession } = own;

  const freshFor = (one) => {
    const fresh = { baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 };
    if (one.clock) fresh.wallClockMs = Date.parse(one.clock);
    if (one.locale) fresh.temporalContext = captureTemporalContext(one.zone ?? "UTC", one.locale);
    else if (one.zone)
      fresh.temporalContext = {
        ...DEFAULT_TEMPORAL_CONTEXT,
        zone: captureTemporalContext(one.zone, "en").zone,
      };
    if (one.profile) fresh.playerProfile = one.profile;
    if (one.storage) fresh.scriptStorage = one.storage;
    if (one.globals) fresh.globals = one.globals;
    return fresh;
  };

  return function play(build, one, builtins, restores, later = { engine: own, build }) {
    let session = createFreshGeneratedSession(build, freshFor(one), builtins);
    let engine = own;
    const answers = [...(one.answers ?? [])];
    const lines = [];
    const take = ({ events }) =>
      lines.push(...events.map(describe).filter((line) => line !== null));
    let stage = JSON.stringify(session.stageProjection());
    // Until this script time the player does nothing (`waitMs`).
    let until = null;

    /** Moves the play one step on; its end where it has one. */
    const step = () => {
      take(limited(() => session.run()));
      let view = session.view();
      const shown = JSON.stringify(session.stageProjection());
      if (shown !== stage) lines.push(`stage: ${shown}`);
      stage = shown;
      if (view.status !== "waiting") return view.status;
      if (restores()) {
        try {
          session = later.engine.restoreGeneratedSession(
            later.build,
            session.exportSave(),
            builtins,
          );
          engine = later.engine;
          view = session.view();
        } catch (error) {
          if (error?.name !== "SaveNotAdmitted") throw error;
          const line = `not saved: ${error.message}`;
          if (!lines.includes(line)) lines.push(line);
        }
      }
      const playing = one.media
        ? session.mediaPlaybackProjection().filter(({ state }) => state === "running")
        : [];
      const unloaded = playing.find(({ loaded }) => !loaded);
      if (unloaded !== undefined) {
        const report = mediaReport(one.media, unloaded);
        const reported = session.reportMediaLoad(unloaded.mediaId, report);
        take(reported);
        const { kind } = reported.outcome;
        return kind === "accepted" ? undefined : `media load refused: ${kind}`;
      }
      if (until === null && typeof answers[0]?.waitMs === "number")
        until = view.currentSessionTimeMs + answers.shift().waitMs;
      const asks = ASKING.has(view.foregroundAction?.kind);
      if (until === null && answers[0]?.press !== undefined) {
        const pressed = press(answers[0].press, asks);
        if (pressed !== "later") return pressed;
      } else if (until === null && asks) return answerTo(view.foregroundAction);
      return passTime(view, playing);
    };

    const press = (text, asks) => {
      const button = session
        .permanentButtonProjection()
        .find((each) => each.text === text && !each.busy);
      if (button === undefined)
        return asks ? `press ${JSON.stringify(text)}: no such button shown` : "later";
      const pressed = session.pressPermanentButton(button.buttonId);
      take(pressed);
      const { kind } = pressed.outcome;
      // (work that is due runs first: the press is made again at the next wait)
      if (kind === "executionPending") return "later";
      if (kind !== "pressed") return `press ${JSON.stringify(text)} refused: ${kind}`;
      answers.shift();
      return undefined;
    };

    const answerTo = (action) => {
      if (answers.length === 0)
        return `waiting for the player (${action.interactionKind ?? action.kind}), no answer left`;
      const answer = answers.shift();
      const refusal = reply(session, action, answer, take, engine.routeComposerText);
      if (refusal !== null) lines.push(`answer ${JSON.stringify(answer)} refused: ${refusal}`);
      return undefined;
    };

    /** On to the next moment something is due, at most to `until`, and by a step of progress while media plays. */
    const passTime = (view, playing) => {
      const now = view.currentSessionTimeMs;
      let to = until ?? Infinity;
      for (const { deadlineMs } of engine.runtimeTimedWork(view))
        to = Math.min(to, Math.max(deadlineMs, now));
      if (playing.length > 0) to = Math.min(to, now + mediaStepMs);
      for (const { reportedProgressMs, terminalProgressMs } of playing) {
        const left = (terminalProgressMs ?? Infinity) - reportedProgressMs;
        if (left > 0) to = Math.min(to, now + left);
      }
      if (to === Infinity)
        return `waiting (${view.foregroundAction?.kind ?? "nothing"}), nothing due`;
      const progress = playing.map(
        ({ mediaId, segment, reportedProgressMs, terminalProgressMs }) => ({
          mediaId,
          segment,
          progressMs: Math.min(reportedProgressMs + to - now, terminalProgressMs ?? Infinity),
        }),
      );
      const observed = session.observeTime(to, progress);
      take(observed);
      if (observed.outcome.kind !== "observed") return `time refused: ${observed.outcome.kind}`;
      if (until !== null && to >= until) until = null;
      return undefined;
    };

    const began = process.cpuUsage().user;
    const worked = () => (process.cpuUsage().user - began) / 1000;
    let end;
    for (let steps = 0; end === undefined; steps += 1) {
      if (steps > maxSteps) end = `stopped by the player at ${maxSteps} steps`;
      else if (worked() > workLimitMs)
        return { lines, limited: `more than ${workLimitMs / 1000} s of work` };
      else
        try {
          end = step();
        } catch (error) {
          if (error?.code !== "ERR_SCRIPT_EXECUTION_TIMEOUT") throw error;
          // (the limit is of real time, so a full machine can reach it with little work done)
          const busy = worked() < stepLimitMs / 3;
          const why = busy
            ? "this machine was too busy to judge it: play it again"
            : `one step takes more than ${stepLimitMs / 1000} s`;
          return { lines, limited: why };
        }
    }
    if (answers.length > 0) end += `, ${answers.length} answers unused`;
    const time = session.view().currentSessionTimeMs;
    if (time > 0) end += ` at ${time} ms`;
    const storage = session.inspectState().state.scriptStorage;
    return { lines, end, stored: storage.length === 0 ? "" : JSON.stringify(storage) };
  };
}

/** The first line, counted from 1, at which the play `other` differs from `one`, past the lines for its end or what it
 * stored; null where the two are equal. */
export function partsAt(one, other) {
  const most = Math.max(one.lines.length, other.lines.length);
  for (let at = 0; at < most; at += 1) if (one.lines[at] !== other.lines[at]) return at + 1;
  return one.end === other.end && one.stored === other.stored ? null : most + 1;
}

function limited(operate) {
  limitContext.operate = operate;
  return limitScript.runInContext(limitContext, { timeout: stepLimitMs });
}

/** What the host reports for `item`: what `media` gives for its source, else that it loaded. */
function mediaReport(media, item) {
  const source = Object.keys(media).find((key) =>
    JSON.stringify(item).includes(JSON.stringify(key)),
  );
  const given = source === undefined ? undefined : media[source];
  if (given === "failed") return { kind: "failed" };
  return { kind: "loaded", durationMs: typeof given === "number" ? given : mediaLengthMs };
}

/** Gives the pending `action` the player's `answer`; null when taken, else why not. */
function reply(session, action, answer, take, routeComposerText) {
  const { ui } = action;
  const about = {
    actionId: action.actionId,
    actionKind: action.kind,
    ...(action.kind === "interaction" ? { interactionKind: action.interactionKind } : {}),
  };
  const complete = (payload) => {
    const done = session.completeAction({ ...about, payload }, anyMedia);
    take(done);
    const { kind, message } = done.outcome;
    if (kind === "completed") return null;
    if (kind === "invalidPayload" && ui?.kind === "form" && !endsForm(payload))
      return formWay(action, payload);
    const isNamed = kind === "invalidPayload" && ["choice", "image"].includes(ui?.kind);
    const taken = isNamed ? takenHere(action) : "";
    return `${kind} (${message ?? ""})${taken}`;
  };
  const update = (edit) => {
    const { kind, message } = session.updateInteraction({ ...about, update: edit }).outcome;
    return kind === "updated" || kind === "unchanged" ? null : `${kind} (${message ?? ""})`;
  };
  if (typeof answer !== "string") return complete(answer);
  if (ui?.kind === "import") return complete({ kind: "import", text: answer });
  if (ui?.kind === "popup" && answer === ui.buttonText) return complete({ kind: "activate" });
  const route = action.kind === "interaction" ? routeComposerText(action, answer) : null;
  switch (route?.kind) {
    case "complete":
      return complete(route.payload);
    case "password": {
      const hash = createHash("sha256").update(route.text).digest("hex");
      return complete({ kind: "submittedPassword", hash });
    }
    case "imageSkip":
      return complete({ kind: "skip" });
    case "formSubmit":
      return complete({ kind: "submit" });
    case "formCancel":
      return complete({ kind: "cancel" });
    case "formCommit": {
      const { fieldId } = action.form.editor;
      return (
        update({ kind: "draft", fieldId, text: route.text }) ?? update({ kind: "commit", fieldId })
      );
    }
    case "formStep":
      return update(stepOf(action, route.fieldId));
    case undefined:
      return `nothing here takes that text${takenHere(action)}`;
    default:
      return `give a raw payload for a ${route.kind}`;
  }
}

/** The edit a press on a form's field makes: a choice steps to its next option, another field opens. */
function stepOf(action, fieldId) {
  const field = action.ui.fields.find(({ id }) => id === fieldId);
  if (field.kind !== "boolean" && field.kind !== "cycle") return { kind: "edit", fieldId };
  const next = (optionAt(action, field) + 1) % (field.options?.length ?? 2);
  return { kind: "select", fieldId, optionIndex: next };
}

/** An event as a line; null for one that says nothing new. */
function describe(event) {
  switch (event.kind) {
    case "say": {
      const who = event.speaker ?? event.speakerSnapshot;
      const name = typeof who === "string" ? who : (who?.displayName ?? who?.name ?? who?.id);
      // (only the settings that are set, so that a new one nobody uses changes no line)
      const set = Object.entries(event.presentation ?? {}).filter(
        ([key, value]) => value !== null && !(key === "kind" && value === "bubble"),
      );
      const look = set.length === 0 ? "" : ` ${JSON.stringify(Object.fromEntries(set))}`;
      return `say${who == null ? "" : ` [${name ?? JSON.stringify(who)}]`}: ${event.text}${look}`;
    }
    case "messageUpdated":
      return `message updated: ${event.text}`;
    case "runtimeFailure":
      return `RUNTIME FAILURE ${event.code} at ${placeOf(event)}: ${event.message}`;
    case "developerWarning":
      return `runtime warning ${event.code} at ${placeOf(event)}: ${event.message}`;
    case "actionRequested": {
      const { action } = event;
      const told =
        action.ui ??
        without(action, ["kind", "interactionKind", "ui", "actionId", "createdAtMs", "span"]);
      return `requested ${action.interactionKind ?? action.kind}: ${JSON.stringify(told)}`;
    }
    case "playerTranscript":
      return `player: ${event.text}`;
    case "actionCompleted": {
      const { settlementKind, interactionKind, actionKind, outcome } = event.settlement;
      if (settlementKind === "completed") return null;
      return `settled ${interactionKind ?? actionKind}: ${outcome ?? settlementKind}`;
    }
    case "exit":
      return "exit";
    default:
      return `${event.kind} ${JSON.stringify(without(event, ["kind", "span", "sequence"]))}`;
  }
}

function without(object, keys) {
  return Object.fromEntries(Object.entries(object).filter(([key]) => !keys.includes(key)));
}

function placeOf({ span, path }) {
  if (!span) return "?";
  const file = path && path !== "main.tease" ? `${path}:` : "";
  return `${file}${span.start.line + 1}:${span.start.column + 1}`;
}
