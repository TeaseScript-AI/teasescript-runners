# ADR 0040: Things are kept by a lasting ID, and the name is an alias

**Status:** Accepted; partly built
**Decision source:** the owner's decisions of 30 December 2026, given to their assistant: the rule (about 14:17Z and
14:23Z; comment **198880** on #9457), and that it is built now and broadly (about 18:44Z; comment **199642** on #9512),
and that it is a fundamental rule for the whole platform (about 18:54Z and 19:00Z), and how a tag is chosen, made and
renamed (19:55Z to 20:06Z). Dutch in quotation marks is their
own wording (speech to text); the English after it is this record's rendering. *(Told)* marks what their assistant told
or showed them, and *(Record)* what this record adds.

Built: the compiler reads an ID behind a name in the text (#9513;
[V30 §14](../specifications/accepted-syntaxes-v30.md#lasting-ids)) and in the name of a file or folder (#9806;
[V30 §29](../specifications/accepted-syntaxes-v30.md#29-script-files-and-paths)), a tag is found by the ID behind its
name (#9808; [V30 §41](../specifications/accepted-syntaxes-v30.md#lasting-ids-of-tags)), and a saved script reference by
its file's ID (#9832; [V30 §29](../specifications/accepted-syntaxes-v30.md#29-script-files-and-paths)). Not built: an ID in
a storage key (#9513) and the rest of what a save finds (#9512). No issue builds it yet for the list of tags, for the
things a player has or for their settings.

## Context

A name is all there is today. Whoever renames a key, a file or a function in a new version cuts it off from what players
saved. The owner wants "gewoon een robuust onderliggend systeem" ("simply a robust system underneath"), in which it is
easy to change things and to change your mind.

Earlier, on functions kept in a save, they had asked for something smarter than starting over after a rename. A line in
the file with its first name they found "niet echt een elegante oplossing" ("not really an elegant solution"). They
pointed to what they had worked out for work outside the editor: it goes through the `tease` program, without Git.

## Decision

### 1. What we store has an ID that never changes, and the name is an alias for it

"eigenlijk wil ik dat dat in het algemene regel is, gewoon stabiele ID's onder dingen en dat de naam gewoon een alias
is" ("actually I want that as the general rule, simply stable IDs under things, and that the name is simply an alias").
The reason: "dat gaat vaker [gezeik] opleveren als je de naam zelf de ID wordt" ("it will more often give trouble when
the name itself becomes the ID"). After a rename the save finds the thing by its ID.

**What in a script has one.** They were unsure where it is practical and of use to a creator, and asked. *(Told)*
Everything a save refers to, since only a save outlives the script:

| Has an ID | Needs none |
| --- | --- |
| Files, scenes and folders | Ordinary variables and parameters: the editor changes the name throughout the script |
| Functions, since a save can hold one | Objects that are not saved |
| Classes, and the fields they keep | Labels within a file |
| A variable that saves itself, and speakers | |

- **An ordinary variable** needs none, in their own words before that: "Ik denk niet dat iedere variabele per se een ID
  onderliggend nodig heeft" ("I do not think that every variable necessarily needs an ID underneath"). *(Told)* A
  variable in which a thing of a class is made does have one, since that is how the thing is found again ([ADR
  0038](0038-how-a-class-is-written-and-extended.md), decision 5).
- **What was saved before there were IDs** stays the player's. *(Told)* They keep their points, since the name is an
  alias and did not change. *(Record)* Such a value is found by its name once, and by its ID from then on (comment
  200674 on #9518).
- **A key written as text,** as in `save score as "points"`, has one too: it was their own example of a name with an ID
  behind it. *(Told)* That can be, since such a key stands literally in the script.
- **A class:** renamed, all that is kept under it moves along, they said themselves.
- **A variable that saves itself, and a speaker:** they were asked whether the ID may hold there too, in place of their
  decisions of 21 and 22 December, by which the name counted. "Ja, het lijkt me goed inderdaad dat ID, dat idee had ik
  toen nog niet, dus daarom heb ik dat toen niet meegenomen." ("Yes, that ID does seem good to me; I did not have that
  idea then, so that is why I did not take it into account.") It replaces that part of
  [ADR 0032](0032-speakers-as-objects.md), decisions 2 and 8. *(Told)* A script copied into another Tease still works:
  the variable gets a new ID there.

### 2. The name and its ID stand together, in the thing itself

Whoever reads the plain text sees at a glance which name belongs to which ID, at files as well. In the editor the
creator sees and writes the name alone. No separate file is needed that says which belongs to which; one for speed may
exist, as long as it can be built again when it is lost.

*(Told)* They were shown this sketch, and the same form at an enum just before they said to build "Deze manier van ID's"
("this way of IDs"):

```text
let points~k3x9m = loadAndAutosave(default: 0)
points += 1
```

*(Told)* The ID stands once, where the name is made, and nobody types it: our tools put it there. It has five signs,
small letters and digits. The owner had thought of about five random letters, digits or other signs, "groot genoeg dat
er geen conflicten gaan ontstaan" ("large enough that no conflicts will arise"), perhaps with a check whether it exists
already.

### 3. It is a fundamental rule for the whole platform

"Ik denk dat het gewoon een fundamentele regel moet zijn dat wij dingen opslaan met ID's in plaats van alleen maar op
naam." ("I think it simply has to be a fundamental rule that we store things with IDs instead of by name alone.") When
we decide to rename something, or to correct a forgotten capital, the ID stays and only the name changes.

- **Files and folders,** and so photos, which are simply files in a folder.
- **Tags, in the same way as in a save:** the tag's name, the `~`, and a code of a few signs, so that no two clash. When
  a tag is renamed on the platform and a script does not go along, the script still knows by the ID that it is the same
  tag.
- **A tag is chosen from a list and not written,** and a new one gets its ID at the moment it is made ([ADR
  0023](0023-tags-for-scripts-and-images.md) §2). Its name changes in one place, on the platform: "En de naam van een
  tag verandert alleen op het platform, dat vind ik een goed idee. We hebben één centrale plek waar we dat beheren."
  ("And the name of a tag changes only on the platform, I think that is a good idea. We have one central place where we
  manage that.") After a rename the editor shows the new name, which it finds by the ID. Asked whether there is one list
  of tags for everybody, and none that belong to one creator, they found that logical.
- **Several spellings of one tag can get the same ID,** and so be brought together: one with a space and one with a
  hyphen, for instance. Different tags could be brought together so later too, an idea that seems useful to them.
- **Things a player has,** such as the toys that they will be able to name in their account. A script can then say which
  things it needs, and the catalog can use that later. The concept itself need not be worked out now ("Maar dat hoeven
  we nu niet uit te werken, het hele concept").
- **A player's settings,** such as the limits and kinks that they will be able to set later.

These show how wide the rule goes, not where it stops.

### 4. It is built now

"laten we dit daanwerkend gaan maken. Deze manier van ID's en zo. En ook dat hele, niet alleen met saves, dat dat ID
wordt gebruikt, maar ook met de bestanden en zo." ("let us really make this, this way of IDs. And not only with saves,
but with the files and so on too.") The IDs are to work broadly, also for tags and photos. The reason: "Om het gewoon
één keer goed te krijgen" ("to simply get it right once").

## Not decided

- **Where the ID of a picture's tag stands.** *(Record)* Today such a tag is an open keyword in the file, which other
  programs read and write too ([ADR 0023](0023-tags-for-scripts-and-images.md)), so a keyword from a photo program comes
  in without an ID and from no list. The owner was not shown this with their choice of one list.
  Built since (#9808): the ID stands behind the name in the keyword, and a keyword without one goes by its name.
- *(Record)* **How a tag's ID differs from the others.** With one list of tags for everybody, one ID has to be the same
  in every Tease. The owner was told before that an ID need only be unique within a Tease, and that a script copied into
  another Tease gets new ones; for a tag neither can hold. A tag's name may hold no space and no `~` today.
- **Two tags that turn out to be one, and tags under a parent tag:** later, and perhaps on the platform and not in the
  tag.
- **What becomes of the rules that rest on a name.** *(Record)* Another Tease reads saved data by its key ([ADR
  0031](0031-data-across-teases-and-players.md), decision 2); a name that is saved automatically has one place that
  writes it, and a speaker's field is stored as `"vera.points"` (ADR 0032, decision 8).
- **The exact form in the text.** They saw the sketch, and no choice between forms was put to them. Whether the ID
  stands once or at every use in the raw text they were told they need not choose.
- *(Record)* **Where the ID of a key written as text stands,** since several `save` and `load` lines may write the same
  key.
- **A key that is worked out in play,** as `"dish.${name}"`. *(Told)* That cannot simply have one.
- **How a script that picks from a folder, as `call "rooms/*.tease"`, goes on working** when the folder is renamed. They
  thought of the ID in the name of the file and of the folder, so that the two stay together, also when files come from
  outside.

What happens when somebody takes out or copies an ID by hand follows
[ADR 0039](0039-what-we-guarantee.md): best effort, no guarantee.
