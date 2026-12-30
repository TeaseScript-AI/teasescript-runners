import { watch, type Ref } from "vue";
import type { MissingName } from "../../../../src/playback.js";
import type { PlayerSession } from "../../../runtime/runtime-view.js";

/** A name the script asked for that was not there, as a line of the Debug log: which line asked, and what was there. */
function missingNameText({ path, line, name, near, onlySpaces }: MissingName): string {
  const missing = `${path}:${line} · There was no '${name}' here.`;
  if (near === null) return missing;
  // (told in words too: a screen reader reads such names alike)
  const spaces = onlySpaces ? " Only the spaces differ." : "";
  return `${missing} There was a '${near}'.${spaces}`;
}

/** Gives `log` a line for each name the shown session found missing, once per session, also one shown again. */
export function logMissingNames(
  session: Readonly<Ref<PlayerSession | null>>,
  log: (text: string) => void,
): void {
  const logged = new WeakMap<PlayerSession["lineage"], number>();
  watch(
    session,
    (shown) => {
      if (shown === null) return;
      const { lineage, missingNames } = shown;
      for (const missing of missingNames.slice(logged.get(lineage) ?? 0))
        log(missingNameText(missing));
      logged.set(lineage, missingNames.length);
    },
    { immediate: true },
  );
}
