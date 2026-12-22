/** Unexported nominal key; no runtime key is created. */
declare const ticketKey: unique symbol;
/**
 * The scene clock's ticket, required by `PlayerBridge.section` and `BridgeClient.section`: leaving it out fails
 * type-checking, in `.ts` and in an SFC. The type does not prove where a ticket came from: a construct that switches
 * the check off (a cast, `any`, a suppression), or keeping the ticket the clock passes to a `BridgeClient`, gets one.
 * It guards against a sender that forgets the clock, not against code written to bypass it.
 */
export type ClockTicket = { readonly [ticketKey]: true };
