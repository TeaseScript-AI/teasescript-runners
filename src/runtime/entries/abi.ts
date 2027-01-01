/**
 * The interface level of the entries generated code calls, which a table and a save name as `runtimeAbi`. It rises
 * alone with a change after which only new code can go wrong, on an engine from before: it calls an entry that engine
 * lacks, say, or gets a value there where an error is due. Other words for an error move neither level.
 */
export const RUNTIME_ABI = 25; // #9731

/**
 * The oldest level whose code this engine runs. With a change after which code from before can go wrong on this engine,
 * as when an entry is taken out or called another way, `RUNTIME_ABI` rises and this becomes the new level with it.
 */
export const OLDEST_RUNTIME_ABI = 25; // #9731

/** Whether this engine runs code of the interface `level`. */
export function meetsInterface(level: number): boolean {
  return level >= OLDEST_RUNTIME_ABI && level <= RUNTIME_ABI;
}

/** Why `what`, a table or save of an interface `level` this engine does not run, is refused. */
export function otherInterface(what: string, level: number): string {
  const runs = [...new Set([OLDEST_RUNTIME_ABI, RUNTIME_ABI])].join(" to ");
  return `${what} needs engine interface ${level}; this runtime runs ${runs}.`;
}
