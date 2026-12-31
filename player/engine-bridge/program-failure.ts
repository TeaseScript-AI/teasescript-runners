/**
 * A generated module's program threw when a session was to be made with it (`loadBuildSource`), with its message: the
 * build's failure, whatever save the session was made from.
 */
export class ProgramFailure extends Error {
  override readonly name = "ProgramFailure";
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
  }
}
