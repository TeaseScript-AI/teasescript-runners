/**
 * What a region returns to the driver when it saved itself at an await or a re-entry, where its session waits, or at a
 * boundary where `due` or `releaseHandoff` answered `true`: one frozen object, compared by identity.
 */
export type Yield = typeof YIELD;

export const YIELD: { readonly yield: true } = Object.freeze({ yield: true });
