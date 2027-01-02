# ADR 0022: Multi-file scripts (goto and call across files, globals, and explicit endings)

**Status:** Accepted
**Decision source:** Owner decisions in issue #570 (2026-10-04); files entered only at their top, `call` of another
file, and no `fallback` (owner, 2026-10-22 and 2026-10-23); a `let` that a `goto` can skip, and no ending after a call
that always ends the session (§3.4 and §4.3; owner, 2026-12-29; #9369; not built: #7927); a scene that is missing, empty
or without an end (§4.5; owner, 2026-12-30; #9418 and #9564, which also names what of it is not built)

## Context

V30 let a package hold several `.tease` files, but connected them through `run`, which abandoned the current file and
let an engine-owned script-selection flow pick the next file when a `run` file reached `end`. That rotation was
invisible in the source, and V30 had no variables shared between files. Imported legacy scripts need explicit jumps,
calls, and shared state between files.

## Decision

### 1. Project

1. A package is one project of `.tease` files. Its fixed entry file is `main.tease`, and a session starts at its top.
2. Paths are relative to the package root and separate folders with `/`; a path that leaves the package is an error.
3. All files compile together before play into one plan. One snapshot and one checkpoint hold the state of all files.

### 2. Targets

```tease
goto intro                                    // label in this file
goto "punishments/strict.tease"               // another file, from its top
goto "punishments/*.tease"                    // a random file from the glob
call "corner-time/*.tease"                    // another file; returns when the file ends
goto script("rooms/${room}.tease")            // dynamic: an explicit conversion, validated at runtime
```

1. `goto` and `call` accept the same file targets, and a file is entered only at its top: a file target, a glob, a
   tagged pick, and a script reference take no label. A missing file is a warning, and the play stops there (§4.5). A
   `call` starts another file, so a `call` that can start the running file is a compile error
   where the compiler can prove it, and otherwise is checked when it runs, as where a computed target or a block, which
   runs later, hides it (V30 §29). A local `goto label` stays within its file; a function is the returning part of a
   file.
2. A glob uses `*` for any characters within one folder or file name. Globs are expanded at compile time. A glob only
   picks files that do something: the matched files that do not hold declarations only (told to the owner on 2026-10-04,
   not asked). It is a compile error only when no such file remains, which §4.5 makes a warning when #9564 builds it.
3. Each time a glob target runs, one draw from the session random generator picks the file. Restoring a checkpoint
   never draws again.
4. `script(path)` returns a script reference, of type `script`. Plain text is not a jump target. References can be
   stored in lists, dicts, and globals. A bare variable as a target is grouped: `goto (next)`. A missing file is a
   compile error when known, until #9564 builds §4.5 for it, and else stops the play. A transfer checks the reference
   when it runs. One with a lasting ID follows that ID across renames, and the transfer stops where no file has the ID;
   one without goes by its path ([ADR 0040](0040-lasting-ids-under-names.md), #9832; owner, 2026-12-30).
5. `run` is removed. There is no automatic rotation or category selection; composition logic is visible in the script.

### 3. Labels, file-local names, global functions, and speakers

1. A label stands only in a file's outer scope, not inside `if`, loops, functions, or handlers. A `goto` may appear
   anywhere, but not a bare `goto label` in a global function (rule 5).
2. Functions and labels are local to their file. Two files may use the same function or label names. A regular function
   may read its file's top-level `let`s and is callable only from its own file.
3. Top-level `let`s are not hoisted. A `goto` back to an earlier label runs the top-level `let`s after it again, which
   set their variables anew.
4. A variable of the file may be used after a label only when every way to the label has run its `let`; otherwise it is
   a compile error. When #7927 builds [ADR 0021](0021-static-types.md) rule 1.10, it is a warning on the normal setting
   and an error on strict where only some ways skip the `let` (owner, 2026-12-29). A goto has run what came before the
   statement it stands in, or before the call of its function or the start of its handler. The ways are those of the
   ending check (§4.3), so a goto that cannot run is no way. Whether code can run is decided per statement and per
   function or handler context: a statement that can run, in the file's top level, in a function that a call which can
   run reaches, or in a block started where code can run. A call in such a statement counts, even in an operand that a
   constant `and` or `or` skips, or in a parameter default that every call supplies (the compiler's approximation, not
   the owner's). Globals and speakers are not variables of a file: they have their values from the start of the session
   (§6). ([ADR 0032](0032-speakers-as-objects.md) decision 2 has each speaker declared with `let` or `global` (#7203);
   this rule is for `global speaker`, and a `let speaker` lives as any `let`.) Other early uses, such as in a function
   called before the `let`, are runtime errors when they run; a use the compiler can prove runs before the `let` is a
   compile error.
5. A `global function` is callable from every file, without an import:

   ```tease
   // helpers.tease
   global function punish(count) { ... }
   // chapter1.tease
   punish(3)
   ```

   It may use only globals, its parameters, and its own locals, not its file's top-level `let`s, and may call only
   other global functions and built-ins. Breaking either rule is a compile error whose fix is to make the name a global
   or pass it as a parameter. Interactions, `goto`, `call`, `end`, `exit`, and recursion work in it normally. It runs in
   the file that called it, so a bare `goto label` in it, or in a block it creates, is a compile error: the part after
   the label belongs in a file of its own, which the function may `goto`, or in a function that does the work and
   returns.

6. `global speaker vera { … }`, declared anywhere in any file, is known in every file and is set up at session start under
   the rules for globals (§6). The older bare `speaker vera { … }` means the same. `speaker vera`, which sets the default
   speaker, stays an ordinary statement.
   [ADR 0032](0032-speakers-as-objects.md) decision 2 brought `global speaker`. Its decisions 2 and 3 replace the bare
   declaration and the statement that sets the default speaker when #7203 builds them; a `let speaker` lives as any
   `let`.
7. Globals, global functions, and speakers are unique across the project. A regular function, `let`, parameter, or
   host-provided global with the same name anywhere is a compile error.
   [ADR 0032](0032-speakers-as-objects.md) decision 2 has each speaker declared with `let` or `global` (#7203); this
   rule is for `global speaker`, and a `let speaker` lives as any `let`.

### 4. Endings

1. `exit` is the only normal way to finish the session, and it is always required, in `main.tease` too: the author marks
   the end of a script deliberately. A project with no reachable `exit` compiles with a warning (point 5).
2. `end` ends the current file and returns to the file that `call`ed it. There is no `fallback`: `call` covers every
   returning use, as a hub that calls its scenes, or `main.tease` that calls the whole story and then exits.
3. A reachable end of a file without `end`, `exit`, or a transfer is a warning in every file, with a friendly message
   (point 5). Branches that all end or transfer need nothing extra, and loops and recursion are fine. A file of
   declarations only (functions, global functions, speakers, enums, globals without `default:`, and labels) runs nothing on its
   own, so it needs no ending; a `goto` into such a file is a compile error.
   [ADR 0032](0032-speakers-as-objects.md) decision 2 has each speaker declared with `let` or `global` (#7203); this
   rule is for `global speaker`, and a `let speaker` lives as any `let`.
   The compiler follows the statements, with constant conditions, loops that certainly run once or never,
   `while true`, and branches that all end; a call counts as returning, also of a function that always ends the
   session, so the ending after such a call is still written out, until #7927 builds
   [ADR 0021](0021-static-types.md) rule 1.10, which asks for none there (owner, 2026-12-29).
4. Reaching `end` with no pending `call` is a runtime error. It is a compile error where the compiler can prove that the
   `end` fails whenever some code runs, also when another way reaches it through a `call`, and otherwise a warning
   (V30 §13, §30).
5. **Where the story goes next may still be open while the creator writes, and not when it is published** (owner,
   2026-12-30, 23:09Z and 23:18Z; #9564, comment 200889). A scene that is missing, a scene that is empty, and a scene
   without an end are each a warning, on normal and on strict; the story plays up to that place; and publishing is
   refused while one is left. "Ja, ik vind dat goed. Dan trekken we dat zo door. Dan is dat wel denk ik logischer en
   programmeervriendelijker dan mijn eerdere idee." (Yes, I think that is good. Then we carry it through like that. That
   is, I think, more logical and friendlier to program with than my earlier idea.) The earlier idea, of the night
   before, made a story without an end an error on strict (#7927, comment 196797).

   | What is not there yet | The play |
   | --- | --- |
   | the file that a `goto` or `call` names, or the label of a `goto` | stops there with a message that names it |
   | anything to play in the file that a `goto` names | the same |
   | `exit` at the end of the story | stops there with a message |
   | `end` in a file started with `call` | stops there with a message |
   | an `exit` that can ever be reached, as with an endless loop | goes on |

   Built: the last three rows (#9418), and the file of the first (#9564); they were compile errors. Not built: #9564 for
   the label of a `goto`, the second row, a glob without a file and a missing file in `script(...)`, which stay compile
   errors until then (point 3, §2), and publishing. For publishing, the compile lists each missing scene with every
   place that leads there and whether that place can run, by the ways the checks follow. "Can run" is said also of a
   default that every call replaces (§3.4), and of a line behind a `call` of a missing scene. Where an error keeps the
   checks from running, the list leaves it open.

   - **What it is for:** a creator who is still writing may want to see whether their code is right, and the error
     "tijdens development misschien even irritant kan zijn" (may perhaps be irritating for a moment during development).
     So too with a scene: "ik denk dat het vervelend is als je de hele bon niet meer kunt compilen. Omdat je gewoon even
     bezig bent te typen" (I think it is annoying when you cannot compile the whole thing any more, just because you are
     typing for a while). They think of a creator who first sets up how the story runs, and checks that it is right up
     to that point. That an `exit` can be reached stays crucial to them "voor een script om te werken" (for a script to
     work).
   - **On strict it is a warning too,** where their assistant had advised an error. [ADR 0021](0021-static-types.md)
     rule 1.10 has their reason, which says what strict is for.
   - **The compiler goes on finding each such place,** so that the editor can see whether such a warning is there, and
     then block the publishing.
   - **What they were told of a missing scene:** the message in the play is "Here comes `bedroom.tease`. It is not
     written yet."; the warning asks "Did you mean the file 'bedroom.tease'?" where a name comes close, since a typing
     mistake is now only a warning as well; and a misspelled function or variable stays an error.
   - **A `call` of an empty file** goes past it, as today. They were told so before the empty scene came under the rule;
     whether such a file gets the warning and holds up publishing was not asked.
   - **Not in what they agreed to that evening,** and read into the rule by their assistant and the compiler
     coordinator: that the last row, put to them on 2026-12-30 at 01:51 as a warning and an error on strict, follows the
     evening's change to a warning on strict, and that it holds up publishing (proposed to them at 01:35, then left
     open), so that a Tease that is endless on purpose could not be published; a pattern that no file fits, a known
     `script("…")` (§2.4), a file of declarations only, and a tagged jump that no file can match, with its `from:`. A
     path that leaves the package stays an error, since no new file makes it right.
   - **For the Writer's Den, an idea of theirs, to be worked out by then:** you choose a scene from a list, and where it
     is not there, a plus makes it. The empty page and the reference to it are then made at the same moment, so that
     their IDs match ([ADR 0040](0040-lasting-ids-under-names.md)). Whoever removes a page that something still refers
     to gets the warning, and cannot publish.
   - **A missing `end` does not go back by itself,** as they were told: the creator may have meant `exit`, and the story
     would then play in another way than they think.
   - **One text for a file that lacks its ending, which leaves the choice to the creator** (a missing `exit` or `end`;
     owner, 2026-12-30; comment 198632 on #9418): "If the story gets here, it stops, because nothing follows. Write
     `exit` to finish the session, or `end` to go back to the file that called this one." Its text says neither "always"
     nor "may": "Als het soms misgaat, dat is het net zo erg als dat het altijd misgaat" (if it goes wrong sometimes,
     that is as bad as when it always does). The creator then makes the choice, "in plaats van domweg het advies
     overnemen" (instead of simply taking over the advice). They were told that only `exit` can stand there where
     nothing in the Tease calls a file, and that the message while playing names the ending that was missing; later that
     day they kept one general message there, with the reason only under Technical details. The owner remarked that one
     may also want to go on to a next page; that the text could name `goto` for that is their assistant's suggestion,
     not chosen. What the warning says where no `exit` can be reached was not discussed. The builder's note on it
     (#9418), not their words: the warning can stand at an end that no play reaches, which costs one ending that never
     runs.
   - **For the talk on publishing,** two thoughts of theirs on other warnings, neither chosen: a warning that the
     autoplayer proves right must be mended first, or whoever publishes is warned that there is still a bug in it.

### 5. Transfers

1. `goto` to another file replaces the current file and keeps the pending `call` returns. It discards the current
   function, loop, and block continuations, as a `goto` within a file does.
2. `call` preserves them and resumes after the `call` when the called file reaches `end`.
3. A handler that jumps abandons the interrupted action.
4. Asynchronous media continues across `goto`, `call`, and `end`. `exit` stops it.
5. A non-persistent timer or permanent button belongs to the file entry that started it and goes when that entry is
   left: by a `goto` from it, by its `end`, or when a block's `goto` abandons it. A `call` does not leave the caller.
   Persistent ones stay; `exit` removes all (V30 §27, §28). A block that stays keeps the local variables it shares
   (ADR 0024), although the continuations that declared them are discarded.
6. Each entry into a file has its own top-level variables. V30 §29 states how functions, blocks, `end`, and a block's
   `goto` relate to entries.

### 6. Globals

```tease
global strictness = 2
global level = load "level", default: 1
```

1. A `global` may be declared anywhere in any file, including inside `if`, loops, functions, and timer and media
   blocks. Declarations are collected at compile time and initialized at session start, whether or not the surrounding
   block ever runs, so an initializer cannot use local values. Reaching the declaration later does nothing, except in
   the `default:` form of rule 5.
2. It is visible in all files. Global names are unique in the project (§3.7), and no other name may shadow one.
3. Globals and speakers are initialized once at session start, before the story runs, in a deterministic order:
   `main.tease` first, then the other files in path order, each in source order. An initializer that reads a global
   initialized after it is a compile error.
   [ADR 0032](0032-speakers-as-objects.md) decision 2 has each speaker declared with `let` or `global` (#7203); this
   rule is for `global speaker`, and a `let speaker` lives as any `let`.
4. Initializers, including speaker properties, may use literals, earlier globals, side-effect-free operators, and
   `load … , default:`; a `script(...)` reference counts as a literal, with arguments under the same rules. They may
   not use local values, interactions, other calls, or random numbers, including the random element that `random()` or
   a list in `${...}` selects. A global's initializer may also read a value the host page provides, as in
   `global level: integer = hostLevel`, with the usual warning for outside data and a check against the global's type
   when the session starts (owner decision, 2026-12-07, #5938). Nested and lazy parts, such as a `load` default, follow
   the same rules.
   [ADR 0032](0032-speakers-as-objects.md) decision 8 adds `loadAndAutosave` when #7203 builds it.

5. With `default:`, the global gets the `default:` value at session start, and the declaration assigns its initializer,
   which may be any expression, each time it runs:

   ```tease
   function practice {
       let localCount = askInteger "How many did you do?"
       global attempts = localCount, default: 0
   }
   ```

   The `default:` value follows rule 4. A `, default:` belongs to the nearest construct before it that takes one, so
   `global level = load "level", default: 1` gives the default to `load`. Without `default:`, an initializer that uses
   a local value is a compile error that names the global, explains that it needs a value from the start of the session,
   and shows both fixes: adding `, default: 0`, or writing `global attempts = 0` and later `attempts = localCount`.

6. Types follow the `let` rules of ADR 0021, with one type environment for all files; ADR 0021 rule 1.6 gives the source
   order across files. When the project holds a file `call`, what is known about a global that some file's top level
   assigns does not outlast a file or function call; when some file holds a `goto` or `call` that may enter `main.tease`
   (a glob that may pick it or a computed target counts), `main.tease` starts without what its start values stored. Both
   rules look at the source as written. (An agent's choice of 2026-10-04, told to the owner and not answered. It took in
   code that cannot run; since the owner's decision of 2026-12-20 such code changes nothing in the code that runs.)
7. Values are checkpointed and live for the session. `save` and `load` give persistence beyond it.

## Consequences

- Plans, snapshots, and checkpoints record which file each position, frame, and call return belongs to.
- Scripts that relied on `run` or rotation are rewritten with explicit `goto`, `call`, and globs.
- Tag-based selection (`goto tagged …`, `findScripts`) is a separate decision that builds on these targets.

## Alternatives considered

- Keeping `run` with engine rotation: less to write, but the flow between files is hidden from the author.
- Entering another file at a label, by `goto`, `call`, glob, or reference: more scenes in one file, but a second public
  address beside the file, and an entry that skips the `let`s above the label. A separate file, a function, or a local
  `goto` covers each use.
- A `fallback` destination for an `end` without a caller: less to write for a hub, but hidden session state where a
  `call` already says where to return.
- Plain text as a jump target: one form less, but a text meant as an image path or message could be passed by mistake,
  and a typo is found only when that path runs.
- Globals only in `main.tease`: one place to read them, but shared state cannot sit next to the file that uses it.
- Paths relative to the calling file: easier to move a folder, but the same path would mean different files in
  different places.
