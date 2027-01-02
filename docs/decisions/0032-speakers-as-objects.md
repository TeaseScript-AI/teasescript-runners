# ADR 0032: Speakers are objects kept by reference, who sends a message, and what a save keeps

**Status:** Accepted, but for the name as identity in decisions 2 and 8, which
[ADR 0040](0040-lasting-ids-under-names.md) replaces; built: `global speaker` (decision 2) and a declared speaker's
custom fields in its block only (decision 6); the rest not yet
**Decision source:** the owner's decisions of 17, 21 and 22 December 2026, which his assistant wrote from his words in
comments on #7203, cited by number at each clause: **142290**, **142350**, **143790**, **143802**, **143835**,
**143862** and **143954**, and later on 22 December **149937**, **150002**, **150007**, **150031**, **150169**,
**150191**, **150266** and **150318**. 143954 replaces the word that opens a block: where the earlier comments write
`as opponent { … }`, this record writes `speak as opponent { … }`, also in his examples. He decided on the proposal in
comment 125107 and its full text.

Unmarked sentences are his decision as the cited comment gives it. Dutch in quotation marks is his own wording; the
English after it is this record's rendering. *(Assistant)* marks what the comment gives as his assistant's own
conclusion or wording, and *(Record)* what this record adds.

## Context

A creator has people who send messages, wants a name for a role that one of them plays, a run of lines from one person,
and things the story remembers between sessions (*Record*, after the order for the proposal, comment 125039 on #7203).
V30 [§37](../specifications/accepted-syntaxes-v30.md#37-dynamic-speaker-terms) and
[ADR 0022](0022-multi-file-scripts.md) make every speaker global, refuse to save one, and let an assignment declare a
custom property (*Record*).

## Scope

*(Record)* This record holds the decisions until they are built. V30 and the older ADRs keep their text until then; each
sentence there that a decision replaces carries a line naming this record and the issue that builds it. The change that
builds a part brings its text to V30, and removes those lines and the decision's `Not built:` line. The examples do not
compile until their part is built.

## Decision

He confirmed this example and its reading (142290, 143954):

```tease
global speaker vera { firstName: "Vera" }
let opponent = vera
say as opponent "Your turn."
speak as opponent {
  say "I win this round."
  save opponent as "lastSpeaker"
}
let last = load("lastSpeaker", default: vera)
global wins = loadAndAutosave(default: 0)
```

### 1. A speaker is an object

Not built: #7203, and #6611 for what decision 6 still names

- 17 December: "Het enige verschil is dat het een reference is in plaats van een kopie op het moment dat je kopieert.
  […] Voor de rest trek ik het in principe gelijk. […] Maar dan hoeven in de toekomst hier ook geen vragen meer over
  gesteld te worden hoe speakers behandeld moeten worden." ("The only difference is that it is a reference instead of a
  copy at the moment you copy it. […] For the rest I treat them alike in principle. […] But then in future no more
  questions need to be asked about how speakers should be treated.") (143862)
- 22 December: "een speaker is gewoon een object met als verschil dat het een referentie is in plaats van een kopie als
  je hem kopieert. En heeft al een aantal voor ingevulde properties. En voor de rest is het praktisch gezien gewoon een
  object." ("a speaker is simply an object, with the difference that it is a reference instead of a copy when you copy
  it. And it already has a number of prefilled properties. And for the rest it is, practically speaking, simply an
  object.") (143862)
- Later on 22 December, after questions whose answer was what an object does anyway: "Het is hetzelfde met een paar
  uitzonderingen." ("It is the same, with a few exceptions.") (150318)

**So the object's rule holds wherever this record or V30 §37 names no exception.** The exceptions today *(Record)*:

1. A speaker is a reference: a copy, a role and an element of a collection are the same person.
2. It has built-in fields, and `player` and `nobody` exist without a declaration.
3. It sends messages (decision 5).
4. `save` keeps who, and each session starts a speaker as made in its block (decision 7).
5. Inside its declaration, `speaker` reads the speaker's own earlier properties, which an object literal cannot (V30
   §37).

**A new exception is his decision, and he is asked for it in one form:** what the object does in the same script, why
that does not work in practice for a speaker, and the exception wanted instead. "Ben je akkoord met een extra
uitzondering? Dat mag wel gevraagd worden. Maar niet gewoon overvragen van optie A, B of C." ("Do you agree with an
extra exception? That may be asked. But not simply asking too much, option A, B or C.") Where the object's rule works,
it is built and nobody asks him (150318).

### 2. `let speaker` and `global speaker`

Not built: #7203, but for `global speaker`, which stands beside the bare declaration until that goes

- A speaker is always declared with `let` or `global`, as in `global speaker vera { firstName: "Vera" }`. The bare
  declaration `speaker vera { … }` goes: "geen alias. Absoluut geen alias" ("no alias. Absolutely no alias"), his words
  of 18 December. The importer is fixed and rerun (142290).
- There is no `id:`: the declared name is the identity (142290). *(Record)* That is so for a global speaker. Each time a
  `let speaker` is reached it makes a person of its own (150031). The owner replaced the name as identity on
  2026-12-30: a lasting ID lies under it, and the name is an alias ([ADR 0040](0040-lasting-ids-under-names.md); not
  built: #9512, #9513). A creator still writes no id.
- A role, as in `let opponent = vera`, refers to the same Vera, not a copy (142290).
- A `let speaker` lives as any `let`, so two scenes may each have a local speaker of the same name (150002).

### 3. `speaker = vera`, and reading `speaker`

Not built: #7203

- `speaker = vera` replaces the statement `speaker vera`: "Ja, een speaker is vera. Ik denk dat dat is wel het idee wat
  ik in mijn gedacht had." ("Yes, a speaker is vera. I think that is the idea I had in mind.") (142350) Decision 5 says
  what it changes.
- `speaker` can be read anywhere, not only inside a message, so `if speaker == vera` works outside a message too
  (142350).

### 4. There is always a speaker

Not built: #7203

- When the script chose nobody, `speaker` is a built-in speaker that stands for "nobody chosen". He chose this over
  `speaker` being empty (`speaker?`) (143790).
- So a creator never needs a null check for `speaker`; `if speaker == vera` is simply false when nobody is chosen
  (143790).
- The compiler only says that nobody is chosen; how that looks stays with the runtime. Today's look stays, no name and
  no avatar: "Prima doen we dat gewoon." ("Fine, we'll just do that.") (143790)
- The built-in speaker is called `nobody`, and a script can choose it: `speaker = nobody`, `say as nobody "The door
  closes."`, `if speaker == nobody`. It is an ordinary speaker and never `null` (150007).
- The built-in speaker's text fields are empty. Reading `speaker.firstName` where the compiler cannot know whether
  somebody is chosen gives an empty name and no longer stops the game (today `TSR071`) (143790).
- Where the compiler is certain that nobody is chosen, reading such a field is a compile error. He weighed a warning
  ("misschien wel praktischer", "perhaps more practical") and then chose the error: "Optie A met de compileerfout klinkt
  op zich wel goed, ja. Ik denk dat ik die wel kies." ("Option A with the compile error does sound good, yes. I think I
  choose that one.") (143790)
- A creator's own variable may be `speaker?`, like any other type, for example the last winner if there is one (143790).

This changes his decision of 13 October 2026 in V30 §37, by which a message without a chosen speaker "has no speaker,
and `speaker` in it has no value" (143790).

### 5. Who sends a message

Not built: #7203

The model is his, worked out with his assistant: "ja, leg het zo vast met die waarschuwing" ("yes, record it like that,
with that warning") (143835). In this order:

1. `say as anna "…"` decides for that one message.
2. Otherwise the innermost `speak as` block around it, as in `speak as opponent { … }`, whose messages that speaker
   sends (142290, 143835, 143954). A function called from inside the block counts as inside it.
3. Otherwise `speaker`, the default speaker.

On the wording: she has no voice, she sends a chat message (142290).

**The word `speak`.** A bare `as opponent` read oddly to him; `speak as opponent` reads best, and the two forms have a
clear job each: `say as anna "…"` is one message, `speak as anna { … }` a stretch in which she speaks. `speak` must not
become a reserved word, which was his objection to it. It is a contextual word, as `at`, `async` and `visible` are in
V30: it has this meaning only directly before `as` and is an ordinary name everywhere else. One converted Tease has a
function called `speak`, which keeps working. For a beginner, he finds it clear once known and perhaps a little
confusing at first sight (143954).

*(Assistant)* A suggestion for the proposal, not his decision: where somebody mixes the two up (`say as anna { … }`,
`speak as anna "…"`), the compile error names the form that was meant, with the author's own speaker in it (143954).

*(Assistant)* For the parser: a block that opens with `speak` cannot be read as the `as` of a question or a `save`
before it, for which the proposal's section 2 D had rules of its own (143954).

**Functions.** A function that chooses no speaker of its own speaks as whoever is chosen at the moment it is called. His
reason: several persons may have to say similar things, and some things are universal, so one function serves them all:
"een functie die gewoon werkt met de spreker die op dat moment gekozen is" ("a function that simply works with the
speaker chosen at that moment"). It holds the same for `speaker = vera` followed by `praise()`: then it is Vera
(143802).

```tease
function praise() {
  say "Good."
}

speak as anna {
  praise()      // Anna says it
}
```

**Nesting.** `speak as` blocks can be nested, also through a function: he found both forms useful, a function with a
`speak as anna { … }` block of its own and one like `praise()`. The innermost block decides who speaks; when it ends,
the block around it goes on (143802).

**Buttons, timers and other files.** Code belongs to the block it stands in, also when it runs later: a button or timer
made inside `speak as vera { … }` speaks as Vera whenever it runs, and `say as` still goes first: "deze code staat toch
in het blok van Vera. Dus dan zegt Vera dit toch." ("this code stands in Vera's block, doesn't it. So then Vera says
this.") (149937) A file called from inside a block speaks as that block's speaker, as a function does (150002).
*(Assistant)* One made outside every block has the default speaker, read when its message is sent; one made in a
function called from inside a block belongs to that block (149937).

**`speaker = …` changes the default speaker and may stand anywhere,** also inside a `speak as` block and in a function.
It is no compile error. A block goes before the default, so inside it the block's speaker goes on, and the new default
is heard once the block ends (143835):

```tease
function annaInterrupts() {
  say as anna "Wait, my turn!"
  speaker = anna
}

speaker = vera

speak as opponent {
  say "Your deal."      // opponent
  annaInterrupts()      // Anna, because of "say as anna"
  say "Well played."    // opponent
}

say "Next round?"       // Anna
```

**Reading `speaker` gives who speaks there now,** by the same order. So inside `speak as opponent { … }`,
`speaker == anna` is not yet true right after `speaker = anna`; it is after the block (143835).

**A warning** stands where, in the same `speak as` block, a `say` without a speaker of its own follows `speaker = …`,
because the creator then probably expects the new speaker. Its text (143835, the last sentence as 143954 changes it):

> `speaker = anna` changes the default speaker. In this block, `opponent` keeps speaking. Use `say as anna` or
> `speak as anna { … }` to let Anna speak here.

There is no warning where nothing in the block speaks after it, as in `if askChoice("Shall Anna take over?") { speaker =
anna }` at the end of a block (143835, shown with `askBoolean`, which `askChoice` has replaced).

This differs from the proposal's section 2 D in two points: a change of the default speaker inside a block is not
refused (143835), and a function defined elsewhere speaks as the speaker of the block it is called from (143802).

### 6. Custom fields are declared in the block only

Not built: #6611, but for a declared speaker's own fields; the player's, and the error for a list whose speakers' fields
differ in type, are not

When #6611 was put to him again, his answer was decision 1, so a custom field is declared in the speaker's block only
(143862). The assistant spelled out what that means:

- *(Assistant)* V30 [§15](../specifications/accepted-syntaxes-v30.md#15-objects)'s rules for an object hold for a
  speaker: "the object literal declares it once, with a start value, and after that it can be changed anywhere", and
  "Storing a property never adds it to an object whose literal lacks it." A custom field is declared in the speaker's
  block and nowhere else; a store, also through a role, never declares one.
- *(Assistant)* A store to a field that its speaker does not declare is handled as §15 handles it for an object (143864,
  on #6611).
- *(Assistant)* Built-in fields such as `firstName` can still be given a value anywhere.
- *(Assistant)* §15's exception for speakers and its rules in §37 go.
- The player's own fields are declared the same way, with `global` only: `global speaker player { points: 0 }`. It makes
  no second player but gives the existing one a field (150002). `let speaker player { … }` is a compile error that says
  to write `global`, since there is one player in the whole Tease (150007).
- A list of speakers whose own field has different types is a compile error, as for plain objects (150002).

### 7. `save` keeps who

Not built: #7203

`save opponent as "lastSpeaker"` keeps the reference, who it was, not the values in it (142290). **One rule holds for a
global and a local speaker,** since a guest that worked differently would give a creator two things to learn (150031):

1. `save` keeps who it is, not what the fields hold.
2. In a new session every speaker starts as made in its block.
3. A field that has to remember changes uses `loadAndAutosave`.

```tease
let names = ["Jo", "May", "Kim"]
let speaker guest {
  firstName: names.random()                // stays "Jo"
  points: loadAndAutosave(default: 0)      // remembers every change
}
save guest as "lastGuest"

// next session
let last = load("lastGuest", default: vera)
say as last "Remember me?"                 // Jo
```

- Vera's fields come from her block in the script. For a guest the runtime keeps the values the guest was made with; a
  creator sees nothing of that and writes no id. Ten guests of one declaration are ten persons. A guest that no save
  refers to any more is cleaned up (150031). *(Record)* The prototype he asked for found the rule feasible (150227 on
  #7931).
- **The block changed since the save** (150266): the guest comes back. An added field, or one of another type, gets its
  value from the block; a removed one falls away. Only where such a value cannot be worked out any more does the load
  give its default, with the warning. An object does the same, field by field, with the `default:` of its `load` (V30
  [§25](../specifications/accepted-syntaxes-v30.md#25-persistent-storage-and-keys)).
- A speaker may stand inside a saved list or object, which keeps who (150002), and in a set (*Assistant*).
- A saved speaker that is no longer declared gives the load's default, with the warning (150002). From a saved list
  `load` gives the speakers that are left, with that warning and without the default: "die Diva gebruik je alleen als er
  niks is" ("you use the default only when there is nothing"; speech-to-text wrote "Diva") (150191). *(Assistant)* The
  same holds for a set and a dict, and a list with no speaker left gives the default.

### 8. `loadAndAutosave`, in a declaration only

Not built: #7203

- `loadAndAutosave` keeps every change. It also works in a speaker's declaration, as in his example
  `global speaker vera { firstName: loadAndAutosave(default: "Vera") }` (142290).
- It stands only in a declaration (`let`, `global`, a field in an object, a speaker field), never in a later assignment.
  He first asked whether it could go anywhere, without unnecessary limits. This case convinced him otherwise: after
  `let score = 4` and `if won { score = loadAndAutosave(default: 0) }`, the line `score += 1` saves on one path and not
  on the other. "Laten we geen bugs maken en gewoon eenvoudig houden." ("Let's not make bugs and just keep it simple.")
  (142350)
- **The variable's name is the name in the storage,** for `let` as for `global`:
  `let score = loadAndAutosave(default: 0)` is stored as `"score"`. The file counts nowhere in it, since a script copied
  into another Tease has to work (150169). The owner replaced this on 2026-12-30: what is stored is found by a lasting
  ID, and the name is an alias, so a renamed variable keeps its value ([ADR 0040](0040-lasting-ids-under-names.md); not
  built: #9512, #9513).
- A creator may give another name, in the same form as `load`: `loadAndAutosave("quizScore", default: 0)` (150169).
- A name that is saved automatically has one place that writes it. A second place is a compile error that says so and
  advises another name (150169). *(Assistant)* A plain `save` under that name is such a second place; a plain `load` is
  not. Several plain `save`s under one name stay allowed. The owner's own sentence is wider: "Als je dus load en
  autosave of save gebruikt, die naam mag maar één keer voorbij voorkomen." ("So if you use load and autosave or save,
  that name may come by only once.", 2026-12-22).
- *(Assistant)* A speaker's field is stored with its owner, as `"vera.points"`; a local speaker's belongs to that person
  (150169).

### 9. Saving does not block

Not built: #7203

Saving must not block and must be efficient. His idea for that is a write-ahead log that bundles what is queued; a
better proposal with good performance is welcome (142290). The rule he then chose, "goed idee" ("good idea") (150266):

- A change counts at once in the script.
- **Stored values and the player's place in the game go into the browser's storage in one write,** at the moments the
  session is kept ([the list](../ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md)) and at `exit`, for `save` and
  `loadAndAutosave` alike. Either both are new or both stay old, so nothing is ever turned back.
- Continue goes on exactly where the player was. A crash between two writes can cost the last moments, of the place and
  the values alike; he accepts that race, and it may be repaired where that is easy.
- Full storage: the player is told to free up space, as he proposed on 8 December (87535 on #5653); the game goes on
  without storing, and stores again once there is room (2026-12-22). Otherwise the next session starts from the last
  kept moment.
- The creator's warning shows only where creators test their own Tease; nothing is sent from a player to a creator.
- He was told that the runtime side first measures whether this is fast enough.

## Not decided

*(Record)* Nothing that stood here is still open with the owner. What a build meets later follows decision 1.

## Consequences

*(Record)* When built, these texts change: V30 [§12](../specifications/accepted-syntaxes-v30.md#global-variables),
[§15](../specifications/accepted-syntaxes-v30.md#15-objects),
[§25](../specifications/accepted-syntaxes-v30.md#25-persistent-storage-and-keys),
[§37](../specifications/accepted-syntaxes-v30.md#37-dynamic-speaker-terms) and the other places that carry this record's
line; ADR 0011, 0014, 0018, 0021 and 0022 where they carry it; and the speaker, `load` and `save` entries of the
[TeaseScript reference](../TEASESCRIPT-REFERENCE.md).
