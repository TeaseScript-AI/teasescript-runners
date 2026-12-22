# ADR 0032: Speakers are objects kept by reference, who sends a message, and what a save keeps

**Status:** Accepted; not yet built
**Decision source:** the owner's decisions of 17, 21 and 22 December 2026, which his assistant wrote from his words in
seven comments on #7203, cited by number at each clause: **142290**, **142350**, **143790**, **143802**, **143835**,
**143862** and **143954**. The last replaces the word that opens a block: where the earlier comments write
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

Not built: #7203, and #6611 for custom fields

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
- *(Assistant)* So where a question about speakers comes up, the object's rule holds, unless the difference follows from
  the reference, from the built-in fields, or from a decision of his, such as who speaks (decision 5) or that
  `save vera` keeps who and not the fields (decision 7) (143862).

### 2. `let speaker` and `global speaker`

Not built: #7203

- A speaker is always declared with `let` or `global`, as in `global speaker vera { firstName: "Vera" }`. The bare
  declaration `speaker vera { … }` goes: "geen alias. Absoluut geen alias" ("no alias. Absolutely no alias"), his words
  of 18 December. The importer is fixed and rerun (142290).
- There is no `id:`: the declared name is the identity (142290).
- A role, as in `let opponent = vera`, refers to the same Vera, not a copy (142290).

### 3. `speaker = vera`, and reading `speaker`

Not built: #7203

- `speaker = vera` replaces the statement `speaker vera`: "Ja, speaker is vera. Ik denk dat dat is wel het idee wat ik
  in mijn gedacht had." ("Yes, speaker is vera. I think that is the idea I had in mind.") (142350) Decision 5 says what
  it changes.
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

*(Assistant)* For the parser: a block that opens with `speak` cannot be read as the `as` of a question or a `save` before
it, for which the proposal's section 2 D had rules of its own (143954).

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

There is no warning where nothing in the block speaks after it, as in
`if askBoolean("Shall Anna take over?") { speaker = anna }` at the end of a block (143835).

This differs from the proposal's section 2 D in two points: a change of the default speaker inside a block is not
refused (143835), and a function defined elsewhere speaks as the speaker of the block it is called from (143802).

### 6. Custom fields are declared in the block only

Not built: #6611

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

### 7. `save` keeps who

Not built: #7203

`save opponent as "lastSpeaker"` keeps the reference, who it was, not the values in it (142290).

### 8. `loadAndAutosave`, in a declaration only

Not built: #7203

- `loadAndAutosave` keeps every change. It also works in a speaker's declaration, as in his example
  `global speaker vera { firstName: loadAndAutosave(default: "Vera") }` (142290).
- It stands only in a declaration (`let`, `global`, a field in an object, a speaker field), never in a later assignment.
  He first asked whether it could go anywhere, without unnecessary limits. This case convinced him otherwise: after
  `let score = 4` and `if won { score = loadAndAutosave(default: 0) }`, the line `score += 1` saves on one path and not
  on the other. "Laten we geen bugs maken en gewoon eenvoudig houden." ("Let's not make bugs and just keep it simple.")
  (142350)

### 9. Saving does not block

Not built: #7203

Saving must not block and must be efficient. His idea for that is a write-ahead log that bundles what is queued; a
better proposal with good performance is welcome (142290).

## Not decided

Each of these is shown to the owner before it is built. For the first that is what 143802 and 143835 say; for the others
it is the compiler coordinator's plan (143866).

- Timers and buttons made inside a `speak as` block: who sends their messages (143802, 143835).
- How saving that does not block works (decision 9), a failed write included (143866).
- What the built-in speaker of decision 4 is called, if it needs a name in the language at all (143790).
- Where the player's own custom fields are declared, now that an assignment no longer declares one (decision 6). He was
  shown the proposal's form for it and said nothing about it. *(Assistant)* It follows from the principle, and he can
  still say otherwise (143862).

*(Record)* The comments also state no outcome for these details of the proposal, so this record accepts none of them:
the scope and lifetime of a `let speaker` and whether it can be saved; who speaks in a file called from inside a
`speak as` block; a speaker saved inside a list, a set or an object; what `load` gives when the saved speaker no longer
exists; and `loadAndAutosave`'s keys, and two places that use one key.

## Consequences

*(Record)* When built, these texts change: V30 [§12](../specifications/accepted-syntaxes-v30.md#global-variables),
[§15](../specifications/accepted-syntaxes-v30.md#15-objects),
[§25](../specifications/accepted-syntaxes-v30.md#25-persistent-storage-and-keys),
[§37](../specifications/accepted-syntaxes-v30.md#37-dynamic-speaker-terms) and the other places that carry this record's
line; ADR 0011, 0014, 0018, 0021 and 0022 where they carry it; and the speaker, `load` and `save` entries of the
[TeaseScript reference](../TEASESCRIPT-REFERENCE.md).
