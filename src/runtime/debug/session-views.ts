import type { SourceSpan } from "../../source.js";
import type { RuntimeLiveMessageSnapshot } from "../snapshot/state.js";

/** One active call, as a debugger shows it, without its variables or arguments. */
export type RuntimeSessionCall = RuntimeSessionCallPath & {
  readonly id: number;
  /** The scopes from this depth on belong to the call. */
  readonly scopeBaseDepth: number;
};

/**
 * One active call where it stands in the source: `RuntimeSessionCall` without the frame's identity and scope depth,
 * which a session of generated code does not hold (`../chain/host-operations.ts`).
 */
export type RuntimeSessionCallPath = {
  readonly callSiteSpan: SourceSpan;
  readonly returnInstruction: number;
} & (
  | {
      readonly kind: "function";
      /** The plan ID and name of the called function or block. */
      readonly functionId: number;
      readonly functionName: string;
      /** For a running timer, media, or button block, the kind of block that interrupted the path; otherwise `null`. */
      readonly interruption: "timer" | "media" | "button" | null;
    }
  | {
      readonly kind: "file";
      readonly functionId: null;
      readonly functionName: null;
      readonly interruption: null;
    }
);

export interface RuntimeSessionVariablePreview {
  readonly name: string;
  /** The value as `runtimeDebugPreview` shows it, at most `RUNTIME_DEBUG_TRACE_LIMITS.maxPreviewCharacters` long. */
  readonly preview: string;
  readonly truncated: boolean;
  /** For a message handle, its message, whose current text `liveMessages` holds; otherwise `null`. */
  readonly messageId: number | null;
}

export interface RuntimeSessionScopePreview {
  readonly id: number;
  /** The file of an activation root, `null` for any other scope. */
  readonly file: number | null;
  readonly variables: readonly RuntimeSessionVariablePreview[];
}

export interface RuntimeSessionVariablePreviews {
  readonly globals: readonly RuntimeSessionVariablePreview[];
  readonly frames: readonly RuntimeSessionScopePreview[];
  /** Scopes that were left but that timer, media, or button blocks still share. */
  readonly retainedScopes: readonly RuntimeSessionScopePreview[];
  /** The text that each message with a handle shows now. */
  readonly liveMessages: readonly RuntimeLiveMessageSnapshot[];
}
