# Scopes

Where variables live: activations, the variables blocks share, and prepared references to variables.

- `activation-validation.ts`: which file an instruction is in, and whether a file runs nothing.
- `captures.ts`: the variables a timer, media, or button block shares with the code that created it.
- `prepared-references.ts`: prepared references: encoding and resolving them, and freezing and rebasing `+=` current
  values.
