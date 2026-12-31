import type {
  RuntimeDebugContext,
  RuntimeDebugRecord,
  RuntimeDebugTraceStatus,
  RuntimeSessionCall,
  RuntimeSessionScopePreview,
  RuntimeSessionVariablePreview,
  RuntimeSessionVariablePreviews,
} from "../../src/index.js";
import { RUNTIME_DEBUG_TRACE_LIMITS } from "../../src/runtime/debug/debug-trace-limits.js";
import { instructionSourcePath, type InstructionPlan } from "../../src/plan/model.js";
import { quotedText } from "../../src/runtime/values/value-text.js";

/*
 * Playroom Debug's Variables view (DEBUGGER.md "Playroom Debug"): live variables grouped by where they live, and the trace's
 * records as rows of a derivation tree. Everything here is derived on demand from the session and its value trace
 * (`docs/runtime/DEBUGGING.md#debug-trace`); nothing is stored or recomputed from source.
 */

/** One live variable with its value now and the trace record of its current version, if any. */
export interface PlayerDebugVariable {
  readonly name: string;
  /** The scope ID the trace keys it by, or `"global"`. */
  readonly scope: number | "global";
  readonly value: string;
  readonly truncated: boolean;
  /** The trace record of the current version, or `null` when the trace has none. */
  readonly record: number | null;
}

/** What the Variables view lists: a session's variables and, to group them by call, its active calls. */
export interface PlayerDebugVariableSource {
  readonly variables: RuntimeSessionVariablePreviews;
  readonly calls: readonly RuntimeSessionCall[];
}

/** Variables that live together: the globals, a file's top level, a function or block call, or kept for blocks. */
export interface PlayerDebugVariableGroup {
  readonly key: string;
  readonly label: string;
  readonly variables: readonly PlayerDebugVariable[];
}

/**
 * Each kind of group key and the identity its number names, which a restored runner numbers anew: a scope's, a call's,
 * or none, the key being its kind alone. Debug's replay maps each numbered kind by its identity (`replay-frames.ts`).
 */
export const GROUP_KEY_KINDS = {
  globals: null,
  root: "scope",
  kept: "scope",
  call: "call",
} as const satisfies Readonly<Record<string, "scope" | "call" | null>>;

/** A group key of a kind in `GROUP_KEY_KINDS`: the kind with its identity's number, or the kind alone. */
type GroupKey = {
  readonly [Kind in keyof typeof GROUP_KEY_KINDS]: (typeof GROUP_KEY_KINDS)[Kind] extends null
    ? Kind
    : `${Kind}:${number}`;
}[keyof typeof GROUP_KEY_KINDS];

/**
 * The session's live variables by group: globals first, then each file activation and each function or block call in
 * stack order, then variables kept only because a block shares them. `filter` keeps names that contain it, ignoring case.
 */
export function playerDebugVariables(
  plan: InstructionPlan,
  snapshot: PlayerDebugVariableSource,
  trace: RuntimeDebugContext | null,
  filter = "",
): readonly PlayerDebugVariableGroup[] {
  const wanted = filter.trim().toLowerCase();
  const messages = liveMessagesById(snapshot.variables);
  const groups = new Map<string, { label: string; variables: PlayerDebugVariable[] }>();
  const add = (
    key: GroupKey,
    label: string,
    scope: number | "global",
    variable: RuntimeSessionVariablePreview,
  ) => {
    const name = variable.name;
    if (wanted !== "" && !name.toLowerCase().includes(wanted)) return;
    let group = groups.get(key);
    if (group === undefined) {
      group = { label, variables: [] };
      groups.set(key, group);
    }
    const preview = livePreview(messages, variable);
    group.variables.push(
      Object.freeze({
        name,
        scope,
        value: preview.text,
        truncated: preview.truncated,
        record: trace?.variableRecord(scope, name) ?? null,
      }),
    );
  };
  for (const variable of snapshot.variables.globals) add("globals", "Globals", "global", variable);

  const filePath = (file: number) => plan.files[file]?.path ?? "?";
  const calls = snapshot.calls;
  let root: RuntimeSessionScopePreview | null = null;
  for (let index = 0, call = -1; index < snapshot.variables.frames.length; index += 1) {
    const frame = snapshot.variables.frames[index]!;
    while (call + 1 < calls.length && calls[call + 1]!.scopeBaseDepth <= index) call += 1;
    if (frame.file !== null) root = frame;
    const owner = call < 0 ? null : calls[call]!;
    let key: GroupKey;
    let label: string;
    if (owner?.kind === "function") {
      const definition = plan.functions[owner.functionId - 1];
      const where =
        definition === undefined
          ? ""
          : ` in ${instructionSourcePath(plan, definition.entryInstruction)}`;
      key = `call:${owner.id}`;
      label =
        definition?.handler === "timer"
          ? `Timer block${where}`
          : definition?.handler === "media"
            ? `Media cue block${where}`
            : definition?.handler === "button"
              ? `Button block${where}`
              : `${owner.functionName}()${where}`;
    } else {
      key = `root:${root?.id ?? frame.id}`;
      label = root === null || root.file === null ? "Top level" : filePath(root.file);
    }
    for (const variable of frame.variables) add(key, label, frame.id, variable);
  }
  for (const frame of snapshot.variables.retainedScopes) {
    const label =
      frame.file === null
        ? "Kept for timer, media, and button blocks"
        : `${filePath(frame.file)} (left, kept for blocks)`;
    // A left file's activation keeps the key it had as the root: its page count follows it.
    const key: GroupKey = frame.file === null ? `kept:${frame.id}` : `root:${frame.id}`;
    for (const variable of frame.variables) add(key, label, frame.id, variable);
  }
  return Object.freeze(
    [...groups].map(([key, group]) =>
      Object.freeze({ key, label: group.label, variables: Object.freeze(group.variables) }),
    ),
  );
}

/**
 * A value as the trace previews it; a message handle also shows the text its message has now, or, once `remove()`
 * took the message out of the conversation, that it was removed with the text it had.
 */
function livePreview(
  messages: LiveMessages,
  variable: RuntimeSessionVariablePreview,
): { readonly text: string; readonly truncated: boolean } {
  const preview = { text: variable.preview, truncated: variable.truncated };
  const messageId = variable.messageId;
  if (messageId === null) return preview;
  const message = messages.get(messageId);
  if (message === undefined) return preview;
  const text = message.sourceText;
  const limit = RUNTIME_DEBUG_TRACE_LIMITS.maxPreviewCharacters;
  return {
    text: `<message ${messageId}${message.removed === true ? " removed" : ""} ${quotedText(text.slice(0, limit))}>`,
    truncated: text.length > limit,
  };
}

export type PlayerDebugTraceRow =
  | {
      readonly kind: "record";
      readonly key: string;
      readonly depth: number;
      readonly id: number;
      readonly text: PlayerDebugRecordText;
      /** Whether the record has causes to show, and whether they are shown. */
      readonly expandable: boolean;
      readonly expanded: boolean;
    }
  | { readonly kind: "expired"; readonly key: string; readonly depth: number; readonly id: number }
  /** A record already shown above in the same tree; `target` is the key of its row. */
  | {
      readonly kind: "reference";
      readonly key: string;
      readonly depth: number;
      readonly id: number;
      readonly target: string;
      readonly text: PlayerDebugRecordText;
    }
  /** Causes the trace counted but did not keep. */
  | {
      readonly kind: "omitted";
      readonly key: string;
      readonly depth: number;
      readonly count: number;
    }
  /** Further causes of row `parent` beyond the pages shown. */
  | {
      readonly kind: "more";
      readonly key: string;
      readonly depth: number;
      readonly parent: string;
      readonly remaining: number;
    };

/** Records that can pass a value on unchanged. */
const CARRIERS: ReadonlySet<RuntimeDebugRecord["kind"]> = new Set([
  "declaration",
  "assignment",
  "argument",
  "parameter",
  "return",
  "temporary",
]);

/** Children shown per page under one row. */
export const PLAYER_DEBUG_TRACE_PAGE = 20;

/** The key of a live variable's origin tree in Debug's Variables view. */
export const debugVariableTree = (variable: Pick<PlayerDebugVariable, "scope" | "name">) =>
  `variable:${variable.scope}:${variable.name}`;

export interface PlayerDebugTraceView {
  /**
   * Whether a row is expanded: the player's choice, else the default for its depth and kind. `carried` is whether the
   * record only passes on the value of the row above: a variable, argument, parameter, or return value with the same
   * value, such as the parameter and the argument that brought a message into a function.
   */
  readonly expanded: (
    key: string,
    record: RuntimeDebugRecord,
    depth: number,
    carried: boolean,
  ) => boolean;
  /** How many pages of a row's causes are shown; one by default. */
  readonly pages: (key: string) => number;
}

/**
 * The visible rows of the trees under `roots`, depth first, built iteratively. Only expanded rows contribute children;
 * a record that appears again in the same tree is a reference to its first row, not a second copy of its causes.
 */
export function playerDebugTraceRows(
  trace: RuntimeDebugContext,
  roots: readonly number[],
  view: PlayerDebugTraceView,
  live: PlayerDebugLiveValue | null = null,
): readonly PlayerDebugTraceRow[] {
  const rows: PlayerDebugTraceRow[] = [];
  const shown = new Map<number, string>();
  // Records to visit, and summary rows already made, popped in order.
  const pending: (
    | { id: number; key: string; depth: number; shownAs?: string | null; carried?: boolean }
    | PlayerDebugTraceRow
  )[] = [];
  for (let index = roots.length - 1; index >= 0; index -= 1)
    pending.push({ id: roots[index]!, key: `${roots[index]}`, depth: 0 });
  while (pending.length > 0) {
    const next = pending.pop()!;
    if ("kind" in next) {
      rows.push(next);
      continue;
    }
    const { id, key, depth, shownAs = null, carried = false } = next;
    const record = trace.record(id);
    if (record === null) {
      rows.push({ kind: "expired", key, depth, id });
      continue;
    }
    const text = playerDebugRecordText(trace, record, live, shownAs);
    const first = shown.get(id);
    if (first !== undefined) {
      rows.push({ kind: "reference", key, depth, id, target: first, text });
      continue;
    }
    shown.set(id, key);
    // Data causes first, then the branch decision the record happened under.
    const causes =
      record.control === null ? record.dependencies : [...record.dependencies, record.control];
    const expandable = causes.length > 0 || record.omittedDependencies > 0;
    const expanded = expandable && view.expanded(key, record, depth, carried);
    rows.push({ kind: "record", key, depth, id, text, expandable, expanded });
    if (!expanded) continue;
    const limit = PLAYER_DEBUG_TRACE_PAGE * Math.max(1, view.pages(key));
    const visible = causes.slice(0, limit);
    // Pushed in reverse, so that they pop in order: the causes, then what is not shown.
    if (record.omittedDependencies > 0 && visible.length === causes.length)
      pending.push({
        kind: "omitted",
        key: `${key}#omitted`,
        depth: depth + 1,
        count: record.omittedDependencies,
      });
    if (visible.length < causes.length)
      pending.push({
        kind: "more",
        key: `${key}#more`,
        depth: depth + 1,
        parent: key,
        remaining: causes.length - visible.length,
      });
    for (let index = visible.length - 1; index >= 0; index -= 1) {
      const cause = visible[index]!.id;
      // A placeholder that shows one value adds no explanation of its own: the value takes its place.
      const placeholder = trace.record(cause);
      const single =
        placeholder?.kind === "interpolation" &&
        placeholder.dependencies.length === 1 &&
        placeholder.omittedDependencies === 0
          ? placeholder.dependencies[0]!.id
          : null;
      pending.push(
        single === null
          ? {
              id: cause,
              key: `${key}/${cause}`,
              depth: depth + 1,
              carried:
                placeholder !== null &&
                CARRIERS.has(placeholder.kind) &&
                placeholder.preview === record.preview,
            }
          : { id: single, key: `${key}/${cause}`, depth: depth + 1, shownAs: placeholder!.preview },
      );
    }
  }
  return Object.freeze(rows);
}

/** The value a live variable has now, for comparison with an earlier recorded version. */
export type PlayerDebugLiveValue = (scope: number | "global", name: string) => string | null;

/**
 * The live value of a variable in `snapshot`, previewed as the trace previews it, a message handle with its message's
 * text now; `null` once it no longer exists.
 */
export function playerDebugLiveValue(
  snapshot: RuntimeSessionVariablePreviews,
): PlayerDebugLiveValue {
  const messages = liveMessagesById(snapshot);
  return (scope, name) => {
    const variables =
      scope === "global"
        ? snapshot.globals
        : (
            snapshot.frames.find((frame) => frame.id === scope) ??
            snapshot.retainedScopes.find((frame) => frame.id === scope)
          )?.variables;
    const variable = variables?.find((candidate) => candidate.name === name);
    return variable === undefined ? null : livePreview(messages, variable).text;
  };
}

/** A snapshot's live messages by ID, the first of each, so that each handle's lookup is one step. */
type LiveMessages = ReadonlyMap<number, RuntimeSessionVariablePreviews["liveMessages"][number]>;

function liveMessagesById(
  snapshot: Pick<RuntimeSessionVariablePreviews, "liveMessages">,
): LiveMessages {
  const messages = new Map<number, RuntimeSessionVariablePreviews["liveMessages"][number]>();
  for (const message of snapshot.liveMessages)
    if (!messages.has(message.messageId)) messages.set(message.messageId, message);
  return messages;
}

export interface PlayerDebugRecordText {
  /** What happened: `let spanks`, `randomInteger(10..=30)`, `answer`, … */
  readonly title: string;
  /** The value then, in code-like notation, or `null`. */
  readonly value: string | null;
  readonly truncated: boolean;
  /** A further fact, such as the draw number or why an origin is unknown, or `null`. */
  readonly note: string | null;
  /** `path:line` of the statement, or `null`. */
  readonly location: string | null;
  /** For an earlier version of a variable that has changed since, its value now; otherwise `null`. */
  readonly now: string | null;
  /** An unknown origin, shown as an honest leaf. */
  readonly unknown: boolean;
  /** The text a message showed for this value, when it differs from the value's own notation; otherwise `null`. */
  readonly shownAs: string | null;
}

const RANDOM_TITLES = {
  random: () => "random()",
  chance: () => "chance()",
  randomInteger: (range: string) => `randomInteger(${range})`,
  collectionRandom: (_range: string, choices: string) => `random pick of ${choices}`,
  randomWeighted: (_range: string, choices: string) => `weighted pick of ${choices}`,
  randomNormal: () => "randomNormal()",
  randomBeta: () => "randomBeta()",
  randomPert: () => "randomPert()",
  interpolation: (_range: string, choices: string) => `random pick of ${choices} for \${...}`,
  shuffle: (_range: string, choices: string) => `shuffle of ${choices}`,
  tagQuery: (_range: string, choices: string) => `tagged pick of ${choices}`,
  glob: (_range: string, choices: string) => `file pick of ${choices}`,
  timerRepeat: (range: string) => `repeat round from ${range} s`,
  duration: (range: string) => `random duration from ${range}`,
} as const;

const UNKNOWN_NOTES = {
  external: "Not recorded: supplied by the host",
  beforeDebug: "Not recorded before Debug",
  restored: "Restored value: earlier history unavailable",
  unavailable: "Before tracing or no longer retained",
} as const;

function playerDebugRecordText(
  trace: RuntimeDebugContext,
  record: RuntimeDebugRecord,
  live: PlayerDebugLiveValue | null = null,
  shownAs: string | null = null,
): PlayerDebugRecordText {
  const target = record.target ?? "value";
  const detail = record.detail;
  let title: string;
  let note: string | null = null;
  switch (record.kind) {
    case "output":
      title = "Message";
      break;
    case "interpolation":
      title = "Shown as";
      break;
    case "declaration":
      title = record.variable?.scope === "global" ? `global ${target}` : `let ${target}`;
      break;
    case "assignment":
      title = `${target} =`;
      break;
    case "mutation":
      // The one change that is a message's output: its `remove()`, with the text the message had (#836).
      title = detail?.kind === "output" ? "Removed message" : `${target} changed`;
      break;
    case "argument":
    case "parameter":
    case "return": {
      const call = detail?.kind === "call" ? detail : null;
      const name = call === null ? "function" : `${call.functionName}()`;
      title =
        record.kind === "argument"
          ? `argument ${target} of ${name}`
          : record.kind === "parameter"
            ? `parameter ${target} of ${name}`
            : `return from ${name}`;
      if (call?.defaulted) note = "Default value";
      break;
    }
    case "loopSource":
      title = `for ${target} in`;
      break;
    case "loopValue":
      title = `${target} (this round)`;
      break;
    case "temporary":
      title = "Intermediate value";
      break;
    case "input":
      title = detail?.kind === "input" && detail.actionKind === "capture" ? "Photo" : "Answer";
      if (detail?.kind === "input" && detail.outcome === "timedOut") note = "Timed out";
      break;
    case "load":
      title = `load ${JSON.stringify(detail?.kind === "load" ? detail.key : target)}`;
      if (detail?.kind === "load" && !detail.found)
        note = detail.defaultEvaluated ? "Not saved: default value" : "Not saved";
      else if (record.dependencies.length === 0) note = "Saved before this session";
      break;
    case "storage": {
      const key = JSON.stringify(detail?.kind === "storage" ? detail.key : target);
      title =
        detail?.kind === "storage" && detail.edited
          ? `Storage edit of ${key}`
          : detail?.kind === "storage" && detail.deleted
            ? `delete ${key}`
            : `save ${key}`;
      break;
    }
    case "random": {
      if (detail?.kind !== "random") {
        title = "random draw";
        break;
      }
      const range =
        detail.range === null
          ? ""
          : `${detail.range.start}${detail.range.inclusive ? "..=" : ".."}${detail.range.end}`;
      title = RANDOM_TITLES[detail.operation](range, String(detail.choices ?? ""));
      note =
        detail.draws === 1
          ? `draw #${detail.firstDraw}`
          : `draws #${detail.firstDraw}–#${detail.firstDraw + detail.draws - 1}`;
      if (detail.stateBefore === null) note += " · host random source";
      break;
    }
    case "image":
      title = record.preview === "null" ? "hideImage" : "showImage";
      break;
    case "decision":
      title = "Branch condition";
      break;
    case "unrecorded":
      title = target;
      note = detail?.kind === "unrecorded" ? UNKNOWN_NOTES[detail.reason] : null;
      break;
  }
  const variable = record.variable;
  const current = variable === null || live === null ? null : live(variable.scope, variable.name);
  // The current version of a variable shows its value now only where that reads differently, as a message handle
  // whose message has new text.
  const now =
    variable === null ||
    (trace.variableRecord(variable.scope, variable.name) === record.id &&
      current === record.preview)
      ? null
      : current;
  return Object.freeze({
    title,
    value: record.preview,
    truncated: record.previewTruncated,
    note,
    location: record.location === null ? null : `${record.location.path}:${record.location.line}`,
    now,
    unknown: record.kind === "unrecorded",
    // A number 15 shown as the text "15" is the same thing; a list shown as one of its elements is not.
    shownAs:
      shownAs === null || shownAs === record.preview || shownAs === JSON.stringify(record.preview)
        ? null
        : shownAs,
  });
}

/** The record that explains a chat message or the Stage image, or why the trace has none. */
export type PlayerDebugOrigin =
  | { readonly kind: "record"; readonly id: number }
  | { readonly kind: "unavailable"; readonly reason: string };

const BEFORE_EPOCH = {
  start: "before recording began",
  restore: "before Continue: a saved point keeps no history",
  attach: "before Debug was turned on",
} as const;

/**
 * Why the trace has no record of what a chat message `Shown` or the Stage image `Set`: it came before the current
 * recording began, its record was dropped, or recording stopped.
 */
function unavailable(
  status: RuntimeDebugTraceStatus,
  verb: "Shown" | "Set",
  beforeEpoch: boolean,
): PlayerDebugOrigin {
  const reason = !status.recording
    ? "Recording stopped"
    : beforeEpoch
      ? `${verb} ${BEFORE_EPOCH[status.origin]}`
      : status.truncated
        ? "Expired: older history was dropped"
        : "Not recorded";
  return Object.freeze({ kind: "unavailable", reason });
}

/**
 * The output record of the `say` event with this sequence, found by the event's identity and never by its text, or why
 * the trace has none.
 */
export function playerDebugMessageOrigin(
  trace: RuntimeDebugContext,
  eventSequence: number,
): PlayerDebugOrigin {
  const id = trace.outputRecord(eventSequence);
  if (id !== null) return Object.freeze({ kind: "record", id });
  const status = trace.status();
  return unavailable(
    status,
    "Shown",
    status.firstEventSequence === null || eventSequence < status.firstEventSequence,
  );
}

/** The record of the `showImage` or `hideImage` that set the current Stage image, or why the trace has none. */
export function playerDebugImageOrigin(trace: RuntimeDebugContext): PlayerDebugOrigin {
  const id = trace.stageImageRecord();
  if (id !== null) return Object.freeze({ kind: "record", id });
  const status = trace.status();
  return unavailable(status, "Set", !status.stageImageSet);
}
