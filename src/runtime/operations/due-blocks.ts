/**
 * Queues one invocation of a block due at `dueAtMs` in `queue`: counted on the entry just before it where `same` holds
 * of that entry, else a new entry from `entry`.
 */
export function queueDueBlock<I extends { readonly dueAtMs: number; count: number }>(
  queue: I[],
  dueAtMs: number,
  same: (previous: I) => boolean,
  entry: () => I,
): void {
  // Keep the queue in due order: an expiry processed late may be due before one queued at an earlier observation.
  let index = queue.length;
  while (index > 0 && queue[index - 1]!.dueAtMs > dueAtMs) index -= 1;
  const previous = queue[index - 1];
  // A full count starts a new entry, so aggregation never publishes an unsafe integer.
  if (previous !== undefined && same(previous) && previous.count < Number.MAX_SAFE_INTEGER) {
    previous.count += 1;
    return;
  }
  queue.splice(index, 0, entry());
}
