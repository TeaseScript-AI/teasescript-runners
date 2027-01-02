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
#9123), which the owner did not go through: on 2026-12-29 they agreed that the build may start once the design was
reviewed (comment 193762 on #9123)

[ADR 0044](0044-the-rules-of-the-type-checker.md) (owner, 2027-01-01) has the rules that this checker keeps. When
#7927 builds them, they replace parts of decisions 1 to 4 and 11 and of "What it answers, and what it does not"; a line
stands at each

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
   expression may give where it stands; a read asks the line that gave the value. It goes through a function's body once
   for each kind of call, so that a helper called with a number and with a text gives an error at the wrong call, and
   not a warning for both (V30 §11). One language form has one reading in it, and it takes that from the language's own
   tables. **What a line reads, stores and calls, and in which order, is listed in one place before the walk begins,**
   and a part of a line that the list does not name fails the compiler's own type check. In a trial such a part was
   forgotten, and a text went into an `integer` without a word.
   - **Two calls are of one kind** when the same arguments are given, of the same kinds (for a speaker, the same
     speaker). Whether a number is whole is part of its kind, at each level of a list: each call counts by itself, also
     for halves (ADR 0021 rule 1.5). What the script's variables hold at the call does not count, since a body does not
     inherit it, until values are followed into calls (decision 2).
   - **A kind is a list of facts,** so that one can be added without touching the walk. A value that a call passes and
     the body compares was not one of them: which text or number it is switched no branch off, only its kind could
     (comment 191003 on #7927). Since 2026-12-29 the owner wants values followed into calls, as far as the prototype
     shows that it works reliably (ADR 0021 rule 1.11; #9369). What that makes of "one kind" is not worked out. [ADR
     0044](0044-the-rules-of-the-type-checker.md) rule 6 settles it for a wrong kind that a call would store behind a
     flag: the flag is no test on the kind, so that store counts (#7927).
   - **A default is checked once, at its function** (V30 §11), and gives nothing while every call passes the argument
     (owner, 2026-12-29; ADR 0021 rules 1.5 and 1.10; not built: #7927). What that check stores reaches nothing outside
     it, and only a call that leaves the argument out brings the default into the script.
   - **Which bodies a call may run,** by the text, **and which it runs,** by the value, are two questions, each answered
     in one place, and nothing else reads the name in a call. Code that is carried along, such as the block of a button,
     is a value like any other. That is the room for functions as values.
   - **The number of kinds has no limit of its own.** The work limit bounds the walk (ADR 0021 rule 1.10).
2. **Two questions, two types.** "May hold here and now" and "may ever hold" are asked and answered apart, so that no
   reader can take one for the other. **Neither says that a kind surely comes**: a kind in the answer is one that the
   walk could not rule out. So an answer can end a warning, never a check (decision 7); an error needs, besides, the
   proof of ADR 0021 rule 1.10 that the run can really happen.
   [ADR 0044](0044-the-rules-of-the-type-checker.md) rules 2, 5 and 8 replace that proof: a wrong kind is an error also
   where the line never runs, `null` is one at a choice of the player, and an interrupt counts from the line that starts
   it (#7927).

   "Here and now" is answered for each kind of call. Where a function's body or a timer, media or button block starts, a
   variable from outside it may hold all that it may ever hold, and with a written type all that the type allows, since
   a body does not inherit the checks of the code around it (V30 §13).
   By [ADR 0044](0044-the-rules-of-the-type-checker.md) rule 8 a timer, media or button block counts from the line that
   starts it, and what is filled only below that line counts as empty in it (#7927).
   For a function's body that changes with the piece
   that follows values into calls (ADR 0021 rule 5.5, a reading), and for a block when #9550 builds what that rule says
   of it (owner, 2026-12-30). A constant keeps its one value. A copy may hold what its source can hold at that point,
   and a union that the creator wrote goes along with it (owner, 2026-12-29; comments 191647 and 195417 on #7927; ADR
   0021 rule 1.3).
   [ADR 0044](0044-the-rules-of-the-type-checker.md) rule 10 widens that to every type that the creator wrote, and gives
   a copy of something empty no kind yet, unless the creator wrote the type (#7927).
   So a body's copy of a script's variable with a written union has that union as its type, also where
   the body itself has stored into that variable. That it is so after a test in the body too, and that what the compiler
   knows there is what the copy holds here and now, is the reading of the owner's assistant, being reviewed. No later
   store decides the copy, and none makes the Tease stop at it. The copy is a store like any other and has its check
   (decision 7).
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
     said early. Nothing stands in for it meanwhile.
   - **A place without a written type** is settled by its first known store in source order, among those that may run
     (ADR 0021 rules 1.1, 1.6 and 1.11). Whether a value on a line that never runs decides is asked of the owner ([V30
     §13](../specifications/accepted-syntaxes-v30.md#asked-of-the-owner)). The order in which the checker comes to the
     stores changes nothing. Where something waits, three sentences belong to this rule:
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
     it, and at the end its stores are held against the kind that the finished script gives. Only a place that was known
     during the walk and is not known at its end is refused.
   - **A value that goes a level deeper on each turn** is known as far as ADR 0021 rule 1.1 says, whichever way it goes
     round.
4. **One logic answers which code runs,** once to say that code is dead and once to say which side of a test a call can
   never take, and it is used again everywhere (owner, 2026-12-29; #9344). Its rule is ADR 0021 rule 1.11, what a
   followed variable leaves out included (owner, 2026-12-29; #9369), and the walk has no second answer beside it. Code
   that cannot run by it gives nothing to the code that runs. Whether a value on a line that never runs counts for the
   type of its place is asked of the owner ([V30 §13](../specifications/accepted-syntaxes-v30.md#asked-of-the-owner)). A
   side that a call skips gives nothing from that call, neither the value tested nor anything else that is stored there.
   Code that may run counts for its places, also where no way arrives, as after a call that ends the session; what an
   expression there holds is not known.

   Where other code can come in between two lines is
   [ADR 0016](0016-resumable-pending-action-runtime-contract.md#where-other-code-runs)'s: where the script waits, where
   a line itself starts it, or where a `noInterrupts` block ends. Everywhere else, what a test or a store showed holds
   from one line to the next, until the script itself may change it.
   By [ADR 0044](0044-the-rules-of-the-type-checker.md) rule 8 the line that starts an interrupt ends it too, for what
   the interrupt can change (#7927).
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
     coordinator lands it. The prototype showed that it can be done. Whether code of a prototype is used is the agents'
     to judge, by what it is worth (owner, 2027-01-01, in place of 2026-12-28).
   - **Where it starts:** from `main` without its type checker, with a new design.
   - **Where it stands meanwhile:** in a folder of its own on `main`. The old checker does all the work until the
     switch, so that today's Teases compile and can be tested all the while.
   - **Where it ends:** only with the owner's own yes (told to them with the question on the build, 2027-01-02), one
     last pull request switches the new checker on and deletes the old one and the unused table of moments. The two
     never share the work of a compile, and the old one does not stay for what the new one cannot do.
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
10. **What makes it fast is designed in from the start,** not squeezed in afterwards (owner, 2026-12-28). The three
    choices are the agents': no generators where the depth is already bounded; no keys built as text, and no freezing
    per token, on the paths that run most; and one pass per structure, without a second walk or working an answer out
    again at each read. No speed figure is a bar, and a piece that departs from one of the three says why (compiler
    coordinator, comments 189764 and 189939).
11. **One judge for every store and use, whose answer carries its check.** The judge says that a value fits, that it is
    wrong, or that it is checked, and it cannot say "checked" without the check, for each kind of call that needs one.
    Where the two are kept apart, the check can be missing without a word, and a wrong value goes in.
    - **Error or warning** is decided after the judge, in one place, by ADR 0021 rule 1.10 and its two settings.
      [ADR 0044](0044-the-rules-of-the-type-checker.md) rules 2, 5, 8, 9, 11 and 12 replace part of that rule (#7927).
    - **Every message remembers what it is about and which line causes it** (owner, 2026-12-29; #9369). The owner had
      asked whether strict can later become a main switch with parts under it, such as one for `null`. The answer put to
      them: with this, such switches can come later without a rebuild, and the messages become clear. "Punt 1 ben ik het
      wel mee eens in elk geval" (point 1 I do agree with, in any case). The parts came the next night, as categories
      with a level each, one line for one cause (ADR 0021 rule 1.10); they replace their assistant's advice to begin
      with one switch. That assistant's other advice, not decided: never let a switch change how a script plays.
      [ADR 0044](0044-the-rules-of-the-type-checker.md) rule 12 has it for strict (#7927).
    - **What goes on from a store** is the value as the place takes it, also where it was proved to fit.
    - **A proved value has its check too** (decision 7). So has every demand of a line: not only its type, but also that
      a name exists, such as the property that a store goes to (V30 §15). Where kinds of call need different checks, the
      plan holds a body for each, and the call names its body; kinds share a body only where the checks, the possible
      stops and the target of every call in it agree. So a running function, a block and a save hold nothing about the
      kind of call.
    - **What is not proved keeps the warning and the check.**
      By [ADR 0044](0044-the-rules-of-the-type-checker.md) rule 11 a value that is not there, with no way to the stop to
      show, keeps the check alone (#7927).
      A script that the language does not call wrong is refused
      only at a limit that ADR 0021 rule 1.10 names, where the plan has no check for what is not proved, and at the
      place in a circle that decision 3 names. V30 §13 allows only the first: each of the others is written down as a
      fault of the compiler, and is never the aim. Each such refusal is a fault that is mended, not a limit that stays.
      No known one is left when the new checker is switched on; one that cannot be mended before then goes to the owner
      by name first.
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

It does not answer:

- **what a single call brings.** Calls of one kind share their answers. But each call and each entry into a file keeps
  its own variables: what one of them did to its own never narrows what another holds;
- **how two variables hang together.** That `not hasKey` excludes `hasKey` is not followed, so V30 §13's script with the
  backpack keeps its warning and its check. The owner wants a link between two variables in the core as far as the
  prototype shows that it works reliably (2026-12-29; ADR 0021 rule 1.11; #9369), and by their assistant's reading that
  covers two conditions that exclude each other;
  [ADR 0044](0044-the-rules-of-the-type-checker.md) rule 3 has the checker follow both (#7927);
- **what holds the first time a loop comes by a place.** The walk joins all rounds;
- **what code that cannot run would do.** It is checked by itself, against what the running code holds (#7492); by [ADR
  0044](0044-the-rules-of-the-type-checker.md) rule 5 a wrong kind there is an error at that line, but in what nothing
  starts yet (#7927); whether a value there counts for the type of its place is asked of the owner;
- **the values themselves.** It knows kinds, not that `i` is 2, but where a rule of the language asks for a known value,
  as ADR 0021 rule 1.11 does for a followed variable, and rule 1.2 for a `number` where a whole
  number is needed.
  [ADR 0044](0044-the-rules-of-the-type-checker.md) rule 11 adds which answers an ask can give, which places and keys a
  list or dict has, and a divisor of zero (#7927).

## Cost

The work grows with the script and with the kinds of call that its functions get, and a short script can make many
kinds. In the trials two plain shapes, each with one kind of call, cost the square of their size: a quiz that keeps its
score through a helper, and a function that resets many variables and is called often. To keep the work down, nothing
is carried from step to step: what a line gave is kept once, with who asked for it, and when something is settled only
what hangs on it is worked out again. Lines that can hang on themselves, as in a loop, begin again together. The work
limit counts every line that is worked out, and what is made and looked at beside the lines (ADR 0021 rule 1.10).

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
  steps, and 24 thousand when what was known stayed.
- **A limit on the number of kinds, past which calls share a walk.** One call then gets the warning of another, and the
  checker has two ways to walk a body.
- **The kind of call in the running function and the save, or one check that covers all kinds.** The first changes what
  a save holds, and the second checks less than was proved. A second body does neither.
