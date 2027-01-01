/**
 * How one piece of the work waits for another. A call is finished before its caller goes on, so what goes through a body hands
 * out what it needs first and stays as it is until that is done. The pieces stand on a stack of their own: calls may lie as
 * deep as the script has them.
 */
export type Walking<T = void> = Generator<Walking, T, void>;

export function finish(first: Walking): void {
  const stack = [first];
  for (let top = stack.at(-1); top !== undefined; top = stack.at(-1)) {
    const next = top.next();
    if (next.done === true) stack.pop();
    else stack.push(next.value);
  }
}
