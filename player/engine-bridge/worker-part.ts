import { isRecord } from "./argument-checks.js";

/** A part of the Worker's own code that is not available, with why as its `cause`, which the host reads. */
class WorkerPartFailure extends Error {
  override readonly name = "WorkerPartFailure";
}

/**
 * The functions `names` of the module `load` imports, a part of the Worker's own code (`part`, its file's name) that an
 * op loads when it first needs it. A load that fails, or a module without one of them, rejects with an error
 * `isWorkerPartFailure` admits, which only this module makes: no op's or generated module's own throw is one, whatever
 * its name. What calls the functions stays outside.
 */
export async function loadWorkerPart<M, K extends keyof M & string>(
  part: string,
  load: () => Promise<M>,
  ...names: readonly K[]
): Promise<Pick<M, K>> {
  let module: M;
  try {
    module = await load();
  } catch (error) {
    throw failure(error);
  }
  const exports: unknown = module;
  const missing = names.find((name) => !isRecord(exports) || typeof exports[name] !== "function");
  if (missing !== undefined)
    throw failure(new TypeError(`The Worker's part '${part}' has no function '${missing}'.`));
  return module;
}

// Made before anything reads `cause`: a value whose conversion to text throws stays the Worker's failure.
const failure = (cause: unknown) => new WorkerPartFailure(undefined, { cause });

export function isWorkerPartFailure(error: unknown): error is Error & { readonly cause: unknown } {
  return error instanceof WorkerPartFailure;
}
