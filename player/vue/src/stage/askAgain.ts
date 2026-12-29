const FIRST_MS = 1_000;

/**
 * Asks again for what the network lost: at once when the browser is back online, and after waits that double from 1 s
 * to `most`, since a phone's line can lose requests without the browser ever being offline, and then nothing says that
 * it is back.
 */
export function askingAgain(ask: () => void, most: number) {
  let wait = FIRST_MS;
  let stop: (() => void) | null = null;
  return {
    get waiting() {
      return stop !== null;
    },
    /** Asks once more, after the next wait or as the browser is back online. */
    later() {
      stop?.();
      const now = () => {
        stop?.();
        ask();
      };
      const online = () => {
        wait = FIRST_MS;
        now();
      };
      const timer = setTimeout(now, wait);
      wait = Math.min(wait * 2, most);
      window.addEventListener("online", online);
      stop = () => {
        clearTimeout(timer);
        window.removeEventListener("online", online);
        stop = null;
      };
    },
    /** Asks no more, and begins with the first wait when asked to again. */
    stop() {
      stop?.();
      wait = FIRST_MS;
    },
  };
}
