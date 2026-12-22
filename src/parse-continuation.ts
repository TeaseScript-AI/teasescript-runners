// The parser's continuations are the compiler's (`compile-continuation.ts`).
export {
  compileChild as parseChild,
  runCompileTask as runParse,
  type CompileTask as ParseTask,
} from "./compile-continuation.js";
