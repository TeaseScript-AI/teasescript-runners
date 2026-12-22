import type { RuntimeBuiltinFunction } from "../values/builtin-calls.js";

export interface RuntimeCapabilities {
  readonly builtins?: Readonly<Record<string, RuntimeBuiltinFunction>>;
}

/**
 * A session's `capabilities.builtins` as it admits them: `undefined` when absent, else an object whose functions
 * `admittedBuiltins` reads once.
 */
export function admittedCapabilityBuiltins(
  builtins: RuntimeCapabilities["builtins"],
): Readonly<Record<string, RuntimeBuiltinFunction>> | undefined {
  if (builtins === undefined) return undefined;
  if (typeof builtins !== "object" || builtins === null) {
    throw new TypeError("capabilities.builtins must be an object.");
  }
  return admittedBuiltins(builtins);
}

/**
 * The functions `builtins` gives, each read once into a prototype-free record, so a call never meets a value that is
 * not a function. An explicit `undefined` gives no builtin of that name.
 */
function admittedBuiltins(
  builtins: Readonly<Record<string, RuntimeBuiltinFunction>>,
): Readonly<Record<string, RuntimeBuiltinFunction>> {
  const admitted: Record<string, RuntimeBuiltinFunction> = Object.create(null);
  for (const name of Object.keys(builtins)) {
    const builtin = builtins[name];
    if (builtin === undefined) continue;
    if (typeof builtin !== "function") {
      throw new TypeError(`capabilities.builtins.${name} must be a function.`);
    }
    admitted[name] = builtin;
  }
  return Object.freeze(admitted);
}
