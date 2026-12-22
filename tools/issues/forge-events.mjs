import { existsSync, watch } from "node:fs";
import { join } from "node:path";

// What the forge tells on the agents' host, for a wait that would otherwise ask it on a clock: a webhook of the forge's
// touches a file per pull request and per commit there (`forge-event`, the forge's own tool beside `turn.sh`).

/**
 * Listens for what the forge tells of pull request `number`, from now until `close()`; undefined where nothing is told
 * (`env.XDG_RUNTIME_DIR` has no `forge-events/listening`). `told(ms)` resolves once something was told since the last
 * `told`, or the listening ended, else after `ms`; `listens()` is false from then on.
 */
export function pullEvents(env, number) {
  const folder = join(env.XDG_RUNTIME_DIR ?? "", "forge-events");
  const listening = join(folder, "listening");
  if (!env.XDG_RUNTIME_DIR || !existsSync(listening)) return undefined;
  let listens = true;
  let told = false;
  let wake = () => {};
  const tell = () => {
    told = true;
    wake();
  };
  const watcher = watch(folder, (_event, file) => {
    if (file === "listening") listens = existsSync(listening);
    // (no name: the system could not say which file)
    if (file === `pull-${number}` || file === null || !listens) tell();
  });
  watcher.on("error", () => {
    listens = false;
    tell();
  });
  // (it may have ended before the watch stood)
  if (!existsSync(listening)) {
    listens = false;
    told = true;
  }
  return {
    listens: () => listens,
    async told(ms) {
      let timer;
      if (!told)
        await new Promise((done) => {
          wake = done;
          timer = setTimeout(done, ms);
        });
      clearTimeout(timer);
      told = false;
    },
    close: () => watcher.close(),
  };
}
