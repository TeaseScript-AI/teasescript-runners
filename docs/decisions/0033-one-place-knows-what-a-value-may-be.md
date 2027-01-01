# ADR 0033: One place knows what a value may be

**Status:** Accepted; not built. The table of this ADR's first text stands unused on `main`
(`src/type-inference/core/moments/`) and goes with the old type checker (decision 6)
**Decision source:** Owner decision of 2026-12-24, relayed by the owner's assistant (comment 176341 on #7927); before it
the compiler coordinator's of 2026-12-22 there (comment 153377, with 153383); the prototype and its review on #7611 and
#7927 (comment 153352); decision 7, owner, 2026-12-25 and 2026-12-28 (comments 184990 on #8953 and 190118, 190693 and
190793 on #7927); decision 8, owner, 2026-12-28 (comment 190215 on #7927); decisions 6, 9 and 10, owner, 2026-12-28
(comments 189724 on #8953 and 188564, 189758, 189760, 189764, 189849, 190243 and 190693 on #7927); unknown contents in
decision 3, owner, 2026-12-28 (comment 191025 on #7927); the rule for a copy in decision 2, owner, 2026-12-29 (comment
191647 on #7927); one logic for which code runs, and the side of a test that a call skips, in decision 4, owner,
2026-12-29 (#9344); following into calls (decision 1), the link between two variables ("What it answers, and what it
does not"), shapes in decision 9, and what a message remembers in decision 11, owner, 2026-12-29 (#9369); functions
passed on, classes and enums in decision 9, owner, 2026-12-30 (comment 196779 on #7581); decisions 1 to 5 and 11 and the
sections after them, the compiler coordinator, 2026-12-28 and 2026-12-29 (comments 189939, 190201, 190215, 190218,
190360, 190464, 190601, 190774, 190792, 190947, 190980, 191003, 191297 and 193588 on #7927, and 190500 and 190685 on
#9123), with the owner's yes of 2026-12-29 (comment 193762 on #9123); "How an answer comes to rest", the compiler
coordinator, 2026-12-31 (comments 204623, 204963, 204974, 205290, 205342, 205492, 205557, 205751 and 205960 on #9472),
on owner decision 32 (comment 204487 on #7927); which call's variables a block changes, in decision 4, the compiler
coordinator, 2026-12-31 (comments 206290 and 206297 on #9472)

Not built: all decisions, #7927

## Context

The checker asks all day what a value may be at a place and a moment: of which kinds, whether `null` is among them,
whether it came from outside. Several parts each work out a share of the answer, from the definitions, the contracts,
the narrowing of a test, the copies. Each is right on its own cases and wrong on another's, and a repair of one leaves
the others wrong. A creator meets that as a right script that is refused, a warning caused by an unrelated line, or a
`null` that lands in an `integer` without a word. Here the test proves every number in the list whole. The first `say`
compiles, and the second is refused, since `i` "can have decimals" (#8602):

```tease
let labels = ["zero", "one", "two"]
let positions: number[] = [2]
let p = positions
if p is integer[] {
  say labels[p[0]]
  for i in p { say labels[i] }
}
```

## Decision

1. **One walk, once for each kind of call.** The checker follows the script in the order it can run, and keeps what each
   expression may give where it stands. What each variable may hold goes along from line to line. It goes through a
   function's body once for each kind of call, so that a helper called with a number and with a text gives an error at
   the wrong call, and not a warning for both (V30 §11). One language form has one reading in it, and it takes that from
   the language's own tables. **What a line reads, stores and calls, and in which order, is listed in one place before
   the walk begins,** and a part of a line that the list does not name fails the compiler's own type check. In a trial
   such a part was forgotten, and a text went into an `integer` without a word.
   - **Two calls are of one kind** when the same arguments are given, of the same kinds (for a speaker, the same
     speaker). Whether a number is whole is part of its kind, at each level of a list: each call counts by itself, also
     for halves (ADR 0021 rule 1.5). What the script's variables hold at the call makes no other kind (decision 2).
   - **A kind is a list of facts,** so that one can be added without touching the walk. Which text, number or boolean a
     call passes is not one of them. A text or a number switches no side off in the body, only its kind can (comment
     191003 on #7927); a `true` or `false` does where every call of that kind passes the same one (the compiler
     coordinator, comment 196921 on #9411). Since 2026-12-29 the owner wants values followed into calls, as far as the
     prototype shows that it works reliably (ADR 0021 rule 1.11; #9369). What that makes of "one kind" is not worked
     out.
   - **A default belongs to the calls that leave the argument out.** Only they bring it into the script, and it gives
     nothing while every call passes the argument (owner, 2026-12-29; ADR 0021 rules 1.5 and 1.10). A default that does
     not fit the type written beside it is an error whoever calls the function (V30 §11).
   - **Which bodies a call may run,** by the text, **and which it runs,** by the value, are two questions, each answered
     in one place, and nothing else reads the name in a call. Code that is carried along, such as the block of a button,
     is a value like any other. That is the room for functions as values.
   - **The number of kinds has no limit of its own.** The work limit bounds the walk (ADR 0021 rule 1.10).
2. **Two questions, two types.** "May hold here and now" and "may ever hold" are asked and answered apart, so that no
   reader can take one for the other. **Neither says that a kind surely comes**: a kind in the answer is one that the
   walk could not rule out. So an answer can end a warning, never a check (decision 7); an error needs, besides, the
   proof of ADR 0021 rule 1.10 that the run can really happen.

   "Here and now" is answered for each kind of call. Where a function's body starts, a variable from outside it holds
   what the calls of that kind had there (ADR 0021 rule 5.5, a reading). A timer, media or button block, and a function
   that nothing calls, may run at any time: there it may hold all that it may ever hold, and with a written type all that
   the type allows, since a body does not inherit the checks of the code around it (V30 §13). For a block that changes
   when #9550 builds what rule 5.5 says of it (owner, 2026-12-30). A constant keeps its one value. A copy may hold what
   its source can hold at that point, and a union that the creator wrote goes along with it (owner, 2026-12-29;
   comments 191647 and 195417 on #7927; ADR 0021 rule 1.3). So a body's copy of a script's variable with a written
   union has that union as its type, also where the body itself has stored into that variable. That it is so after a
   test in the body too, and that what the compiler knows there is what the copy holds here and now, is the reading of
   the owner's assistant, being reviewed. No later store decides the copy, and none makes the Tease stop at it. The copy
   is a store like any other and has its check (decision 7).
3. **"Not known" is an answer, and what is not settled yet waits.**
   - **Not known:** where the walk does not follow a form, it says so. No reader may read it as "anything" or as
     "nothing": it decides no type, and its uses keep the warning and the check. A test that the walk does not follow
     leaves the answer as wide as before, without a word.
   - **Unknown contents** are a kind of their own beside it (owner, 2026-12-28; comment 191025 on #7927): what comes
     from outside, as JSON, a save or a value of the website, where the script does not write what it expects. Anything
     may be stored into them, wherever that store stands. It decides nothing about the rest, and what came in is not
     held to it. A use without a test with `is` before it gets a warning and is checked when the script runs (owner,
     2026-12-29; ADR 0021 rules 1.7 and 1.10).
     The test always gives true or false. Which uses ask a kind of the value, and so need the test, ADR 0021 rule 1.7
     says.
   - A function with one `return` that is not known, or that gives unknown contents, has such a result (V30 §17).
   - **Not settled yet:** a read, a sum or a call waits until what it needs is settled, and so does all that is made of
     it, also where a kind already shows, unless its kind is the same whatever that turns out to be. Only what does not
     wait settles a kind. That a place may hold `null`, may be empty or holds a whole number settles none, so it may be
     said early. Nothing stands in for it meanwhile. Once nothing moves any more, what still waits is decided in one fixed
     order, and what is decided stays.
   - **A place without a written type** is settled by its first known store in source order, among those that may run
     (ADR 0021 rules 1.1, 1.6 and 1.11). The order in which the checker comes to the stores changes nothing. Where
     something waits, three sentences belong to this rule:
     - **a. In a circle, source order of the stores decides, not the order of the `let` lines.** The place whose known
       store stands first in the source settles first; the others then look again. Here `b = "x"` stands first, so `b`
       holds text. Then `a = b` puts text into `a`, and it stands above `a = 1`, so the error is at `a = 1`, also with
       the two `let` lines turned round.

       ```tease
       let a = null
       let b = null
       while askChoice("More?") {
         let t = a
         a = b
         b = t
         if askChoice("Word?") { b = "x" }
         if askChoice("One?") { a = 1 }
       }
       ```

     - **b. A wait holds up only the part that it can still change.** A list whose items wait is a list. Here
       `xs = keep([xs])` makes the items of `xs` lists, whatever those hold, so the error is at `xs = [1]`.

       ```tease
       function keep(x) { return x }
       let xs = []
       function pack { xs = keep([xs]) }
       pack()
       xs = [1]
       ```

     - **c. A store whose target is not known yet holds up the settling of every place it may reach,** as a value that
       waits does. Here only the last line shows that `award` stores into `jo`. That store stands first in the source,
       so `jo.prize` holds a number, and the error is at `jo.prize = "blue"`.

       ```tease
       global speaker jo { prize: null }
       function award(team) { team[0].prize = 1 }
       let twin = jo
       let cards = [{prize: 7}]
       award(cards)
       jo.prize = "blue"
       award([twin])
       ```

   - **In a circle,** such as `score = tidy(score)`, each place is still settled by its own first known store, in the
     order that a gives, and no places are taken together. Without a known store the circle is not known to who reads
     it, and at the end its stores are held against the kind that the finished script gives. Where nobody can tell which
     store is the first, the place is not known: a warning that names two of them, and a check where the value is used
     (owner decision 32). ["Which store decides"](#which-store-decides) has the rules.
   - **A value that goes a level deeper on each turn** is known as far as ADR 0021 rule 1.1 says, whichever way it goes
     round.
4. **One logic answers which code runs,** once to say that code is dead and once to say which side of a test a call can
   never take, and it is used again everywhere (owner, 2026-12-29; #9344). Its rule is ADR 0021 rule 1.11, what a
   followed variable leaves out included (owner, 2026-12-29; #9369), and the walk has no second answer beside it. Code
   that cannot run by it gives nothing to the code that runs. A side that a call skips gives nothing from that call,
   neither the value tested nor anything else that is stored there. Code that may run counts for its places, also where
   no way arrives, as after a call that ends the session; what an expression there holds is not known.

   Where other code can come in between two lines is
   [ADR 0016](0016-resumable-pending-action-runtime-contract.md#where-other-code-runs)'s: where the script waits, where
   a line itself starts it, or where a `noInterrupts` block ends. Everywhere else, what a test or a store showed holds
   from one line to the next, until the script itself may change it. A block that comes in there changes a variable of a
   function's call only where a line of that call showed it, or showed the block that did, and so on: what another call
   showed has variables of its own, also in a function that calls itself. A variable of the file is one for all.
5. **Each question has one part that answers it, and the answers belong to one compile.**
   - What a type is made of, which bodies a call may run and which it runs, which type a place takes, what may have
     changed since a test, and whether a value fits: each is worked out in one part, and the others ask it. No second
     judge stays beside it for a speaker's fields, which are places like any other, or for what cannot run.
   - **Whether a value is shared or copied is a fact of its kind of value,** asked there and never as "is it a
     speaker?". Speakers and handles are shared (V30 §12); a thing made from a class will be too, and everything else
     stays a copy ([ADR 0036](0036-what-is-made-from-a-class-is-a-reference.md)). Two names may stand for one shared
     thing, so a store through one counts for each name that may be it. One line can make several, so a store into one
     says nothing certain about the others. Through its parameter a call changes only what is shared, also where that
     stands inside a copied list or object.
   - One object holds all that the checker works out. Nothing is written into the syntax tree or kept globally, and no
     second whole analysis stands behind it.
   - The same script gives the same answers, whatever the order of the work. An answer names what it was worked out from
     and the step it is about, and what is known of a place names the step that brought each part. A step has its number
     inside its own function or file, and its line is looked up when a message is made. So checking again only what
     changed can start at the changed steps (decision 8).
   - Every message on types and on order comes without the plan, but for the few refusals that only writing the plan can
     find, so the editor can ask the checker alone. No part counts on every line being readable, or on another part
     having found no error.
6. **One new type checker, built from zero, replaces the old one at once** (owner, 2026-12-28). It replaces the first
   decision 6, by which the old checker's readers moved to the table one family at a time (ruling 165743 on #7927).
   - **Who builds it:** the compiler coordinator's own builders, by the rules for production code, and only the
     coordinator lands it. The prototype showed that it can be done. None of its code or branches lands, and the new
     checker is no copy of it and no polished version of it.
   - **Where it starts:** from `main` without its type checker, with a new design.
   - **Where it stands meanwhile:** in a folder of its own on `main`. The old checker does all the work until the
     switch, so that today's Teases compile and can be tested all the while.
   - **Where it ends:** one last pull request switches the new checker on and deletes the old one and the unused table
     of moments. The two never share the work of a compile, and the old one does not stay for what the new one cannot
     do.
   - **What it is measured by:** the language's rules, never the old checker's answers
     ([The type checker](../review-and-audit/TYPE-CHECKER.md#what-blocks-a-type-checker-change)).
7. **The run keeps checking what the compiler has proved** (owner, 2026-12-25 and 2026-12-28). A proof takes the warning
   away, never the check. The check is always on, without a switch: in tests, for the autoplayer and for people who
   play. The compiler can be wrong; its fault is then caught when the script plays, and the autoplayer shows where the
   compiler and the run disagree. Should the check be felt on a slow phone, that goes to the owner, and making the check
   itself faster comes before a switch.

   **When such a check finds that the compiler was wrong, the Tease always stops** (owner, 2026-12-28; comment 190693 on
   #7927). The choice put to them was that it always stops, so that no wrong value gets into a save, or that it goes on.

   The compiler coordinator's reading (comments 190118 and 190218), not the owner's words: every store and every use of
   which the language asks a type has its check in the plan, proved or not; in a function called with several kinds, the
   check is exact for each kind of call; and a check looks at what is stored or read, not at a whole collection at each
   copy, which was 7 to 16 times slower on a trial.

   **The run checks more than types** (owner, 2026-12-28; comment 190793 on #7927):
   - **In every play, at once:** that code which the compiler says never runs does not run; that a function with more
     than one body runs the right one; and that a fault of our own engine is told as ours (#8962). The first holds also
     for the side of a test that the compiler left out for one call (owner, 2026-12-29; #9344).
   - **First in the autoplayer,** then measured, and then the owner gets the figures: six more, which stand in
     [the autoplayer's plan](../planning/AUTOPLAYER.md#checks-while-it-plays).
   - **These checks are always on,** unless the owner is asked whether that may change. In the autoplayer some of them
     may have to be optional, where they make the plays so slow that parts of a script are no longer reached.

   Open with the owner: how the autoplayer tells of such a stop.
8. **The editor checks the whole script when the creator pauses typing** (owner, 2026-12-28), and that check is made fast
   enough. The design leaves room for checking again only what changed, so that this can be added later without building
   the type checker again.
9. **The new type checker is built to be extended** (owner, 2026-12-28): more of the language is still to come, and not
   all that is accepted is built. The owner agreed that room for written shapes (#3930) and the faults known from the
   prototype go into the design from the start, where the compiler coordinator gains by it; the build plan (comment
   189939 on #7927) takes both up. Shapes themselves were not to be built with it; since 2026-12-29 the owner has them
   go along "in principe" (in principle) in the round after the reviews of both builds, once their open questions are
   answered (#9369).

   **Functions passed on, something like classes, and enums will be built, and soon** (owner, 2026-12-30): "ik wil ze
   niet ooit, ik wil ze binnenkort implementeren" (I do not want them some day, I want to implement them soon; comment
   196779 on #7581). They are not a "perhaps", as this decision had them. Each is worked out with the owner first; [ADR
   0041](0041-enums.md) has the form of enums. The owner also expects that how the type
   checker works with libraries will still change fundamental things in it.

   **The owner does not want to build the type checker from zero once more for what comes later** (2026-12-28; comment
   190693 on #7927). Room is kept for what follows; this decision itself accepts none of it as a feature:
   - **Libraries and mods.** They need not work yet on the day of the first beta.
   - **Functions passed to a function,** which have to work within a Tease too, and functions kept as a value
     ([ADR 0037](0037-functions-handed-on-and-kept.md); owner, 2026-12-30).
   - **A Tease over two devices** (#5462), which is not to be built right now.
   - **Classes** ([ADR 0036](0036-what-is-made-from-a-class-is-a-reference.md) and
     [ADR 0038](0038-how-a-class-is-written-and-extended.md); room for them: comment 190360 on #7927).
10. **What makes it fast is designed in from the start** (owner, 2026-12-28), not squeezed in afterwards: no generators
    where the depth is already bounded; no keys built as text, and no freezing per token, on the paths that run most;
    and one pass per structure, without a second walk or working an answer out again at each read. No speed figure is a
    bar, and a piece that departs from one of the three says why (compiler coordinator, comments 189764 and 189939).
11. **One judge for every store and use, whose answer carries its check.** The judge says that a value fits, that it is
    wrong, or that it is checked, and it cannot say "checked" without the check, for each kind of call that needs one.
    Where the two are kept apart, the check can be missing without a word, and a wrong value goes in.
    - **Error or warning** is decided after the judge, in one place, by ADR 0021 rule 1.10 and its two settings.
    - **Whether a function keeps the promise of its written result** at its last line and at a bare `return` is asked
      by the text alone (V30 §17; owner, 2027-01-01): no value and no limit has a part in it.
    - **Every message remembers what it is about and which line causes it** (owner, 2026-12-29; #9369). The owner had
      asked whether strict can later become a main switch with parts under it, such as one for `null`. The answer put to
      them: with this, such switches can come later without a rebuild, and the messages become clear. "Punt 1 ben ik het
      wel mee eens in elk geval" (point 1 I do agree with, in any case). The parts came the next night, as categories
      with a level each, one line for one cause (ADR 0021 rule 1.10); they replace their assistant's advice to begin
      with one switch. That assistant's other advice, not decided: never let a switch change how a script plays.
    - **What goes on from a store** is the value as the place takes it, also where it was proved to fit.
    - **A proved value has its check too** (decision 7). So has every demand of a line: not only its type, but also that
      a name exists, such as the property that a store goes to (V30 §15). Where kinds of call need different checks, the
      plan holds a body for each, and the call names its body; kinds share a body only where the checks, the possible
      stops and the target of every call in it agree. So a running function, a block and a save hold nothing about the
      kind of call.
    - **What is not proved keeps the warning and the check.** A script that the language does not call wrong is refused
      only at a limit that ADR 0021 rule 1.10 names, and where the plan has no check for what is not proved. V30 §13
      allows only the first: the other is written down as a fault of the compiler, and is never the aim. Each such
      refusal is a fault that is mended, not a limit that stays. No known one is left when the new checker is switched
      on; one that cannot be mended before then goes to the owner by name first.
    - **A separate look at the finished plan** reads the plan by itself and never starts from what the walk saw. It
      finds each demand of a store or use that has no check, each call that the walk did not see, and each call that
      the walk saw and the plan does not have. It works out no types, so that it does not repeat a fault of the judge.
    - **What none of this finds** is a wrong type of the place itself, since every check asks for the type that the
      checker gave the place. The tests and the autoplayer's plays have to find that.

## What it answers, and what it does not

It answers what a value may be here and now, for each kind of call, which type a place takes, and what the place may
ever hold. A number is as wide as its place ever is, also before the store that widens it (V30 §12). With that it
answers:

- **which line brought a kind,** with its file, also for a half, so that a message can name it;
- **whether a property is there,** surely or only maybe (ADR 0021 rule 1.4);
- **what may have changed between two places** (decision 4).
- **by which choices a value came:** each value that may stand in a variable carries them. So what a condition decided
  is known where it is asked again, two variables that one side sets are known together, and so are what a call gives
  and what it stores. How many ways and choices are kept is a limit
  ([`RESOURCE-LIMITS.md`](../RESOURCE-LIMITS.md#the-new-type-checkers-bounds)): past it an error may become a warning,
  never the other way round.

It does not answer:

- **what a single call brings.** Calls of one kind share their answers. But each call and each entry into a file keeps
  its own variables: what one of them did to its own never narrows what another holds;
- **which conditions exclude each other.** Two variables hang together where their values came by the same choice, as the
  owner wants it in the core as far as it works reliably (2026-12-29; ADR 0021 rule 1.11; #9369). That `n > 3` and
  `n < 2` are never both true is not followed;
- **what holds the first time a loop comes by a place.** The walk joins all rounds;
- **what code that cannot run would do.** It is checked by itself, against what the running code holds (#7492);
- **every value.** Inside a body it follows a number, a text, `true` and `false` as far as it can work them out, and round
  a loop at most two of them (ADR 0021 rule 1.11, and rule 1.2 for a `number` where a whole number is needed). What comes
  from outside has a kind and no value (ADR 0021 rule 1.7).

## How an answer comes to rest

### One solve only adds

A loop, functions that call each other and the tables of the whole script go round until nothing is new. The first two
rounds are worked out afresh, and each later one is added to what stood there. So a round never says less than the one
before it, which the checker tests as it goes, and it ends: the kinds are a fixed list, a list is known to a depth, and
round a loop at most two known values are followed. Where more ways come together than are kept, they are folded in four
degrees, each worked out from all that came and never from what a finer one left: apart; without known values; one way
for each value; one in all. The order in which ways come says nothing: first each goes of which another says as much,
then those that came by the same choices, of which a limit forgot some, are made one, until nothing moves.

### Between two solves one step is taken

Only a finished solve decides. The first of these steps that has something to do does it, and then the next solve comes:

1. A call makes another kind, by what it brings now; one that would come back to a kind that it left gets one of its
   own, and inside that the calls of one function share a kind where they leave out the same parameters. Or all calls of
   a kind share one start, because it began in too many ways
   ([`RESOURCE-LIMITS.md`](../RESOURCE-LIMITS.md#the-new-type-checkers-bounds)).
2. Each place where two kinds clash is opened, with all places of its circle. Only where the `let` of a variable stores
   a number, a text or a boolean that is written there nothing is opened: no other store comes before it, so all such
   places are settled at once, by the text. In a circle of places that take their kinds from each other two kinds that
   come round are a clash in every place of it, but for three cases:
   - **A union that enters a circle first is no dispute:** where the first store of each place brings all the kinds that
     come round at that level of the lists, and one of these stores comes from outside the circle.
   - **The same through the items of a list,** where one place holds at its first level what another holds at its second:
     where each place has all its kinds, at each level, from its first store, and those first stores, followed back, lead
     out of the circle. Not in a circle with a call in it: of a parameter or a result each kind of call shows a part.
   - **A settled place passes nothing new round, so the circle is cut there,** where the place is settled or given up at
     each level of its lists and in every kind of call. A list is cut out only where everything stored in it surely fits:
     what a list holds that perhaps fits still comes round.

   One whole list or another is one choice, made at its own level (V30 §13). So where a place holds
   `integer[][] | string[][]` and two kinds clash below that, it is opened at the level of the choice. Settled a level
   deeper it would become `(integer[] | string[])[]`, and a row of each kind would pass. Once the choice is settled,
   nothing below it is opened.
3. One open place is settled, at one level of its lists; then no place is open any more. Where no store comes to any of
   them, all are given up, the one whose opening store [goes first](#which-of-two-goes-first) first.
4. A settled place gets the items on which all its stores agree, and a written list the union that one of its items
   brings.
5. A place is given up at a level of which the deciding store does not come any more.
6. In a function that nothing calls a block finds a value in the parameters for which none came
   ([rule 5](#code-that-cannot-run)).

So a level of a place goes one way only: open, a kind, not known; a written list can still get a kind beside those that
it has. Between two such steps places are only opened, a call changes its kind only so often, and the last step is taken
at most twice. That is why it ends.

**The type that a place has at the end is one with which the last solve ran,** which the tests check. Else a value is
dropped on the way that the plan lets in, and the run shows it or stops by our own fault. So a level that is settled stays
what it is, and so does one whole list or another, also where the text cannot say how deep the lists of a place go.

### Which store decides

For a creator: the first line in the text that gives a known kind, among those that can be reached without knowing the
answer already.

1. **An open place takes no value of the kinds that clash.** The store is written down and the way goes on; a line that
   takes the value from there does not. A `null` and an empty list go in as always. So every store that still comes
   needs no answer that is open, and nobody has to keep a note of what waits for what.
2. **Of these the first in the text settles its place.** An argument stands at its parameter, and what the end of a
   function gives behind its last line. A place of which the very first store still comes goes before one of which it
   does not.
3. **A store that a play brings goes before one that stands behind a mistake.** Of two stores of one place the solve
   with the open places says so; of two places the solve before they were opened, since a call can end at a value that
   is held back, and what stands behind it then only looks as if it stood behind a mistake.
4. **At the end each store that settled a place still has to come,** with a value of that kind. If it does not while
   others do, the place is given up at that level.
5. **Round a circle of places a read gives the settled kind of its place along,** also where only `null` stands there
   now. In `a = b` and `b = a` in a loop, `b` hears no other way that `a` holds whole numbers.
6. **Where one line brings two kinds in two kinds of call,** the one goes first whose call stands first in the text.

### Which of two goes first

One comparison says it, for stores, places, kinds of call and choices. It never goes by the order of the work, and no
two things are alike to it. First come the words that a creator expects, by the text. Of two kinds of a function or a
block:

1. The one goes first that something makes first in the text: a call, or the line that shows the block. The file begins
   before all lines, and a function that no running code calls also at its name, whatever dead code calls it.
2. Where one line makes both, the one that may run goes first.
3. Then the same is asked of the kinds in which that line stands, one call further out each time.
4. Then all the lines that make each are held against each other, in the order of the text and each with the kind in
   which it stands. A function that calls itself is made first by the line inside it, whatever it was called with, and
   only the calls outside tell its kinds apart: of `put(7)` above `put("a")` the whole number goes first.

Only two that are alike in all that are compared by what they are: the words by which the checker keeps them apart, such
as the body of a kind and what it brings, spelled out. That says nothing of which one is right. Two stores go by where
they stand, by the kinds that bring them, by the choices on the way and then the one that a play brings; two places by
the rules above, by the two stores and then by what has the type; two choices by what is asked of which value, and the
side.

### Code that cannot run

What stands behind a line where the script stops, a call that never comes back or a loop that nothing ends counts as
code that may run. The rest that no way reaches (ADR 0021 rule 1.11) is looked at once the types of the code that may
run are fixed:

1. **Nothing goes back.** What it puts into a variable, calls or shows is seen by such code only.
2. **It opens and settles places by the same rules,** at a level to which no store that may run gave a kind.
3. **What it settles or gives up comes beside what stands there,** never in its place, at every level of a list. After
   `let a = null`, which runs, a dead `a = 1` makes the type a whole number or `null`.
4. **Held back is not empty.** A line that asks for a value that an open place holds back goes on only so that later
   lines find something, and none of its stores counts. Nor does a store that now is only found by a look into a side
   that nothing takes, while some way came to it before the places were opened.
5. **A parameter that no call gives holds a value of which nobody knows the kind,** from the start. A block of the
   function finds what the function stores there, and only where nothing does this value. Where each store needs the
   value first, as `reps += 1` in a button does, a block is given this value for one solve, and from then on the kinds
   that this solve saw stored. The sum of two values of which nobody knows the kind is none of those.
6. **A `return` on a side that no call takes is not held against the others** (V30 §17). A side is such a one where what
   the parameter begins with closes it by its kind: the argument, or the default where the call leaves it out, also
   beside a written type.
7. Rule 4 of "Which store decides" is not asked, and what is wrong is a warning.

## Cost

The work grows with the script and with the kinds of call that its functions get, and a short script can make many
kinds. A body is gone through once for each start: a call that begins with the same as one before it takes what that one
left. Two plain shapes cost the square of their size: a function that resets many variables and is called often, and
functions inside each other of which each changes a variable of its own. So do places whose stores disagree, since each
of them takes a solve of its own over the whole script; where the stores agree one solve is enough. The work limit
counts every step that is gone through, and what a call or a place where ways meet hands on (ADR 0021 rule 1.10).

## Alternatives

- **Mending each part where it fails.** That is what was done since the first of them; the same cause came back in
  another part (the record is on #7611).
- **A question per place, answered backward on demand.** It repeats work where places share ways, and a loop or a block
  needs an answer for the whole ring at once. The older answers work so, and their caches are what made them hard to
  keep right.
- **An analysis for every single call.** Its cost grows with the calls of calls, and two calls of one kind get the same
  answer.
- **One walk over all calls together, and the calls told apart afterwards.** The prototype did so, and the second
  calculation became its largest burden.
- **Something that stands in for what is not settled yet,** so that the walk can go on. In the trials facts were lost at
  such a stand-in, and wrong values went in without a word.
- **A circle as one place.** Places that take different types then share one, and right scripts got an error.
- **A walk that begins anew each time something is settled.** In a trial a chain of 2,000 calls then took 12 million
  steps. That is kept for places whose stores disagree, and not for all: such a chain takes one solve.
- **Notes of what waits for what,** so that places could be settled while the walk goes on. Every form of them that was
  built lost a note somewhere, and then the answer hung on the order of the work.
- **A limit on the number of kinds, past which calls share a walk.** One call then gets the warning of another, and the
  checker has two ways to walk a body.
- **The kind of call in the running function and the save, or one check that covers all kinds.** The first changes what
  a save holds, and the second checks less than was proved. A second body does neither.
