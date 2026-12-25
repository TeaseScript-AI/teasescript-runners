/**
 * The interface level of the entries generated code calls: it changes when an entry's contract changes, so that code
 * generated before cannot meet it, or code generated after relies on what an earlier runtime refuses. A generated table
 * names the level it was generated for (`runtimeAbi`), and a save the level of the code it continues on.
 */
export const RUNTIME_ABI = 19;
