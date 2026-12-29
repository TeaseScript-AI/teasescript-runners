/** Whether the stack left takes a list as wide as `elements` as a call's arguments. */
function spreadFits(elements: readonly number[]): boolean {
  const taken: number[] = [];
  try {
    taken.push(...elements);
    return true;
  } catch (error) {
    if (error instanceof RangeError) return false;
    throw error;
  }
}

/**
 * What `make` gives, run so far down the stack that a call there takes no list of `width` elements as arguments: a
 * spread of a program's own list fails there as a wider one does at the top, so a smaller program shows it.
 */
export function downTheStack<T>(width: number, make: () => T): T {
  const elements = Array.from({ length: width }, () => 0);
  // (a frame is far smaller than the list: a try every 50 frames loses no depth that matters)
  const deeper = (steps: number): T =>
    steps % 50 !== 0 || spreadFits(elements) ? deeper(steps + 1) : make();
  return deeper(0);
}
