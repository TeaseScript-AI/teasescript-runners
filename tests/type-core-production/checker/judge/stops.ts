/** How a play leaves the line it is at. */
import type { Identifier } from "../../../../src/ast.js";
import type { SourceSpan } from "../../../../src/source.js";

/** Why a play stops. */
export type Why =
  // a value that is not there where one is asked
  | "null"
  // a value of a kind that the line does not take
  | "kind"
  // a value of another kind than its place holds
  | "place"
  // a place in a list, a key, a field or a number that is not there (rule 11)
  | "absent"
  // a variable before its `let` has run
  | "unset"
  // what a conversion cannot read (reading 15)
  | "conversion"
  // a story that runs past its end
  | "ending";

export class Stop extends Error {
  constructor(
    readonly why: Why,
    readonly file: number,
    readonly span: SourceSpan,
    readonly text: string,
  ) {
    super(text);
  }
}
/** `exit`, or a play that is long enough. */
export class Over extends Error {
  constructor(readonly isCut: boolean) {
    super(isCut ? "cut" : "exit");
  }
}
/** `end`. */
export class Ended extends Error {}
export class JumpToLabel extends Error {
  constructor(readonly label: Identifier) {
    super(`goto ${label.name}`);
  }
}
export class JumpToFile extends Error {
  constructor(readonly file: number) {
    super(`goto file ${file}`);
  }
}
/** A form that the judge does not play: it says so and never guesses. */
export class NotTaken extends Error {}
