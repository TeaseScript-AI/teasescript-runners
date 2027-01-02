# Diagnostics

This document serves the compiler, the runtime, and every place their diagnostics appear. It keeps one registry and
explanation for every diagnostic code so the same problem always gets the same code, whichever pass or component
reports it.

Every code that a compiler diagnostic, runtime failure, developer warning, or checkpoint error carries is registered
once in `src/diagnostic-codes.ts`: the pass or component that reports it (its owner), its severity, a short title, and
the section that explains it. A rule that is an error where the compiler proves the problem and a warning where the
script checks it when it runs keeps one code with both severities, shown as `error or warning`. The new checker's
analysis past a limit of the compiler is refused with one `TSC012` error and no plan (ADR 0021 rule 1.10); `TSV076`,
the warning and marks of its earlier stop, is retired (#2801). Code that reports a diagnostic takes the registry's
code types, so an unregistered code does not compile. `tests/semantic/diagnostic-codes.test.ts`
checks that every code in `src/` is registered and reported only by its owners, and that every registered code is still
reported or marked as retired. A retired code stays registered, so that it is never given to another problem.

This document lists the compiler's codes. The other runtime errors (`TSR`) are listed in
[Runtime error codes](runtime/ERRORS.md), checkpoint errors (`TSK`) in
[Checkpoint boundary](runtime/FORMATS.md#checkpoint-boundary), and each developer warning (`TSW`) in the section of its
feature.

One problem gets one code, whichever pass finds it
([One home for each language rule](review-and-audit/IMPLEMENTATION-AND-REVIEW.md#one-home-for-each-language-rule)).
The codes that more than one owner reports are listed in
[Codes with more than one owner](#codes-with-more-than-one-owner), which also states when a runtime failure uses a
compiler code and its text.

## Messages

### How far a hint goes

A message is for the creator first, also for a beginner who asks no LLM. Many creators will paste it into an LLM that
does not know TeaseScript, perhaps a local one, so it also says enough to write the right code (owner, 2026-12-26).

- **In a simple situation the message shows the code for the creator's own script, and that code is right.** A creator
  reads "write this instead" as the solution and pastes it. So it compiles there and solves the problem, without a new
  error or a hint that leads back to the old code.
- **As soon as that takes complex machinery, the message falls back on a general hint:** what the mistake is and how it
  is solved, with an example that is plainly an example. Such an example need not compile in the creator's script.

For an LLM a message is good enough when a small model (Haiku and Luna when the owner said this) makes the right code
from it and the script; whether a creator understands it is judged from their side.

A new or changed message follows this already, and where a rule under [Wording](#wording) asks for more, that rule gives
way. Not built: #8978, which takes out the part of those rules, and of the code for messages, that proves exact code in
complex cases. So that part is not extended or carried over to a new checker.

### Wording

A compiler diagnostic or runtime failure says what went wrong and why, naming the real operand or value, and what to do
about it, as code only when that code compiles where the message says to put it and otherwise in words (owner decision,
2026-10-28), in whole sentences without semicolons, and quotes source in single quotes, as in `'total / count'` (owner
decision, 2026-10-09). It names its subject, such as the file, value, or place, instead of "it" or "this" (owner
decision, 2026-10-27). After its first sentence, a checker's warning calls any value but a variable "it" or "the value",
outside an example, but for the comparison with null, the cause at a property from outside and the owner of a property
(#8527). A sentence that authors read uses no implementation terms, such as "compiler", "follow", or "store", unless
they help the author fix the problem, and says "type", never "kind" (owner decision, 2026-10-27). Where a whole number
is required, a value of type `number` is "a number that can have decimals", and the message names the
line that brings them; elsewhere "a number" stays the general word (owner decision, 2026-10-27). A line of another
file is named with that file, as in `line 1 of main.tease`. A warning says its
consequence, true for the case it reports, and how to fix it (owner decision, 2026-10-27, #1195). Give a warning only
where the creator can write something that avoids it (owner, 2026-11-28); those that stand only because the type checker
still lacks a rule are lowered in [phase 2](review-and-audit/TYPE-CHECKER.md#two-phases). A warning of a check the run
makes states the rule, then what the value may be and what follows, as in `contains() needs text (string) or a regex for
'part', but 'v' may be a whole number (integer) here. If it is, the Tease stops with an error at this line.` (`may
hold` and `If it does` for what a value holds), then its fix. A warning about failing a required test says
`If it does not, the Tease stops` (2026-10-28, #1213). For arguments, keys, iterables, and button values, a generic
unknown-type warning is omitted when the same check already warns about a rejected known type (owner review of #1437,
2026-10-29).

An operator's expansion of one unknown operand counts as one offending type, with one diagnostic and one check (the
lead, 2026-10-23). A member access likewise gets one warning per access and check: when the property's own answer
explains its unknown type, an unknown receiver adds no second warning there. The receiver's own absence still warns at
its own access, and the retained warning states the cause (2026-10-30, #1481).

The branch cause says `depends on which branch runs` (2026-10-28, #1213). A type test that holds removes possible types
without losing the read's cause. Where no definition supplies the narrowed read, use the untested read's cause only if
it is unique; if the untested read has several causes, keep the narrowed value's own causes (2026-11-08, #2074).

A suggested fix never contains a placeholder such as `default: ...`, and what cannot be written in full is said in words
(owner decision, 2026-10-28, #1268).

When one known name is near a name that is not known, the sentence asks whether that one was meant, with its kind,
before it says how to add a name (#8114). The question names a spelling and does not promise that the name fits the
place. `nearestName` (`src/nearest-name.ts`) decides what is near, and names none at a tie or in a series.

A name known as something else, such as a function, a label, or a name of another file, can get a sentence after the
question that says what the name is and how such a thing is used (#8114). Its words hold for every value and place, and
an example holds no name of the script: what a variable holds or when a line runs is not known there. Where following
the sentence would give no error but another result, such as `null` from a function that ends without returning a value,
the sentence says so. Where the use it names is refused or would change the order of reads, as in a start value or for a
tag beside other tests, the message leaves the sentence out.

When a `}` is missing, the braces alone often leave open which of several blocks lacks it. The sentence then names, under
"If the indentation is right", the block that the indentation shows and the line below which its `}` belongs, since the
indentation does not prove what was meant (#8114). It names one only where no line speaks against that block
(`repairLostBrace`, `src/parser/blocks.ts`) and the project compiles with the `}` there, so that who follows it does not
get another error, such as a variable out of reach (#9032). That compile also repairs what the project's other messages
show a repair of, such as a lost comma. Otherwise the sentence says which blocks to check, as it does where the file is
only parsed.

Where a `}` is lost inside an `if`, the `}` before its `else` closes the block inside, and the one error stands at the
`else`, which is right (#8565). A `case` or a `default` on the line of a `}` is the same. The error then says that a `}`
is missing, in the words above, only where every line stands at the column of its block and the project compiles with a
`}` on that line: a wrong `else` behind a loop looks the same to the parser, and a block that ends too early can leave a
`break` or a variable behind. The compiler checks the repair before showing this hint. Parsing alone keeps the original
error. So does a file with another error in the project, with a second `}` lost, without indentation, or with a line
that goes on from the one above at another column, outside `(` and `[`.

A collection's type in the earlier spelling, such as `integer[]`, hears the rule with fixed examples (#4762).
`compileSource` and `compileProject` also write that type anew, as in `Write this type as 'list[integer]'.`, where it is
the project's only error, holds no comment, is no value too, and the project compiles with it: today's type checker
refuses some types in one place and takes them in another.

A lost comma, or a `=` where `:` belongs, gets one error at the slip and none on a line below that is right (#1147).
After an error the parser reads the file again with that one token repaired, and takes that reading only where it proves
itself, as `readPastSlips` (`src/parser/slip-reading.ts`) says; elsewhere the errors stay as they were. In particular it
accounts for every statement that the first reading started, with its errors (`src/parser/accounted.ts`): a line below
the slip stays a statement and keeps the error of its own, unless it stands in a bracket that closes there in both
readings. The message then says the rule with an example. `compileSource` and `compileProject` show the creator's own
line as it should be, after "Write": the whole line, since a space at its start may belong to a text. They do so in
every error or in none, only where the project with exactly the lines shown compiles, which nothing less proves (#8978).
So no line is shown where one is too long or another error stays, or where one message names no repair because two are
as likely: two names side by side may lack a comma or an operator. Of two slips that one token explains, the second is
told once the first is repaired.

A number may end in a dot, so in a list, a set, an object, a dict or a call a word right behind that dot, as in
`[1, 2.length`, has two causes that the script does not tell apart: a comma missing before the word, or a closer that is
missing before the dot or stands too late (#9047). The error at the word says what the dot does and gives one general
example of each (`src/parser/word-behind-dot.ts`), and no line is shown repaired. A name with its own `:` behind the dot
lacks the comma. A word that is a unit, as in `[1.s]`, and one that starts with an `e`, which a number takes for its
exponent, keep their own errors. The second reading tries that comma last, and takes it only where the parser has no more
errors, and those outside the word's own statement keep their codes, their places and their number. A declaration that it
recovers can show a name conflict in another statement or file. Elsewhere the ordinary reading stands, with these words
at the word where it has an error there, also with an error that only follows from the mistake, such as a `}` below it
that is called one too many. Inside that statement a closer that is one too many, or one of another kind, can still make
the one before it be called wrong, as in `{ a: [1, 2.length} }` and `[max([1, 2.length, 1), 3)`. An error at the same
word about a bracket around the group may be right, as in `{ a: [1, 2.length, b: 3`, or wrong, as in
`[{ a: 1, b: 2.a, 2]`. A call in a `say` of a function whose name is a mode word, as in `say skippable(2.length)`, is
still told the comma as certain.

Four mistakes inside brackets get one error, and none on another line that calls a closed bracket open or reads the
group's own lines as statements (#8829): an option behind a comma that its command does not have, a value missing before
a comma or a closer, a closer that is missing, and one of another kind. The same second reading leaves the option out,
reads a stand-in for the value, or puts the closer in. The parser's own error stays where it names the mistake, and a
closer that no error names there gets one with the bracket and its line, and the rule with an example: where it belongs,
the parser cannot tell, since in `{ a: [1, 2[0] }` it may stand before the `[0]` too. Nor can it tell whether a `}` was
typed for a closer or ends a block or an object behind a closer that is missing, so the error at that `}` says both
(#9065). No line is shown for these. These keep the errors they had: a closer too many; several closers missing at one
place; a value missing together with its closer; a bracket without its closer with more of it on a line below, since that
line may be a statement; and a name that a compact ask leaves to a group without names.

Beyond these, a brace that is wrong in the data of an entry can move the end of its enum (#9514). The parser moves it
back only where one change of a token at the first error gives the enum its entries back and leaves the errors outside it
as they are (`enumSlips`, `src/parser/slips.ts`). A whole statement behind the enum wins where both readings are right.
What may be a statement or an entry, an error above it, and several mistakes can leave the ordinary errors and lose
entries.

What is missing at the end of a line or of the file, such as a closer or the time of a `wait`, is told behind the last
token before a comment there, so that it does something where a creator puts it (#9089).

A block's `{` that is lost, or a second one directly behind it, gets one error at its place where the same reading
recovers it (#1147), with the rule and an example. A `{` is missing at the end of a head that a block has to follow, such
as an `if`, a `case` or a `showPermanentButton`; at the end of the line above a property of a speaker or above a cue; and
behind a cue's position or `finish`. Where that is the file's one error, a compile that someone asks for names the edit
instead: the `{` that is missing at the mark, or the one there that is too many. So it does for a `}` that is certainly
missing before an `else`, a clause of a `switch` or a cue that starts its line. It names an edit only where the project
compiles with exactly that one, as the parser cannot tell which blocks were meant, and another mistake can hide behind
the first (#9088).

On the line of such a head a `(` or `[`, outside other brackets, that is read as a call or an index though a
space stands before it may start the first command instead: `if late (clock).stop()` reads as
`if names [0].startsWith("a")` does. The error then stands behind both and says in words that the `{` belongs before the
first command (#9090).

On that line a `[` that stands apart can also start a list with which the parser cannot go on, as in
`if late [first, second][0].stop()` or behind a `timer` or a sound, which may stand without a block. A file with a `[`
apart behind a value or a type is read once more, after all other repairs and that of the first cue below, unless it has
no error left or a single one that a repair tells, wherever in the file that `[` stands. A `{` is then one more repair:
before the `[` apart that the error stands in, or else before the last one above it. This reading runs from the
statement above the first error to the last statement with one, and on while a bracket of the file as written is open
(#9454). That answer stands only where it tells fewer errors, or as many where the ordinary reading repaired nothing. It
replaces the errors and the proposed edit, and keeps the ordinary program, with which the other files are checked. So
where that program misses a declaration that the `{` would restore, another file can still report the name as unknown,
and the edit is not named. A call or an index with a space before it, earlier on the line and closed before an `else`
there, can also leave the error at the right place in general words (#9130).

A `}` behind such a head on its line can end an empty block that lacks its `{`, as in `case 1 }`, be typed for the `{`, or
be one too many before it (#9054). It can also end the block above. The file is read up to four times: with each such `}`
as whichever of the first three lets the parser read furthest there, with every one as the first, with every one as the
second, and with every one as the end of the block above. The reading that tells the fewest errors stands, and one that
tells a single error ends the search. Where the file is read with a `{` before a list, that is done anew. The head's
error names no edit, since no reading shows which one is meant: it gives the rule and an example of an empty block and
of one with a command. It also tells a single `{` behind that `}`, which is no second one in the creator's file.

Of two repairs that leave as many errors beside another mistake, of which one puts in or leaves out a brace of a block,
the one that explains more of them stands (#9053).

These keep the errors they had: a block that lacks its `}` too, since nobody can tell where it ends; a `timer` or a sound
with statements below it, which is complete without a block, so that the `}` may be the one too many; an `else` without it
above an `if`, which reads as an `else if`; and a `{` elsewhere, such as behind a complete statement. A block is what the
parser reads as one: in `if {{ a: 1 }.a == 1 {`, which was meant as an object, the second `{` is told as one too many.

Without its `{` a cue can read as a right command of the creator: `at (1 s)` calls a function `at` (V30 §38), and
`at [0].stop()` uses a variable. Where the first cue of a play block may be one, `src/parser/first-cue.ts` tells it only on
this proof (#9055): the file has one `}` too many; with one `{` put in, the block holds this cue, up to the `}` that
seemed to end the block, and then the next one; the statement around it has no error of the parser left; and every other
error of the parser stays as it was. That proves that a cue is possible, not that it is meant, nor where the `{`
belongs: in `at (1 s) (clock).stop()` all of it reads as the position, and `at (n + 1) s{clock.stop()` without its `{`
reads `sclock`. So the one error stands at the word of the cue, holds for both readings, and gives a general example.
The script keeps the reading it had.

These keep the errors they had (#9087): a second mistake of the parser in the same statement, or one elsewhere whose
error does not come back word for word when the file is read again, as for a lost comma or in the header; an error of the
first reading above the cue in the same statement, even if the `{` put in clears it; a text that is not closed, or a
statement word with a capital, anywhere in the file; a position that ends right before a `}`; after a position, a first
command on the cue's line that assigns to what reads as the position; a later cue; a call with no cue below it; several
`}` too many; and a block that is not the first play block of the file that starts with the word of a cue and has a cue
behind its `}`, also where that first one has every `{`. The reading above tells a later cue, also before a list, but it
can keep its old errors when the parser takes two or more following statements for ordinary commands mixed with cues. A
continued list can count if the parser starts a separate statement there.

A `{` on a line of its own may start an object or a block. After an error the parser may have read a block as an object,
so the file is read once more with such a `{` as that of a block (#9049). That reading stands only where it tells fewer
errors. An error goes only at the places that `src/parser/taken-away.ts` lists, and at a closer only where that closes the
same bracket in both readings (#9088). What the first reading says of an error that it repairs stays where the second one
only tells that error. Another mistake that stands at such a place can still look like a consequence. A mistake in a head
keeps the errors it had where reading the block as an object hid an error of the block's first line.

Only a compile that someone asks for proves what these hints say to write, since the second compile can take many times
as long as the first, which checks no types while a file does not parse. `languageDiagnostics` and
`languageProjectOverview`, which an editor calls while the creator types, show the general sentences (#9041). A project
is not compiled again either where the names of another file with an error keep one beside the repaired file.

Once the name check reports a variable's protected name (`TSV001`), it skips the unknown-variable error and the error for
a built-in used as a value (`TSV028`) on reads that can see that refusal, including reads through properties and indexes
(#7815). These can include earlier function and handler bodies, which are checked later. A refusal stays in its scope and
its file, even for a global. The declarations of globals and speakers, a call of a name in parentheses, and the engine's
own checks keep their errors. What else is wrong with such a read is told once the variable has another name.

A use out of reach of a variable that its file declares once gets the line of that declaration and why the use does not
know the variable, without advice to move the declaration: outside its block, one variable would stand where each run of
the block had its own. Where several declarations can be meant, for a protected name and in the defaults of a
parameter's own function, the message names no line. A declaration that takes a name in use gets the line of what has
the name there, which a host's global and a media block's own handle do not have. A `let` without a type is told to
leave out `let` where a variable that can change has the name, a parameter and a loop's variable included (#8114).

Classify literals and variable or property paths from syntax. A fix uses its subject directly in a code example only for
a stable path. For a random selection, call, or computed index, advise keeping the value in a new variable, otherwise
use words alone. Such advice stands as it is only where the statement evaluates the value once, whenever it runs,
nothing it evaluates earlier changes anything, and a value that itself draws or changes something is the first thing it
evaluates; elsewhere, a null gets the fallback alone, which stays in its place, where there is one, and any other check
says that the variable gets its value only when the script gets to it. No new variable is advised for a value read
through a message's own `speaker`, which no other line has. A `for` loop's warning of a wrong type advises a test that
rules that type out only where every type of the value is known and the rest are ones the loop goes through. A list's
`add` is advised only for a `+=` of a literal or a stable path: any other read of the list would see the add, and a call
may change the list first. A cause that says how a place changes stands only for a variable, a property or an element,
never for a value made where it stands, such as a call's (#8079). Removing an unsafe example keeps the advice. A join
example uses only the non-text operand's own text, and a suggested first showable property is a plain value. A fixed
example of a comparison is true for some values and false for others (#8079). A method call is not described as an
assignment, a speaker's method call gets the no-methods advice without a property cause, and a literal condition gets
`Compare it instead.` (2026-10-28, #1213).

Every code suggestion, including a type inside prose, uses the same validity rule: prove operand or receiver types,
accepted result types, grouping, reads, and presence at the suggested position, accounting for severity and any divisor
it reaches. An unproved fact gives words. Presence proofs cover a closed set of expression forms and every operand they
evaluate, proved non-null at every depth (2026-10-28, #1296).

The proof covers a fallback the fix introduces and an absence the diagnostic reports; a diagnosed missing key or
property gives words. A fallback the fix writes is words where the value divides at the diagnostic's site, including
through a calculation or member receiver, or is itself the bound of a range that a number is drawn from. A function
argument's requirement is proved even for an unannotated parameter.
Values the script already computes and the fix only names correctly keep the script's runtime behavior, as does a stored
value divided on a later line (2026-10-28, #1296).

A message names the cause the checker already has, and its words never change the work the analysis is charged for
(#8079). A value that may be null and is never true or false is compared with null, not given a fallback, as a condition,
beside `and` and after `not`; beside `or` it may be meant as the value itself, so the message still names `otherwise`. A
null that a method gave which changes its list names that call, where the message can quote it and no other diagnostic
touches the call, which may then be refused; one stored in a variable, only where the variable has at most one store
after its start value and that store is the last in the source, which proves that no other brought it. Options of two
types that stand in a form field itself are not told to declare a type. A property read from outside data says that its
type is open too, where no other warning touches the read. Two warnings do not count here, nor against code that a fix
quotes, since what they warn about compiles the same where the fix quotes it: the one of a written range that nothing
reads in place, and the one of a possible null at a range's end or as a `load`'s key (#8821).

After an error, or when a form adds a read at a new site or evaluates a receiver again, presence is proved or the advice
is words. A warning's form that only wraps the diagnosed read at the same site may keep that read's runtime behavior
(2026-10-28, #1296).

A message shows only what changes of a declaration, as `': integer | string'` before its `=`, `'= 5'`, or a speaker's
field: a name may have a lasting ID behind it (V30 §14), and a whole line to copy would drop it. A whole declaration
stands only in the creator's own line, mended elsewhere than at the name and its ID, or as a line to add before another,
which the message says. A guard form gives the complete
guarded statement. For a whole number or a truth value stored in a text variable or parameter, the message shows the
text form in place where it can, and teaches the written union (V30 §12) by the type alone, since every other use of the
variable and every call decide whether its own declaration takes one.

A load whose own `default: null` does not fit its place's written type is told that type with null, or a default of the
type; the default alone where another load of the key has a default other than null, since that load may declare the key
without null; and what gives the null, without advice, where no default is sure to compile there either. Neither a check
nor `otherwise` is advised: beside most loads each leaves `default: null` without the declared type it needs.

Text beside a number, a date or a time names another ask alone only where the operand is an `askText` or an
`askPassword` itself, whose hash no conversion reads. A conversion of text whose value the message does not know is
shown with `default:`, since that text may not convert. Text in an ask's question is no answer: nothing advises to
convert it, and at most the parentheses that end the ask before the operator are named (#8114).

A start value takes no `let`, no test and no call, and in a speaker's block no written type, so advice for one must work
without them. The warning of a literal's outside value sends that value to the story, behind a test of its type, and the
runtime sends a rounding or a conversion there and names `otherwise` for null. The story cannot assign a constant, so
what is sent there comes with the change of `global const` to `global`: from the runtime at every global as a condition,
since the plan does not say which one is a constant (#8504).

A kept value uses `value`, else the first free `value2`, `value3`, and so on, and a value kept with the type its literal
holds uses `checked` the same way. Avoid identifier spellings across every project file, before or after the use,
including functions, parameters, paired names, identifiers within text or property expressions, host globals, and
built-ins; property names alone do not reserve the name (2026-11-04, #1715).

When an assignment types an object's property but checks the value the object comes from, TSV041's advice names the
property and where the narrowest expression owning it gets its value, in words. Advise giving the property its type in a
`load` default only when that type excludes null and the origin is proved: the load is bound once, the property path is
plain with no other definition at any prefix, and the receiver's category is proved (2026-10-30, #1488). For a property
below a collection that a `load` or `fromJson` default leaves empty, as `names` in `{ names: [] }`, give no advice: it
would ask for an element the creator never meant (2026-12-23, #6048). For a property
below a partly external value, this advice precedes the generic whole-value test, except that a declared place without a
type test keeps its existing advice. Find the owning expression through object literals, selected list elements, and
either `otherwise` operand. Where the value's destination is unknown or outside the checked place's path, keep the
value's own check (2026-11-05, #1730).

For a checked element below the stored value through collections, advise testing the value's whole receiving type,
following the root's written annotation to the stored value and retaining every optional layer. An unproved layer,
including a written copy or property path, gives words and keeps its own check. Do not offer a null fallback for the
whole value, and use the property advice for a property step (2026-11-05, #1764). A load or a `fromJson` given whole to a
variable without a type is read by the type written there, so the advice is that type on the declaration, and not the
check of each element (#8849). That line must compile and clear the warning: no key loaded into the variable is loaded
elsewhere or has another value saved under it, the variable is given nothing that the type may not take, and no store
into it is an error. A collection below the variable, which may be null, and objects keep the check. From then on the
value is checked as a list of the script's own is, so a later line that mixes its elements with another type gets the
error that the unknown type hid (the lead, 2026-12-25, #8849).

A mixed-list error describes each element with its own type, retaining the earliest element's nullability below the
element and the `?` of every intermediate collection layer on each side. At a value's own level, describe nullability at
its occurrence, including narrowing. For `otherwise`, use the narrowed operand and include the fallback's null only
where the operand may be null. Below that level, a written copy follows its source expression, another read or call
result follows its place's accepted type, and other forms follow the values they hold. A join follows only its accepted
operands (2026-10-28–11-06, #1213, #1764, #1789).

The later element keeps its own types and adds null only where its leaf may hold it under the same rule. A narrowed
copy's own level holds no null, while a typed host value may unless guarded (2026-11-06, #1819). A join describes each
operand's leaf null from the types established for that occurrence, while compatibility uses the receiving type. A
join-held binding retains its written nullability (2026-11-07, #1899).

Each side names its own nested collections as lists, dicts, or sets. For dict descriptions, follow an `otherwise`
operand only where it may hold a value at every depth, and its fallback where the operand may be null. Treat `get`,
`load`, and parse defaults as their own values, and describe dict layers below a value's own level from the values its
contract admits. These descriptions do not change which values are accepted or which runtime checks run (2026-11-06–08,
#1814, #2017).

## Sites and marks

A member read marks the whole access, including its receiver. An operator marks its offending operand, or the operation
once if there is no offending operand. An obligation uses its diagnostic's site (the lead, 2026-10-26).

An external-data boundary sits at the ingress expression, including inside a literal, with the destination's target and
contract. A record literal's one record-level boundary uses the first evaluated ingress cell. A definite non-fitting
contribution inside nested literals marks the innermost offending expression recursively (the lead, 2026-10-24).

For named external data in a nested literal cell, a selection, `otherwise`, `get`, or copy method has no offending
operand: the destination's check marks the operation once, at the assigned value's span. Concatenation or removal marks
the named read that brought the type. Inline host data in an `otherwise` fallback or `get` default likewise uses the
assigned value's span, while typed `load` or `fromJson` defaults keep the call's site. When host-member and own-read or
named data combine, the destination's check uses the assigned value's span for the merged place, while the member's own
root-place check stays at the member read (the lead, 2026-10-26).

For `askChoice` with an inline external option, the boundary and a written destination's warning and copy check sit at
that option's expression. With no destination assignment, the boundary sits at the consumer's operand against `unknown`.
For options held in a variable, the boundary stays at that variable's assignment, targeting its element, and the
destination's warning and check stay at the answer. The choice result adds no ingress of its own, and literal-only
options add no boundary (the lead, 2026-10-24).

Past a bound of [Resource limits](RESOURCE-LIMITS.md#coarse-type-core-bounds) the analysis is refused with `TSC012`,
and none of these diagnostics is published.

## Owners

- **lexer** (`src/lexer.ts`): the characters of the source.
- **parser** (`src/parser.ts` and `src/parser/`): the structure of the source, with the file header
  (`src/script-header.ts`) and the check that number and duration literals are finite.
- **name pass** (`src/semantic.ts` and `src/semantic/`): names, scopes, placement, and what the structure of a command
  allows.
- **type checker** (the coarse core, `src/type-inference/core/`): types and values.
- **compiler** (`src/compiler.ts`): the project's file paths and images, the files the host could not load, waits
  written in days or weeks, the right sides of `and` and `or` that the player sees or answers, the check of the compiled
  plan, and the host's call stack.
- **lowering** (`src/compiler/`): the instruction plan.
- **plan analysis** (`src/reachability.ts`, `src/reachability-warnings.ts`, `src/block-runs.ts`, `src/speaker-flow.ts`): which code can run
  and how files and the session end, and which speaker properties a read can find, on the compiled plan.
- **plan validation** (`src/plan/`): the shape of an instruction plan, also one that a checkpoint brings.
- **runtime** and **checkpoint**: see [`runtime/`](runtime/README.md).

## Lexer (TSL)

| Code | Title | Severity | Owner |
| --- | --- | --- | --- |
| `TSL001` | Invalid character | error | lexer |
| `TSL002` | Unknown escape sequence | error | lexer |
| `TSL003` | Unterminated string | error | lexer |
| `TSL004` | Unterminated block string | error | lexer |
| `TSL005` | Unterminated interpolation | error | lexer |
| `TSL006` | Invalid number | error | lexer |
| `TSL007` | Unterminated block comment | error | lexer |
| `TSL008` | Newline inside a single-line string | error | lexer |
| `TSL009` | Unterminated regex | error | lexer |

A script that compiles is read by the rules of the language alone. In one that does not, a word that starts a statement
(`STATEMENT_WORDS`, `src/language-facts.ts`), and `else`, `case` and `default`, may have a capital first letter, as a
phone gives the first word of a line. The script is then read once more with the small word, and one error says how
TeaseScript writes its own word, which is true also where the script has the other as a name. Such a word stays a name
where a statement reads with it as a name, as `Say("Hello")` does, and where the parser met its declaration, since the
answer it had can mention the parentheses of a call; the parser may not reach every declaration in such a script. At the
start of a statement it also stays one where the rest of its line does not fit the small word, as in `Wait for me`,
unless a block of statements opens behind it, as in `If x = 3 {`, and the parser skips nothing before that block, as it
does in `Function f(= 2) {`. The answer of the readings before stays whole where this one finds another regex, as in
`If true { say prose /a+/ }`.

A script that does not compile and may miss a quote is also read with each text without its closing quote ended at its
line (`src/lexer-open-text.ts`), which usually leaves the lines below readable. What the script hears of its quotes:

- `TSL003` at the quote that opens the text. A bracket, a comma, the `{` of a block, or a comment that the text swallowed
  at the end of its line counts for what stands around the text. A `//` right behind a word or a colon, as in an address,
  and a `/*` without its `*/` on the line, as in `images/*.jpg`, stay in the text, so a comment of several lines that
  begins there is read as code.
- `TSL003` at a quote that opens no text, as the last one of `say "Hello""` and `say Stand up"`. The quote is skipped.
- `TSL005` at a `${` that has no `}` on its line, or whose value lacks a quote. A text that stands apart from the value
  before it, as in `${name "x"}`, is read as a text, unless it begins with a sign that may follow a text, as in
  `${name " + "}`; the operator missing before it is the parser's to report.
- `TSL008` at the first line break of a text that was meant to go on below it. That takes evidence: its closing quote
  stands where no text can begin, and no line on the way starts a statement or assigns.
- `TSL001` at the first quote of a text between single or curly quotes, which is read as a text.

Some scripts allow two readings, and get the more likely one. A line of a text over several lines that begins with a
command or with quoted speech counts as a line of the script, two values side by side in a `${…}` as a missing quote or
operator, and punctuation at the end of a text without its quote as that of the code around it. Between curly double
quotes a straight one before a comma or a closing bracket ends the text, and between single quotes the apostrophe of
`dogs' bowls` does. A `"""` without its end still runs to the end of the file.

## Parser (TSP)

| Code | Title | Severity | Owner |
| --- | --- | --- | --- |
| `TSP001` | Expected a statement | error | parser |
| `TSP002` | Expected the end of the statement | error | parser |
| `TSP003` | Expected a speaker name after `speaker` | error | parser |
| `TSP004` | Expected a property, option, or key name | error | parser |
| `TSP005` | Expected `:` | error | parser |
| `TSP006` | Expected a string | error | parser |
| `TSP007` | Expected `}` | error | parser |
| `TSP008` | Expected an expression in `${...}` | error | parser |
| `TSP009` | Unsupported string or interpolation content | error | parser |
| `TSP010` | Expected a property name after `.` | error | parser |
| `TSP011` | Expected the end of a speaker property | error | parser |
| `TSP012` | Expected an expression | error | parser |
| `TSP013` | Expected a name | error | parser |
| `TSP014` | Expected `=` | error | parser |
| `TSP015` | Invalid assignment target | error | parser |
| `TSP016` | Expression that is not a statement | error | parser |
| `TSP017` | Expected a bracket, parenthesis, or separator | error | parser |
| `TSP018` | Expected a block | error | parser |
| `TSP019` | Positional argument after a named one | error | parser |
| `TSP020` | Chained comparison | error | parser |
| `TSP021` | Invalid type | error | parser |
| `TSP022` | Chained range | error | parser |
| `TSP023` | Expected `in` | error | parser |
| `TSP024` | Expected a function name | error | parser |
| `TSP025` | Expected a parameter | error | parser |
| `TSP026` | Empty parameter parentheses | error | parser |
| `TSP028` | Expected interaction text or an option value | error | parser |
| `TSP029` | Expected a speaker after `as` | error | parser |
| `TSP030` | Expected a choice option | error | parser |
| `TSP031` | Expected `,` after a choice option | error | parser |
| `TSP032` | Unsupported interaction form | error | parser |
| `TSP033` | Misplaced or invalid unit | error | parser |
| `TSP034` | Invalid timer form | error | parser |
| `TSP035` | Invalid media or permanent button form | error | parser |
| `TSP036` | Expected a storage key | error | parser |
| `TSP037` | Form from another language | error | lexer, parser, name pass |
| `TSP038` | Invalid switch form | error | parser |
| `TSP039` | Expected a label name or file path | error | parser |
| `TSP040` | Invalid load form | error | parser |
| `TSP041` | Unclear `otherwise` without parentheses | error | parser |

## File header (TSH)

The parser reads a file's header ([V30 file header](specifications/accepted-syntaxes-v30.md#file-header)); the name pass,
which knows the file's path, judges the version in it. Of the parser's header errors that start on one line only the
first is told; the lexer tells its own beside it. In a list of `tags:` or `keywords:` reading goes on at the comma behind a
wrong entry, on its line or below, where a comma inside brackets or a text does not count (#9577). A line that begins a
field ends the list before that, also inside brackets.

| Code | Title | Severity | Owner |
| --- | --- | --- | --- |
| `TSH001` | Header without a closing line | error | parser |
| `TSH002` | Misplaced header | error | parser |
| `TSH003` | Expected a header field | error | parser |
| `TSH004` | Unknown header field | error | parser |
| `TSH005` | Repeated header field | error | parser |
| `TSH006` | Expected text | error | parser |
| `TSH007` | Interpolation in a header | error | parser |
| `TSH008` | Expected a tag | error | parser |
| `TSH009` | Invalid tag name | error | parser |
| `TSH010` | Invalid tag value | error | parser |
| `TSH011` | Repeated tag | warning | parser |
| `TSH012` | Tag with two different numbers, now `TST004` | error | parser |
| `TSH013` | Empty keyword | error | parser |
| `TSH014` | Repeated keyword | warning | parser |
| `TSH015` | Expected the end of the line | error | parser |
| `TSH016` | Expected a value | error | parser |
| `TSH017` | Invalid version | error | name pass |
| `TSH018` | Version outside `main.tease` | error | name pass |
| `TSH019` | Tag with the name of a header field | warning | parser |

## Names, types, and values (TSV)

| Code | Title | Severity | Owner |
| --- | --- | --- | --- |
| `TSV001` | Protected name, or name already in use | error | parser, name pass |
| `TSV002` | Unknown variable | error | name pass |
| `TSV003` | Assignment to an unknown variable | error | name pass |
| `TSV004` | Write to a read-only name or into a constant | error or warning | name pass, type checker, runtime |
| `TSV005` | Unknown speaker | error | name pass |
| `TSV007` | Duplicate property or key | error | name pass, type checker |
| `TSV008` | `break` or `continue` outside a loop | error | name pass |
| `TSV009` | Chained range | error | name pass |
| `TSV010` | Invalid range bound or empty range | error or warning | type checker |
| `TSV011` | Invalid wait, timer, repeat count, pacing, or timeout | error or warning | type checker |
| `TSV012` | Invalid `for` loop source | error or warning | type checker |
| `TSV013` | Duplicate function | error | name pass |
| `TSV014` | Duplicate parameter | error | name pass |
| `TSV015` | Required parameter after a default | error | name pass |
| `TSV016` | Nested function | error | name pass |
| `TSV017` | `return` outside a function | error | name pass |
| `TSV018` | Unknown function | error | name pass |
| `TSV019` | Call of a value that is not a function | error | name pass |
| `TSV020` | Wrong number or form of arguments | error | name pass, type checker |
| `TSV022` | Unknown named argument | error | name pass, type checker |
| `TSV023` | Argument given twice | error | name pass |
| `TSV024` | Missing argument | error | name pass |
| `TSV025` | Default that uses a later parameter | error | name pass |
| `TSV026` | Assignment to a function | error | name pass |
| `TSV028` | Function, built-in or enum used as a value | error | name pass |
| `TSV029` | Invalid choice or button | error | type checker |
| `TSV032` | Blocking command in a parameter default | error | name pass |
| `TSV033` | Invalid timer or handler return | error | name pass |
| `TSV034` | Invalid timer handle member | error | type checker, runtime |
| `TSV035` | Duration combined with a number | error | type checker |
| `TSV036` | Invalid media file, option, or cue | error | type checker |
| `TSV037` | Invalid media handle member | error | type checker, runtime |
| `TSV038` | Invalid storage key | error | type checker |
| `TSV039` | Invalid prefill | error or warning | type checker |
| `TSV040` | List where text is shown | error | type checker |
| `TSV041` | Type mismatch | error or warning | type checker, runtime |
| `TSV042` | Value that cannot be shown | error or warning | type checker, runtime |
| `TSV043` | Unsupported operand, method, or property | error or warning | type checker, plan analysis, runtime |
| `TSV044` | Mixed types | error | type checker |
| `TSV045` | Negative list index | error | type checker, runtime |
| `TSV046` | Test with a constant result, or range without numbers | warning | type checker |
| `TSV047` | Invalid `case` value | error | name pass |
| `TSV048` | Repeated or overlapping `case` | error | name pass |
| `TSV049` | `case` that can never match | error | type checker |
| `TSV050` | Known values without a finite result | error | type checker |
| `TSV051` | Invalid label | error | name pass |
| `TSV052` | File end without `exit` or `end` | warning | plan analysis |
| `TSV053` | Script that never reaches `exit` | warning | plan analysis |
| `TSV054` | Variable that a `goto` may leave without a value | error | name pass |
| `TSV055` | Invalid start value | error | name pass, type checker |
| `TSV056` | Global function that uses names of its file | error | name pass |
| `TSV057` | Invalid file target | error | name pass, plan analysis |
| `TSV058` | Loop with no way out | warning | plan analysis |
| `TSV059` | Invalid camera view member | error or warning | type checker, runtime |
| `TSV061` | Wait or timer written in days or weeks | warning | compiler |
| `TSV062` | Fallback that is never used | warning | type checker |
| `TSV063` | `speaker` without a speaker | error | name pass |
| `TSV064` | Invalid regex | error | name pass, type checker |
| `TSV065` | Code that never runs | warning | plan analysis |
| `TSV066` | `exit` that never runs | warning | plan analysis |
| `TSV067` | Change of a copy that no variable holds | error | type checker |
| `TSV068` | Invalid timer display | error | type checker |
| `TSV069` | Blocking media handle, `finish` twice, or `priorityInterrupt: true` without a block | error | name pass |
| `TSV070` | `end` with no call to return to | error | plan analysis |
| `TSV071` | `end` that may have no call to return to | warning | plan analysis |
| `TSV072` | `call` of the running file | error | plan analysis |
| `TSV073` | `call` that may start the running file | warning | plan analysis |
| `TSV074` | `goto` that may lead to a file of declarations only | warning | plan analysis |
| `TSV075` | Union with a whole list, set, or dict beside an object or program-control type | error | type checker |
| `TSV076` | Script too large to check completely before it plays, now `TSC012` | warning or info | type checker |
| `TSV077` | Right side of `and` or `or` that the player sees or answers | warning | compiler |
| `TSV078` | Value the compiler cannot check here yet, checked when the script runs | warning | type checker |
| `TSV081` | Name that no line of the script fills in | warning or info | type checker |
| `TSV082` | Scene that is not there yet | warning | name pass |
| `TSV083` | Signs behind `~` that are no lasting ID | error | name pass |
| `TSV084` | One lasting ID on two things | error | name pass, compiler |
| `TSV085` | Unknown enum entry | error | name pass |
| `TSV086` | Enum data that is not fixed | error | name pass |
| `TSV087` | Storage key that the language keeps | error | name pass |
| `TSV093` | Lasting ID where nothing is made that has one | error | name pass |

## Tags (TST)

| Code | Title | Severity | Owner |
| --- | --- | --- | --- |
| `TST001` | Invalid tag query | error | parser, compiler |
| `TST002` | Tag query that matches nothing | warning | type checker |
| `TST003` | Image keywords that are not tags | warning | compiler |
| `TST004` | Tag with two different numbers | error | parser, compiler, type checker |
| `TST005` | Invalid tag | error | type checker |
| `TST006` | Invalid `from:` of a tag query | error | type checker |
| `TST007` | Image tags that could not be read | warning | compiler |
| `TST008` | Two lasting IDs on tags of one name | error | name pass, compiler |
| `TST009` | One lasting ID on tags of two names | warning | name pass, compiler |
| `TST010` | Lasting ID of a tag in an ordinary text | warning | compiler |

## Compiler (TSC)

| Code | Title | Severity | Owner |
| --- | --- | --- | --- |
| `TSC001` | Literal that is not finite | error | parser |
| `TSC002` | Malformed instruction plan | error | plan validation |
| `TSC003` | Lowering failure | error | lowering |
| `TSC006` | Compiled plan rejected by plan validation | error | compiler |
| `TSC007` | Host call stack exhausted | error | compiler |
| `TSC008` | Invalid presentation option or markup colour | error | type checker |
| `TSC009` | Invalid or repeated package path | error | compiler |
| `TSC010` | Unsupported instruction plan format or revision | error | plan validation |
| `TSC011` | Package file that could not be loaded | error or warning | name pass, compiler |
| `TSC012` | Script too costly to analyse | error | compiler |
| `TSC013` | Script nested too deeply to play | error | compiler |
| `TSC014` | Code the type checker does not cover yet | error or warning | type checker, compiler |

## Codes with more than one owner

A shared code is one problem that each owner finds in another place and reports with the same text. Where an entry below
gives the runtime the same text, that is the compile-time error's message text, except for details that depend on the
source as written or on static types, which the runtime does not have, such as the unit the compiler suggests for a
number. Every other runtime check uses a `TSR` code of [Runtime error codes](runtime/ERRORS.md), also where the
compiler checks the same rule, such as `TSR058` for a value that does not fit its receiving place and `TSR024` for a
list index that is not a whole number. Two problems need a code each.

- `TSP037`
  - lexer: a symbol of another language that is no token, as `;`, with the text of `FOREIGN_FORMS`
  - parser: the same rule with the same text for a symbol that is a token, such as `&&`, a word that starts a statement, such as `var`, and a loop head in parentheses, each where the source fails without it
  - name pass: the same rule with the same text for a name that no declaration takes, such as `None` or `print(...)`
- `TSV001`
  - parser: a declaration whose name is a keyword or another protected name, where it reads the name
  - name pass: the same rule with the same text (`protectedNameMessage`) where it finds such a declaration, and a name that is already in use
- `TSV004`
  - name pass: a store to a name that cannot be assigned, a constant's included, and a change of the player profile
  - type checker: a write into a constant's data (`constantWriteMessage`), and a warning where the value may be a speaker or a handle instead (`constantWriteWarning`)
  - runtime: the same rule with the same text for a write of which only the run tells what it reaches
- `TSV007`
  - name pass: a property name that a speaker declaration or an object literal gives twice, or an entry that an enum does (`duplicateEntryMessage`)
  - type checker: the same rule with the same text for a key whose text a dict literal writes twice; a key from a variable is not compared
- `TSV020`
  - name pass: calls of the script's functions and of the commands it knows by name, such as `load` without `default:`, `askImage`, `showPopup`, `exportText`, and `takePhoto`, with the messages of `argument-rules.ts`
  - type checker: the same rules with the same texts for method calls, `script(...)`, the functions of the current date and time, and the other built-ins
- `TSV022`
  - name pass: calls of the script's functions and of the commands it knows by name (`unknownNamedArgumentMessage`)
  - type checker: the same rule with the same text for method calls, `script(...)`, and the other built-ins
- `TSV034`, `TSV037`
  - type checker: a member that a timer handle or media handle does not have, a property it cannot assign, and a value outside a property's domain (`handle-members.ts`)
  - runtime: the same rules with the same texts for a property it cannot assign and a value outside a property's domain, where the handle is not known when the script is compiled
- `TSV059`
  - type checker: a member that a camera view does not have, a property it cannot assign, and every value but `"window"` and `"stage"` for its placement, of another type too (`handle-members.ts`)
  - runtime: the same rules with the same texts for a property it cannot assign and a placement, where the compiler does not know the camera view or the value
- `TSV041`
  - type checker: every value that does not fit its place, among them a handle property of another type (`assignedTypeMessage`), but for a camera view's placement (`TSV059`)
  - runtime: the same rule with the same text for a handle property, where the handle is not known when the script is compiled
- `TSV042`
  - type checker: every value that text cannot show, among them in `${...}` and `join()` (`shown-text-rules.ts`)
  - runtime: the same rules with the same texts for `${...}` and `join()` of a value whose type the compiler does not know
- `TSV043`
  - type checker: every operation that its operands do not support, among them a speaker property that no declaration or assignment gives a speaker the read may reach (`missingSpeakerPropertyMessage`)
  - plan analysis: the same rule with the same text for a speaker property that a way to the read misses (V30 §37)
  - runtime: the same rules with the same texts for a value whose type or value the compiler does not know: a built-in's argument of another type, among them the text of `text-operand-rules.ts`, the options of `lock-rules.ts`, `toJson`, the numeric and list functions, the arguments of a text or list method, a `save` of a value that exists only in the session (`save-rules.ts`), and a property of a message handle or a permanent button that cannot be assigned
- `TSV045`
  - type checker: a list index that the compiler knows is below 0 (`negativeListIndexMessage`)
  - runtime: the same rule with the same text for an index it does not know
- `TSV055`
  - name pass: a start value that says, asks, waits, plays media, calls a function, or uses a local or a later global (`startValueMessage`)
  - type checker: the same rule with the same text for a start value that selects at random, with `random()` or a list in `${...}`, which needs the value's type
- `TSV057`
  - name pass: a file target that names no file the `goto` or `call` can start, but for the path of a file that is not there yet (`TSV082`); among them a `goto` to a file of declarations only, by its path or a `script(...)` of its path written out (`declarationsOnlyMessage`)
  - plan analysis: the same rule with the same text for a computed `goto`, such as `goto (next)`, when the references it may hold can name only one file and it holds declarations only, and with a text of its own when they can name several and all hold declarations only
- `TSV064`
  - name pass: a regex literal whose flags or pattern do not compile, among them one over the size limits
  - type checker: a regex literal that compiles, but with which every search of a text would stop at its start (`regex.nfa-nesting` in [Resource limits](RESOURCE-LIMITS.md))
- `TSV084`
  - name pass: a name in a script whose ID another name has too, or a file or folder of the package
  - compiler: each file and folder of the package whose ID another file or folder has too
- `TST001`
  - parser: a tag query that does not read as one, among them a tag name in it with another sign
  - compiler: the same rule with the same text for a tag name in a list of `all:`, `none:` or `any:`, and for a number there how a query compares one
- `TST004`
  - parser: a tag that a file header gives two different numbers (`conflictingTagMessage`)
  - compiler: the same rule with the same text, naming the image, for the keywords of an image
  - type checker: the same rule with the same text for the written tags of `takePhoto(tags: [...])`
- `TST008`
  - name pass: a tag in a script whose name has another ID before it, in a script or a picture
  - compiler: the same rule with the same text, naming both pictures, for the keywords of an image
- `TST009`
  - name pass: a tag in a script whose ID has another name before it, in a script or a picture
  - compiler: the same rule with the same text, naming both pictures, for the keywords of an image
- `TSC011`
  - name pass: a path or glob written out that names a file the host could not load, or may name a file in a folder it could not read, as the target of a `goto` or `call`, in `script(...)`, as the `from:` of a tag query, or as the file of `showImage`, `playAudio`, or `playVideo`, with the host's reason as its text
  - compiler: the same rule with the same text for `main.tease`, where every session starts, and as a warning at each other file or folder the host could not load that no such path or glob names but code may use: a computed `goto` or `call` that can run, when a script reference may name the file, or, for a folder, any media or image file known only when the script runs, also in code that never runs. Such a `.tease` file or folder that no such code may use is `TSV065`, with the host's reason after the `TSV065` text. When errors prevent reachability analysis, each keeps `TSC011`
- `TSC014`
  - type checker: a form in code that cannot run (ADR 0021 rule 1.11) whose refusal the analysis can go past, as a warning: this refusal does not prevent a plan, and may once that code can run
  - compiler: any other form, as an error without a plan
