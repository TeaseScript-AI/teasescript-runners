// An expression the candidate route's syntax screen refuses at itself wherever it stands, for a test that needs only
// something the route refuses: when a slice opens its form, this file is the one place a test's marker moves.

// (`askInteger` with a text `prefill:`, which V30 §20 calls wrong and the screen refuses in the error's place, #2720;
// the name pass takes it, as it does not a load without `default:`)

/** The route's sentence for the marker, and its refusal-count key (sentence and form). */
export const REFUSED_SENTENCE = "this ask";
export const REFUSED_KEY = `${REFUSED_SENTENCE} | interactionExpression askInteger prefill stringLiteral`;

/** A marker's source; distinct `text` tells two markers of one source apart. */
export const refusedExpression = (text = "a"): string =>
  `askInteger(${JSON.stringify(text)}, prefill: "p")`;
