/**
 * The kinds whose records a session of generated code owns by its await's place, or by its re-entry's for a kind whose
 * instruction runs again there (`reentry`), and whether today's owner of each also names its result's destination. The
 * tests' own table, written apart from the runtime's (`src/runtime/chain/waiting-kinds.ts`), so that a wrong row there
 * still shows as a difference here.
 */
export const PLACED_KINDS: Readonly<
  Record<string, { readonly destination: boolean; readonly reentry?: true }>
> = {
  delay: { destination: false },
  chatPacingGate: { destination: false },
  interaction: { destination: true },
  storageWrite: { destination: false },
  capture: { destination: true },
  fileStore: { destination: true, reentry: true },
  lock: { destination: true, reentry: true },
  mediaPlayback: { destination: false },
};

/** Whether `kind` is one of `PLACED_KINDS`. */
export function placedKind(kind: unknown): boolean {
  return typeof kind === "string" && Object.hasOwn(PLACED_KINDS, kind);
}
