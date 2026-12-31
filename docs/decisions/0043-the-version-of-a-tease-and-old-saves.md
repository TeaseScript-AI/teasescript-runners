# ADR 0043: The version of a Tease, and the saves of an older one

**Status:** Accepted; partly built
**Decision source:** the owner's decisions of 30 December 2026, given to their assistant: `lastVersion` (19:32Z; comment
**199893** on #9524), what happens around an update (20:36Z; comment **200202** on #8390), the version in the script
(22:23Z; comment **200618** on #9524), when a save is up to date (22:33Z and 22:34Z; comment **200673** on #9530), and
no copy (23:25Z; comment **200960** on #9524). Dutch in quotation marks is their own wording (speech to text); the
English after it is this record's rendering. *(Told)* marks what their assistant told them, *(Assistant)* its reading of
their words, and *(Record)* what this record adds.

Not built: #9524 for decision 3, the save and the record it moves; what publishing checks (decision 1); #8390 for
decision 5. Publishing does not exist yet.

## Context

A creator publishes a new version, and players come back with what they saved in an old one. A renamed thing is found
again by its lasting ID ([ADR 0040](0040-lasting-ids-under-names.md)). The rest, such as a level that now begins higher,
the creator does by hand. A rule by which the engine takes from the save what the script wrote, and the rest from the
new script, was explained to the owner, and they do not want it: "dit is nou precies die magie die één keer voor
verwarring gaat veroorzaken" ("this is exactly the magic that will cause confusion some day").

Their own idea was that a script can ask which version a save is from, so that a piece of code runs once at an update
and puts the save right. SexScript had nothing for it, so there the creator of a Tease had hacked it in; here it is to
be part of the language.

The example does not compile until decision 3 is built:

```text
---
version: 2.0.0
---
if lastVersion < "2.0.0" {
    say "You can earn points now."
    let bonus = askBoolean "Do you want five points to start with?"
    if bonus { save 5 as "points" } else { save 0 as "points" }
    save "2.0.0" as "lastVersion"
}
```

## Decision

### 1. The creator types the version, at the top of the Tease

`version: 2.0.0` stands in the header. "Dus ja, de creator zet het er zelf neer." ("So yes, the creator puts it there
themself.") Where a Tease is published, in the Writer's Den, we see to it that the published version is the one in the
script, and that it is not lower than what is published already.

- *(Told)* The same number cannot be published twice either, since what is published no longer changes.
- *(Told)* `2` is the same version as `2.0.0`.

### 2. `lastVersion` is the version of the player's save, and there is no `update` block

"Ik denk dat last version is in principe genoeg, want die updateblok schrijft de creator zelf. Die zorgt gewoon met een
if-statement, maakt hij er gewoon zelf een updateblok van." ("I think that last version is enough in principle, since
the creator writes that update block themself. They simply make an update block of it with an if statement.") The owner
left the name to us.

- *(Told)* One `if` for each version, from old to new, so whoever missed three updates goes through all three.
- *(Told)* It keeps its value for the whole session, also after a save. A new player has the current version, so no such
  `if` runs for them.
- *(Told)* It is compared as a version and not as text, so `"9.0.0"` comes before `"10.0.0"`.
- *(Told)* Two mistakes are errors: a test against a higher version than the Tease's own `version:`, since everybody
  would then get the update when the creator forgets to raise it; and `lastVersion` without a `version:` in
  `main.tease`, where the error names the line to add.
- **An example in our documentation shows how to write it.** *(Told)* Ask first, then all `save` lines below each other:
  a player who leaves at a question then has either the whole update or none of it. Saves without a wait between them
  are to go in one write already ([ADR 0032](0032-speakers-as-objects.md) decision 9). A creator can still write it
  wrongly, and that is accepted: "Daar kunnen wij niet heel veel invloed op hebben." ("We cannot have very much
  influence on that.")

### 3. A save is up to date when the creator says so with a save, and otherwise at the first save

This is the owner's own proposal, in place of the two that were put to them. "De creator schrijft het zelf op wanneer
met een save-actie, dan heeft de creator dus gezegd vanaf nu is de update succesvol geweest. […] En als de creator dat
niet doet, dan doen wij dat gewoon bij de eerste succesvol een save." ("The creator writes down when, with a save, and
so has said that the update succeeded from now on. And if the creator does not, we simply do it at the first successful
save.") So a creator can save something else first, and still be sure that the update has run as a whole.

- **Whether the script has such a line decides which of the two it is.** "Zolang dat niet gedraaid heeft, heeft hij niet
  geüpdate." ("As long as that has not run, it has not updated.") In a script with the line, saving something else,
  such as a counter of visits, therefore does not make an old save up to date.
- **The version of a save only goes up,** never down. *(Record)* A `save` of a version that is not higher changes
  nothing and is no error (comment 200686 on #9524).
- *(Told)* The line is an ordinary save, `save "2.0.0" as "lastVersion"`. It counts from the next session on, since
  `lastVersion` keeps the value of the start. A version above the Tease's own `version:` is refused.
- *(Told)* So `lastVersion` is the last update that ran, and can be older than the version the player last played. The
  tests stay right.
- *(Told)* A creator can forget the line in one of several pieces. The player then gets that news once more, until a
  later piece raises the version. The compiler can warn of it.
- *(Assistant)* A save without any version counts as older than every version. This was not put to the owner.
- *(Assistant)* In a script without the line, a session that saves nothing is up to date at the end of the story. The
  owner heard this only as part of the proposal that theirs replaced.
- *(Record)* The runtime coordinator's repair, so that a new player does not get the old players' update the next time:
  a new player's first save records the current version, in a script with the line too (comment 200744 on #9524).

### 4. `lastVersion` cannot be copied into a variable

`let from = lastVersion` is an error that says to use `lastVersion` itself. "Dus ik zou zeggen laten we kopiëren van
Last Version gewoon voorkomen." ("So I would say, let us simply prevent copying Last Version.") *(Told)* The copy would
be ordinary text, and `"9.0.0" < "10.0.0"` is false for text, so a player would miss the update and nobody would notice.

- *(Told)* Comparing it, `say lastVersion` and `"${lastVersion}"` work.
- *(Record)* `load("lastVersion")` and `delete "lastVersion"` are compile errors too, by the compiler coordinator's
  ruling (comment 200739 on #9524). When the owner proposed decision 3 they thought of reading it with a `load`.
- **`==` and a `switch` work too,** which they named as the way for whoever does want to do something with it: "Dan kan
  hij hem gewoon vergelijken in een switch, eventueel, en dan afhankelijk van de switch actie ondernemen" ("Then they
  can simply compare it in a switch, perhaps, and act depending on the switch").
- *(Told)* Not chosen: a version as a kind of value of its own, as a date is. It is much more work for something that is
  hardly ever needed, and can still come later without breaking a script. The price of what was chosen is an exception
  to how variables work.

### 5. Around an update: a snapshot, a try with old saves, and a warning

Three points that their assistant put to them, of which the first two were their own ideas: "Ja, dat klopt inderdaad
alle drie." ("Yes, all three are right indeed.")

1. **A player can go back to the version before.** Before the new version begins, the player's whole save is kept as it
   was *(Told)*: "dat is gewoon een snapshot van dat moment gewoon voor de update" ("that is simply a snapshot of that
   moment, just before the update"). Whoever goes back gets the old version with that snapshot. *(Told)* What was played
   since the update is lost, and the player is told so beforehand. It is for players for whom an update gives trouble:
   they go back easily, and can try the update again once it is mended.
2. **The creator can try the update with old saves, before publishing.** *(Told)* At the press of a button, GOD, our
   autoplayer, plays the old version, opens those saves in the new one, and tells where it goes wrong. The owner wants
   creators to have a good way to test that an update does not break old saves.
3. **Publishing warns where an old value will not be read.** *(Told)* It compares the two versions. Where `sound` was
   `true` or `false` and is now text, the old choice is lost at the next `save` without anybody noticing. It is a
   warning and no error.

*(Told)* All three stand in the building plans for publishing, and are ready before the first update reaches real
players.

## Not decided

- *(Record)* How many snapshots are kept, and whether it is the player who starts the update again once it is mended.
- *(Record)* **Where in the Writer's Den the creator types the version.** The Den does not show the header in the code
  ([ADR 0023](0023-tags-for-scripts-and-images.md) §2); the owner said both on the same evening, and was not asked how
  they go together.
- *(Record)* Whether `lastVersion == "2.0"` holds at `2.0.0`. The owner said that `==` simply compares whether the text
  is the same; they were told afterwards that `2` is the same version as `2.0.0`. The compiler coordinator has `==` and
  `case` compare as `<` does (comment 200960 on #9524).
