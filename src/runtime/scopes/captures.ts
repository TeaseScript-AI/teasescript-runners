/* Shared block-variable identity and retention (V30 §14): docs/runtime/EXECUTION.md#shared-block-variables. */

/** A variable that a block shares with the code that created it: its name and the scope that holds it. */
export interface RuntimeCaptureSnapshot {
  readonly name: string;
  readonly scopeId: number;
}

/**
 * Whether an active timer has a block, so that a transfer keeps the activation that started it. A session of generated
 * code asks it (`../chain/creators.ts`).
 */
export function timerBlockMayRun(timer: { readonly handlerFunctionId: number | null }): boolean {
  return timer.handlerFunctionId !== null;
}
