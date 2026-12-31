// The generated route's entry, for the engine host that loads a development package's generated build and runs it: the
// build load, its table and program, the library generated code calls, and a session's start, resume and save check.
// Keep its value imports on the build-loading path (`player/engine-bridge/build-source.ts`), so that a generated
// session's implementation (`src/runtime/chain/session.ts`) loads on prepare, not at the Worker's start.
export {
  type GeneratedBuild,
  GeneratedBuildRefused,
  loadBuildText,
  type ProgramFunction,
  refuseOtherInterface,
} from "./runtime/chain/build.js";
export {
  createFreshGeneratedSession,
  restoreGeneratedSession,
  type GeneratedRuntimeSession,
} from "./runtime/chain/session.js";
export { readGeneratedSave, readSaveOnce, type SaveRead } from "./runtime/chain/save.js";
export type { GeneratedLibrary } from "./runtime/entries/library.js";
