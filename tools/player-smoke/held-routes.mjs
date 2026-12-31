// The smoke's host that accepts a request and does not answer it (#6504, #6547).

/**
 * Takes each request of a held route end, for which `matches(path, end)` holds, unanswered, until `release(end)` hands
 * it to `listener` or `close(end)` closes its connection. Once closed, each later request of `end` is closed at once:
 * Chrome sends a GET again when a reused connection closes without an answer, and that request must not be answered.
 */
export function heldRoutes(listener, matches) {
  const waiting = new Map();
  const unended = new Map();
  const closed = new Set();
  const route = (request, ends) => {
    const path = new URL(request.url ?? "/", "http://host").pathname;
    return [...ends].find((end) => matches(path, end));
  };
  return {
    /** Whether it took `request`, held or closed. */
    takes(request, response) {
      if (route(request, closed) !== undefined) {
        request.socket.destroy();
        return true;
      }
      const begun = route(request, unended.keys());
      if (begun !== undefined) {
        const end = response.end.bind(response);
        response.end = (...body) => unended.get(begun).push(() => end(...body));
        return false;
      }
      const end = route(request, waiting.keys());
      if (end === undefined) return false;
      waiting.get(end).push([request, response]);
      return true;
    },
    hold: (end) => waiting.set(end, []),
    /** Lets `end`'s requests through, with the end of each answer held until `release`: a host still at work (#9606). */
    holdEnd: (end) => unended.set(end, []),
    requested: (end) => ((waiting.get(end) ?? unended.get(end))?.length ?? 0) > 0,
    release(end) {
      const ends = unended.get(end) ?? [];
      unended.delete(end);
      for (const endsNow of ends) endsNow();
      const held = waiting.get(end) ?? [];
      waiting.delete(end);
      for (const [request, response] of held) listener(request, response);
    },
    close(end) {
      for (const [request] of waiting.get(end) ?? []) request.socket.destroy();
      waiting.delete(end);
      closed.add(end);
    },
    /** Releases every held request and stops closing any route. */
    clear() {
      for (const end of [...waiting.keys(), ...unended.keys()]) this.release(end);
      closed.clear();
    },
  };
}
