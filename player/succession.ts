/**
 * The identity of a step whose result arrives late (a read, a check, a dialog's answer, a copy), within one page (round
 * 10's second gap on #5800): each start begins a turn of its succession, which ends the turn before; a late result acts
 * only where its turn is still current. Tenures between tabs keep their own tokens (`parent/ownership.ts`), and a
 * message across the frame's port names its own (an attempt, a request, a hand-over).
 */
export interface Turn<T> {
  /** What the turn holds, as a page's request its dialog. */
  readonly value: T;
  /** Whether no later turn began and this one did not end. */
  current(): boolean;
  /** Ends the turn where it is current; returns whether it was. */
  end(): boolean;
}

export interface Succession<T> {
  /** Begins a turn, which ends the one before. */
  begin(value: T): Turn<T>;
  /** The current turn, or `null`. */
  current(): Turn<T> | null;
}

export function succession<T = void>(): Succession<T> {
  let now: Turn<T> | null = null;
  return {
    begin(value) {
      const turn: Turn<T> = {
        value,
        current: () => now === turn,
        end() {
          if (now !== turn) return false;
          now = null;
          return true;
        },
      };
      now = turn;
      return turn;
    },
    current: () => now,
  };
}
