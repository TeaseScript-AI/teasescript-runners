import type { ExpressionPlan, Instruction } from "../../plan/model.js";
import type { Construct } from "../../plan/structure.js";

/**
 * The debug form's hooks by kind and variant (#3027): each instruction, expression and construct kind has a
 * row, a variant is a way its emitter dispatches it. `trace-hooks.ts` builds each hook for its site and refuses one the
 * row lacks (`declared`); a test requires each declared hook built over a family (`builtSites`).
 */

/** A hook of `t`, or `scope` for `d.scope`. */
export type TraceHook =
  | "at"
  | "round"
  | "open"
  | "close"
  | "read"
  | "write"
  | "suppliedParameter"
  | "branch"
  | "loopValue"
  | "temporary"
  | "writeTemporary"
  | "methodReceiver"
  | "methodReference"
  | "openArgument"
  | "parkArgument"
  | "slotRoot"
  | "reference"
  | "writeReference"
  | "scope";

/**
 * A kind's row: the hooks of each variant, and the forms of the kind the debug form never emits hooks for, each with
 * why (a refusal, or a form the lowering never leaves).
 */
interface Row {
  readonly variants: { readonly [variant: string]: readonly TraceHook[] };
  readonly excluded?: { readonly [form: string]: string };
}

/** Where a hook is emitted: the row and the variant whose emitter writes it. */
export type TraceSite =
  | { readonly of: "instruction"; readonly kind: Instruction["kind"]; readonly variant: string }
  | { readonly of: "expression"; readonly kind: ExpressionPlan["kind"]; readonly variant: string }
  | { readonly of: "construct"; readonly kind: Construct["kind"]; readonly variant: string };

const NONE: Row = { variants: {} };
const RESULT: Row = { variants: { result: ["writeTemporary"] } };
/** Every frame the walk evaluates opens before its first child and closes into its parent (`ExpressionWalk`). */
const FRAME = { frame: ["open", "close"] } as const;
const FRAMED: Row = { variants: FRAME };
/** A reference path's root (`referencePath`), the same at each of its three callers: an earlier one's, or a slot's. */
const PATH = { extension: ["reference"], "slot root": ["slotRoot"] } as const;

/** What `instructionCode` and the emitters it dispatches to write for each instruction, beside the run's visit. */
const INSTRUCTION_TRACE: { readonly [K in Instruction["kind"]]: Row } = {
  declareGlobal: NONE,
  declareSpeaker: NONE,
  setDefaultSpeaker: NONE,
  copyPlayerProfile: NONE,
  enterScope: { variants: { opening: ["scope"] } },
  leaveScope: NONE,
  declareBinding: { variants: { store: ["write"] }, excluded: { global: "the entry records it" } },
  prepareReference: {
    variants: { record: ["writeReference"], reached: ["writeTemporary"], ...PATH },
    excluded: { "bare extension": "refused before its path (`prepareReference:bare-extension`)" },
  },
  validateAssignmentTarget: { variants: { target: ["reference"] } },
  assign: {
    variants: { store: ["write"], "function root": ["write"], target: ["reference"] },
    excluded: { global: "the entry records it (`assignGlobal`)" },
  },
  validateCallReceiver: NONE,
  evaluate: NONE,
  jumpIfFalse: { variants: { test: ["at", "branch"] } },
  jump: NONE,
  loopStart: {
    variants: {
      "while test": ["at", "branch"],
      entry: ["at"],
      round: ["round"],
      bind: ["loopValue"],
      opening: ["scope"],
    },
  },
  loopControl: NONE,
  storeTemporary: {
    variants: {
      store: ["writeTemporary"],
      accepted: ["writeTemporary"],
      repaired: ["writeTemporary"],
      probe: ["writeTemporary"],
    },
  },
  prepareSaySpeaker: { variants: {}, excluded: { result: "a transport slot no record owns" } },
  prepareSayContextualSpeaker: {
    variants: {},
    excluded: { result: "a transport slot no record owns" },
  },
  prepareSayText: RESULT,
  prepareInteractionSpeaker: {
    variants: {},
    excluded: { result: "a transport slot no record owns" },
  },
  clearTemporary: NONE,
  clearTemporaries: NONE,
  callFunction: { variants: { argument: ["openArgument", "parkArgument"] } },
  bindSuppliedParameter: { variants: { supplied: ["suppliedParameter"] } },
  beginFunctionDefaults: NONE,
  prepareParameterDefault: NONE,
  bindDefaultParameter: { variants: { bind: ["write"] } },
  enterFunctionBody: NONE,
  returnValue: NONE,
  returnVoid: NONE,
  say: RESULT,
  wait: NONE,
  startTimer: RESULT,
  showImage: NONE,
  showCamera: RESULT,
  hideCamera: NONE,
  showPermanentButton: RESULT,
  storageWrite: NONE,
  playMedia: RESULT,
  stopAudio: NONE,
  interaction: NONE,
  capture: NONE,
  fileStore: { variants: { "re-entry": ["at"], result: ["writeTemporary"] } },
  lock: { variants: { "re-entry": ["at"], result: ["writeTemporary"] } },
  goto: NONE,
  transfer: NONE,
  end: NONE,
  exit: NONE,
};

/** What the walk (`ExpressionWalk`, `STEPS`) writes for each expression plan. */
const EXPRESSION_TRACE: { readonly [K in ExpressionPlan["kind"]]: Row } = {
  /** Only a placeholder's literal opens a frame, which `rt.textPart` settles. */
  literal: { variants: { frame: ["open"] } },
  regex: FRAMED,
  duration: FRAMED,
  calendarDuration: FRAMED,
  identifier: {
    variants: {
      ...FRAME,
      read: ["read"],
      "before-let": ["read"],
      receiver: ["methodReceiver", "read"],
      "before-let receiver": ["methodReceiver", "read"],
    },
    excluded: { speaker: "the contextual speaker, which the say or the declaration sets" },
  },
  debugMode: FRAMED,
  lastVersion: FRAMED,
  playerProfileField: FRAMED,
  list: FRAMED,
  object: FRAMED,
  set: FRAMED,
  dict: FRAMED,
  group: { variants: {}, excluded: { group: "refused before `STEPS` (`expression:group`)" } },
  template: FRAMED,
  property: FRAMED,
  index: { variants: { ...FRAME, ...PATH } },
  call: {
    variants: {
      ...FRAME,
      ...PATH,
      "late receiver": ["reference"],
      "method on a value": ["methodReceiver"],
      "method on a reference": ["methodReference"],
    },
    excluded: { author: "every admitted author call lowers to `callFunction`" },
  },
  unary: FRAMED,
  unit: FRAMED,
  angleUnit: FRAMED,
  binary: FRAMED,
  range: FRAMED,
  temporary: { variants: { ...FRAME, read: ["temporary"] } },
  preparedReference: { variants: { ...FRAME, read: ["reference"] } },
  storageLoad: FRAMED,
  tagQuery: FRAMED,
  typeTest: FRAMED,
  testedPath: FRAMED,
};

/** What the construct walk (`constructCode`) writes for each construct, beside its instructions' own. */
const CONSTRUCT_TRACE: { readonly [K in Construct["kind"]]: Row } = {
  run: { variants: { instruction: ["at"], "loop control": ["at"] } },
  if: { variants: { "true way's tail": ["at"], "link's true way's tail": ["at"] } },
  loop: NONE,
  default: { variants: { "fresh guard": ["at"] } },
  scope: { variants: { opening: ["at"], "fall-through": ["at"] } },
};

const TABLES: { readonly [Of in TraceSite["of"]]: { readonly [kind: string]: Row } } = {
  instruction: INSTRUCTION_TRACE,
  expression: EXPRESSION_TRACE,
  construct: CONSTRUCT_TRACE,
};

let recorded: Set<string> | null = null;

/** Refuses `hook` at `site` unless its row declares it there: a generator defect, never a creator's refusal. */
export function declared(site: TraceSite, hook: TraceHook): void {
  if (TABLES[site.of][site.kind]!.variants[site.variant]?.includes(hook) !== true)
    throw new Error(
      `The debug form emits ${hook} at ${site.of} ${site.kind} (${site.variant}), which its row does not declare.`,
    );
  recorded?.add(`${site.of} ${site.kind} (${site.variant}) ${hook}`);
}

/** Every declared hook, as `builtSites` names them. */
export function declaredSites(): ReadonlySet<string> {
  const all = new Set<string>();
  for (const [of, table] of Object.entries(TABLES))
    for (const [kind, row] of Object.entries(table))
      for (const [variant, hooks] of Object.entries(row.variants))
        for (const hook of hooks) all.add(`${of} ${kind} (${variant}) ${hook}`);
  return all;
}

/**
 * Runs `generate`, a generation, and gives every hook a builder of `trace-hooks.ts` built during it, by site: what the
 * declarations' test compares. A hook built and then left out of the module still counts.
 */
export function builtSites(generate: () => void): ReadonlySet<string> {
  const outer = recorded;
  const found = new Set<string>();
  recorded = found;
  try {
    generate();
  } finally {
    recorded = outer;
  }
  return found;
}
