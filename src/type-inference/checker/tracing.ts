/**
 * What somebody hears who listens to the work: each pass, what it found, what each place was offered, each choice with what it was
 * chosen from, and what a limit made a way forget. A test listens where it has to say why an answer changed. Nobody does while a
 * creator compiles, and then nothing of this is gathered.
 */
import type { ChoicesListener } from "./choices.js";
import type { Choosing, ChoosingListener } from "./choosing.js";
import type { Offers } from "./offers.js";
import type { Order } from "./order.js";
import type { Found, Goes } from "./pass.js";
import type { Tools } from "./tools.js";

export interface Listener extends ChoicesListener, ChoosingListener {
  /** The work begins, with all that it takes to say what a choice or a value is. */
  begins(tools: Tools): void;
  /** A pass begins, in the solve with this number, under what is chosen so far. */
  passes(goes: Goes, solve: number, choosing: Choosing): void;
  /** It has come to rest, or was given up because some kind began in too many ways. */
  passed(found: Found): void;
  /** What the stores brought to each place in a solve, and which goes first there, before anything is chosen from it. */
  offered(offers: Offers, choosing: Choosing, order: Order): void;
}
