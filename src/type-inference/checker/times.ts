/**
 * Moments by their place in the text, which is the order in which one way comes to them. A round of a loop begins at a
 * moment of its own, before the first step of the loop.
 */
import type { Step } from "./graph.js";

export type Time = number;
const SLOTS = 1024;
type Numbered = Pick<Step, "number">;
const slot = (step: number, nth: number): Time => (step + 1) * SLOTS + nth;
/** Around a step: before other code can run there, when it runs, and after it. */
export const beforeStop = ({ number }: Numbered): Time => slot(number, 1021);
export const atStop = ({ number }: Numbered): Time => slot(number, 1022);
export const afterStop = ({ number }: Numbered): Time => slot(number, 1023);
/** When two ways met, a call came back, or a side was gone on that nothing takes. */
export const met = ({ number }: Numbered): Time => slot(number, 1011);
export const cameBack = ({ number }: Numbered): Time => slot(number, 1012);
export const supposed = ({ number }: Numbered): Time => slot(number, 1013);
export const lastStepOf = (time: Time): number => Math.floor(time / SLOTS) - 1;
/** Where a loop goes round: a stop of the round before it, and what that round did after it. */
export const goesRound = (first: number, nested: number): Time => slot(first, nested * 2);
export const afterRound = (first: number, nested: number): Time => slot(first, nested * 2 + 1);
/** Before every stop, for what was there at one already. */
export const LONG_AGO: Time = 0;
/** Whether it is the moment of a line, and not one that an earlier round left. */
export const isOfLine = (time: Time): boolean => time % SLOTS >= 1011;
