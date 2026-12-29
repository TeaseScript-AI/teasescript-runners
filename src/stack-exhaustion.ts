/**
 * Whether `error` is a native stack overflow, by every signature that the compiler, the runtime and the Playroom know.
 * No regex: it may run with little stack left, where compiling a regex overflows itself.
 */
export function isNativeStackExhaustion(error: unknown): boolean {
  if (error instanceof RangeError) {
    // V8 and JavaScriptCore say "call stack". `docs/RESOURCE-LIMITS.md` records "stack overflow" as observed (#384); no
    // engine gave it in #8418's runs.
    const message = error.message.toLowerCase();
    return message.includes("call stack") || message.includes("stack overflow");
  }
  if (error instanceof SyntaxError) {
    // V8, for a regex first used with almost no stack left. Its message ends with the reason, after the regex itself.
    const message = error.message.toLowerCase();
    return (
      message.startsWith("invalid regular expression:") &&
      (message.endsWith(": stack overflow") ||
        message.endsWith(": maximum call stack size exceeded"))
    );
  }
  // EVIDENCE: external: a class of Firefox alone, made and read as a `RangeError` is; `lib` does not name it.
  const { InternalError } = globalThis as { readonly InternalError?: typeof RangeError };
  return (
    InternalError !== undefined &&
    error instanceof InternalError &&
    error.message.toLowerCase().includes("recursion")
  );
}
