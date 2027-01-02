# Parser

The parser (`Parser`, `statement-parser.ts`), the grammar's statement and expression families, which read each construct
with it, and the command tables the language tooling and the name pass also read. Tokens come from
`src/lexer.ts`; the result is the AST of `src/ast.ts`, with the parser's diagnostics.

- **Entry:** `src/parser.ts` (`parse`, which returns a `ParseResult`): it reads a source with `Parser`, where needed more
  than once, and chooses between the readings. `Parser` reaches that file only through `SharedParse.readPart`, as an
  import back would be a cycle. `parse` is called by `src/compiler.ts`, `src/language-tooling.ts`,
  `src/source-debug-sidecar.ts` and the constraint backend's messages
  (`src/type-inference/core/messages.ts` and `src/type-inference/core/messages/`); the package index (`src/index.ts`)
  re-exports it. The grammar routines here take the `Parser` as a type. `expressions.ts` calls those of the values;
  they, and the statements, reach it through the parser (`parseOr`, `finishCall`, `matchNot`, `readTestedOperand`), as an
  import back would be a cycle. The token and diagnostic helpers support both parser files and the grammar modules;
  `tests/parser/parser-nesting-boundaries.test.ts` also reads `DiagnosticLog` (`diagnostic-log.ts`) to instrument it.
  The option names and tables also have the readers below.
- **Files:**
  - `statement-parser.ts`: `Parser`, a reading of one token list: its place there, statement lists and blocks, reading
    ahead, reports and recovery.
  - `statements.ts`: which statement starts here, and the assignment and expression statements.
  - `shared-parse.ts`: what all readings of one token list share (`SharedParse`), with its first values.
  - `source-ranges.ts`: the source ranges of statements, blocks and commands, and the places behind their commas.
  - `fix-offers.ts`: proves the code an error's message offers before the message shows it.
  - `say.ts`, `asks.ts`, `buttons-and-popups.ts`, `media.ts`, `timers.ts`, `storage.ts`, `tag-queries.ts`: commands.
  - `control-flow.ts`, `declarations.ts`, `enums.ts`: statements, and the `enum`, which is a declaration of the file and
    no statement (`Program.enums`).
  - `blocks.ts`: where a statement block starts and ends after a mistake, and what the error says there. Where the
    braces leave open which block lacks its `}`, `parse` lets the indentation name it, in the words of the result alone.
  - `closed-brackets.ts`: which reports of a missing closer `parse` leaves out, as they are certainly wrong.
  - `slips.ts`: which one token may be missing, stand where another belongs, or be one too many, at an error: a closed
    list, with what each says. `slip-reading.ts`: reads the file again with such a token repaired, and publishes that
    reading where it proves itself. `taken-away.ts`: which errors it may take away by reading the `{` on a line of its
    own as that of a block.
  - `first-cue.ts`: tells a first cue of a play block that may lack its `{`, where one `{` explains all errors there.
  - `before-comments.ts`: moves an error about something missing at a line's end before the comment there, once the
    errors to publish are chosen.
  - `word-behind-dot.ts`: what a list, an object or a call says to a word right behind the dot that ends a number, as in
    `[1, 2.length`, which may lack a comma or a closer.
  - `expressions.ts`: the expression grammar, from `or` down to a primary value: its operators, comparisons, type tests,
    `otherwise`, ranges, arithmetic, members, indexes and calls, with what each says to a mistake.
  - `literals.ts`, `types.ts`, `units.ts`: the literals, types and units in an expression.
  - `statement-end.ts`: how such a line is written, where it goes on after its statement or before the `{` of a block,
    or where no statement starts with its first word: one table, whose rows each give one of its fixed sentences. The
    sentence for a statement word with a capital, as `Say`, stands beside it; `Parser.readCapitalWord` reads the word.
  - `name-and-value.ts`: what each place says to a `=` where `:` belongs after a name, or to a wrong button value.
  - `value-after-is.ts`: what `is` says to a range or the word `empty`, where a type belongs.
  - `finite-literals.ts`: the error of a number or duration literal that is not finite.
  - `tokens.ts`: token classes and delimiters.
  - `syntax-nodes.ts`: every node of a parsed tree, in one walk.
  - `diagnostic-codes.ts`, `diagnostic-log.ts`: the parser's diagnostics.
- **Readers outside the parser:**
  - `src/language-tooling.ts`: the option names and tables of `buttons-and-popups.ts`, `media.ts` and `timers.ts`;
  - `src/semantic/call-arguments.ts`: those of `buttons-and-popups.ts`;
  - `syntaxNodes` (`syntax-nodes.ts`): the warnings of `src/day-waits.ts` and `src/short-circuit-warnings.ts`, the
    errors of `src/authored-presentation.ts`, `src/static-evaluation.ts`, `src/source-debug-sidecar.ts` and
    `src/language-tooling/token-classification.ts`, and `someNode` in `src/project-globals.ts`, through which the name
    pass and the type checker ask;
  - `tests/language-tooling/language-tooling.test.ts`: those of `buttons-and-popups.ts`, `media.ts` and `timers.ts`.

  For ask option names and required options, start at `src/ask-options.ts`; both grammar and editor read it.
  Parser-only recognition is in `src/parser/asks.ts`.
- **Imports:** only top-level modules of `src/`, such as the AST, tokens, diagnostics, `src/language-facts.ts`,
  `src/static-number.ts` and `src/parse-continuation.ts`. A grammar routine suspends at a child parse
  (`src/parse-continuation.ts`), so source nesting grows a heap stack, not the native one, but where a routine calls
  `parseExpression` or `parseRequiredExpression`: each starts a run of its own, so a block in such a value, as in
  `let b = showPermanentButton "x" { … }` or a timer, nests on the native stack. It imports no compiler, plan or
  runtime code directly, and not the constant evaluator, `src/static-evaluation.ts` (`check:imports`, B6).

**Who changes it:** the compiler coordinator (`docs/ORCHESTRATION.md`, "Repository ownership"). A grammar change also
breaks the language and editor tooling (`src/language-tooling.ts`, `src/language-tooling/`, `src/editor/`), which the
one who changes the grammar keeps working.

**What governs it:**

- V30 (`docs/specifications/accepted-syntaxes-v30.md`) is the grammar:
  - §1, statement termination;
  - §24, comments;
  - §38, keywords and protected built-ins;
  - §39, rejected and reserved syntax;
  - each construct's own section.
- ADR 0011: string literals in `say`.
- ADR 0023: tag queries.
- ADR 0026 §4 and §8: the calendar units, `month` and `year` only after `calendar`, and a unit following a numeric
  primary and binding tighter than `*` and `+` (`units.ts`).
- New syntax needs the owner's explicit acceptance. Once accepted, the parser and V30 change in the same change.
