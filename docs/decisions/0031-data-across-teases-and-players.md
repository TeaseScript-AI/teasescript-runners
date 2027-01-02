# ADR 0031: Saved data across Teases, and data shared between players

**Status:** Accepted; not yet built, apart from the protected names of decision 8
**Decision source:** owner decisions, each relayed by the owner's assistant or recorded by a coordinator, cited at each
clause:

- **O**: the record of his decisions of 2026-10-25 and 2026-10-26, by its section, posted whole as comment 99201 on
  #1048 (its section 9: "All items were decided by the owner on 2026-10-25 and 2026-10-26"); round 1 on #1048 (comment
  10630) compared the first text with it;
- **59242** and **61715**: his decisions of 2026-12-01 on #1100, by point;
- on #1048: **64036**, which of those settle what; **89486**, **89488**, **89491** and **89493**, of 2026-12-09; and
  **97849**, of 2026-12-11, in which he accepted the header's `teaseId:` and `authorId:` as new syntax.

Where a later decision replaces an earlier one, the later one is cited.

Not built: #6350, the header's `teaseId:` and `authorId:` (decision 1)
Not built: #6351, `load` and `save` with `teaseId:`, `save` with `writableBy:`, Export and Import with the
permission, and the run history (decisions 2 to 4, and decision 5 but its `playerId`)
Not built: #6068, the data shared between players (decision 5's `playerId`, and decisions 6 and 7)

## Context

V30's [Script-global and cross-script data](../specifications/accepted-syntaxes-v30.md#script-global-and-cross-script-data)
reads another Tease's saved data with a read-only `loadFromTease`, and shares data between players with
`publishToPlayers` and `loadFromPlayers`, whose entries carry `participantId` and `displayName`. None of it is built, and
a Tease's saved data is kept for one player and one Tease. The owner replaced that design with the one below. His words
are quoted where the comments cited quote them, in their original Dutch with an English rendering.

## Scope

This record holds the decisions until they are built. V30 and the [TeaseScript reference](../TEASESCRIPT-REFERENCE.md)
keep their existing text until each part is built; each sentence of theirs that a decision replaces carries a line
naming this record and the issue that builds it. The change that builds a part brings its text to V30 and the
reference, removes those lines and its `Not built:` line. The examples show accepted syntax that does not compile until
its part is built. (Ruling 98580 on #1048, after `docs/DEVELOPMENT-WORKFLOW.md`, Normal flow: "V30 itself changes only
with the build.")

## Decision

### 1. Ids, and the header's `teaseId:` and `authorId:`

- A Tease is named by its **tease id**, a UUIDv7 that the Writer's Den makes when the Tease is created; on publication
  the server checks that no one else owns it (O §1).
- A **user** is anyone with an account; a user can be a creator, a player, or both (O §1). A **user ID** is a UUIDv7
  made when the account is created (O §1). A script cannot read a user ID when it runs (97849 point 2).
- Every author is also a user: an author's **author ID** is their user ID, which stays the same when the account's name
  changes (89493) and is shown on their author page (97849 point 2).
- A player's **player id** in a Tease is a UUIDv7 per player and Tease. It cannot be linked to the player's user ID, or
  to the same player in another Tease (O §1), and it is not the author ID (89493).
- `main.tease`'s header ([V30 §41](../specifications/accepted-syntaxes-v30.md#file-header)) takes two fields,
  `teaseId:` and `authorId:`. The Den writes both; the author ID is not typed, it comes from the account (97849 point
  4).
- At publication the server checks that the tease id is nobody else's. It checks the author ID against the uploading
  account, or overwrites it with that account's ID: "Dan kan dat niet vervalst worden." ("Then it cannot be faked.")
  (97849 point 4)
- When someone copies `main.tease` to start a new Tease, the Den and the server ask "new Tease or update of X?" (97849
  point 4).
- So `writableBy:` (decision 3) works the same online, standalone and locally. Only a Tease without the ids, written
  outside the Den, accepts `writableBy:` without it blocking anything, and its `save` with `teaseId:` is always allowed
  (97849 point 4), as far as the permission goes.

### 2. Another Tease's saved data: `load` and `save` with `teaseId:`

`teaseId:` makes `load` and `save` work on the saved data of another Tease of the same player, named by its tease id.
Without `teaseId:`, they work on the running Tease's own data. Both forms of `load` take it (O §2):

```text
let chapter = load "chapterState", teaseId: "019a…", default: {}
let sameChapter = load("chapterState", teaseId: "019a…", default: {})
let points = load "punishmentPoints", teaseId: "019a…", default: 0
save points + 5 as "punishmentPoints", teaseId: "019a…"
```

- `load` with `teaseId:` reads every key of another Tease of the same player; no sharing is needed. For a Tease or key
  that does not exist, it returns its `default:`, as `load` does for an absent key (O §2). It takes its type from its
  `default:` or from the declared variable, apart from the running Tease's own keys, and a stored value of another type
  gives the default with `TSW016`, as for one's own keys (owner, 2026-10-26).
- A photo reference that `load` with `teaseId:` gives can be shown in the running Tease (70129 on #5456; the assistant's
  working out). The owner found it fine in itself, and was not quite sure, that a Tease can use photos made in another
  one: "Misschien is dat juist onderdeel van het verhaal." ("Perhaps that is part of the story.", 2026-12-04).
- `save` with `teaseId:` writes a key that is writable for the running Tease (decision 3; O §2). Writing includes
  removing: `save null as "punishmentPoints", teaseId: "019a…"` removes such a key (59242 point 11). `delete` takes no
  `teaseId:` (64036 point 3).
- A `save` with `teaseId:` to a key that is not writable for the running Tease, also a key that does not exist or a key
  of a Tease the player has never played, does not write, and neither does one whose value does not fit the type of what
  is stored there (a `null` removes it, as above), since only the key's own Tease may change its type (owner,
  2026-10-26): as for a failed write, the stored value stays as it was, developer warning `TSW014` is reported, and the
  script continues (O §2). What a Tease without the ids gets for a key that does not exist is not decided (Not decided).

### 3. Who may write a key: `writableBy:`

- The Teases whose author ID is the key's own Tease's author ID may always write it with `teaseId:`, without
  `writableBy:` (89486 point 1, 89491), also after `writableBy: []` (97849 point 1). Part 2 of a story can so write what
  Part 1 saved without Part 1 being published again (89486).
- `writableBy:` is about other authors only (97849 point 1). It takes a list of author IDs, or `"everyone"` (89486
  point 2, 89491), every Tease of this player (O §2). An unknown ID matches nobody, without an error (97849 point 2):

  ```text
  save points as "punishmentPoints", writableBy: ["019b…", "019c…"]   // the Teases of these authors may write it
  save points as "punishmentPoints", writableBy: "everyone"           // every Tease of this player may write it
  save points as "punishmentPoints", writableBy: []                   // closed to other authors again
  ```

- A key saved for the first time without `writableBy:` is closed to other authors until its own Tease opens it (O §2,
  as 89486 points 1 and 3 leave it).
- A later `save` of the key by its own Tease without `writableBy:` leaves the permission as it is; only an explicit new
  `writableBy:` replaces it, `[]` to close it again (89486 point 3).
- The permission belongs to the saved value and is removed with it. A key saved again after that is closed until its
  own Tease opens it again: "Dan moet je gewoon weer opnieuw toestemming krijgen door het script." ("Then you simply
  have to get permission from the script again.") (97849 point 3)
- A `save` with `teaseId:` cannot set or replace the permission (89486 point 4). An allowed removal with `teaseId:`
  drops the value and its permission together (59242 point 11, 97849 point 3). `teaseId:` with `writableBy:` in one
  `save` is a compile error (89486 point 4).

### 4. Export and Import carry the permission

A saved-data Export carries each key's `writableBy:`, and Import restores it, so the exported format gains the
permission. The owner's reason, in his assistant's words: these are values of an interactive story, not something that
needs protecting (97849 point 5).

### 5. Run history: `getTeaseMetadata`

`getTeaseMetadata()` describes the running Tease, and `getTeaseMetadata(id)` another Tease of the same player, named by
its tease id (O §1, §2):

```text
let me = getTeaseMetadata()
say "This Tease has id ${me.teaseId}."
let history = getTeaseMetadata("019a…")
if history.sessionCount > 0 {
    let lastSession = history.sessions.last
}
```

The result has `teaseId`, the Tease's id; `playerId`, the current player's id in the running Tease, or `null` for
another Tease, so the ids themselves do not link a player across Teases; and the session history `firstSessionAt`,
`lastSessionAt`, `sessionCount` and `sessions`, as V30 describes them today (O §1, §2).
`getTeaseMetadata(id).sessionCount == 0` shows that the player has never played that Tease (O §2).

#6351 builds this decision but the `playerId` field, which #6068 builds with decisions 6 and 7 (ruling 99040 on #1048).

### 6. Entries shared between the players of a Tease

The players of a Tease share typed data through entries: each player has one entry per key. The Tease itself also has
its own entry, the shared world, under the running Tease's own id, `getTeaseMetadata().teaseId`, as `playerId:` (O §3).
An entry has these fields:

- `playerId`: the player's id in this Tease (O §3);
- `publicName`: the player's public Tease name, the name other players see on the player's entries when they read or
  claim them. It is not the forum name: the player sets it in their account apart from the forum name, and it may equal
  the forum name or be empty. It is one name per account, the same in every Tease, and a change applies everywhere
  (59242 point 14);
- `value`: what was published; `publishedAt`: when it was last published (O §3);
- `tags`: the tags it was published with, for filtering (O §3);
- `entryNumber`: the order of first publication for the key: `1` for the first player, `57` for the 57th ("you were
  the 57th") (O §3);
- `claimedBy`: the `playerId` of the player who holds a claim on it, or `null`; `claimedUntil`: the moment that claim
  ends, or `null` (61715 point 5).

A receiving script may show `playerId` when `publicName` is empty (V30's rule for `participantId` and `displayName`,
with the fields renamed: O §3, 59242 point 14). `player.alias` is the story's own name for the
player, which the script sets ([Names, titles, and presentation](../specifications/accepted-syntaxes-v30.md#names-titles-and-presentation));
to show it to other players, put it in the value, as in `value: { name: player.alias, score: 23 }` (59242 point 14).

**`publishToPlayers`** sets or changes an entry (O §3). Here `opponent` is an entry that the script claimed earlier:

```text
let me = getTeaseMetadata()
let mine = publishToPlayers(key: "pushups", value: { score: 23 }, tags: ["cage", "level: 4"])
publishToPlayers(key: "pushups", value: { score: 23 }, expiresIn: 7 days)
let written = publishToPlayers(key: "pushups", playerId: opponent.playerId, value: { score: 23, result: "lost" })
publishToPlayers(key: "pushupsTotal", playerId: me.teaseId, updateValue: current + 23, default: 0)
```

- `key:` names the entry. `value:` replaces the whole value; when two players write it at the same moment, the last
  write wins (O §3).
- `updateValue:` with `default:` computes the new value from the stored one, as below (O §3, §5; the name: 61715
  point 1).
- `playerId:` names whose entry it is: another player's, or the running Tease's own id for the Tease's own entry.
  Without it, the entry is the current player's own (O §3), and the call returns the stored entry, with its
  `entryNumber` (61715 point 3).
- A write to the Tease's own entry returns the entry as stored (O §3); 61715 changes the result only for a write to
  another player's entry.
- Another player's entry is only changed, never created (59242 point 12). `value:` is allowed only while the writer
  holds a valid claim on that entry; `updateValue:` is allowed always, since the server applies updates in order. Such a
  write returns `true` or `false` (61715 point 2), and `false` when the entry does not exist (64036 point 2). The claim
  is checked when the write is made: the claimed player's own publish may have ended it before its `claimedUntil`
  (`claimFromPlayers` below).
- `expiresIn:`, which is optional, is a duration after which the entry disappears (O §3), though not while it is
  claimed (59242 point 12). An entry whose `expiresIn:` time passed during a claim is gone when the claim ends (64036
  point 1).
- `tags:` gives the entry's tags for filtering: tag names, or names with a number such as `"level: 4"`, by the rules of
  [Tags](../specifications/accepted-syntaxes-v30.md#tags). A Tease decides which tags an entry carries, such as the
  player's toys or kinks (O §3, §4).
- `publishToPlayers` cannot write outside its own Tease: a `playerId:` from another Tease, or a tease id other than the
  running Tease's, is an error (O §3).

`updateValue:` is a formula, and `current` in it is the stored value. `current` has this meaning only inside
`updateValue:`, as `speaker` has one inside a message's text. `default:` is the value of `current` when there is no entry
yet; it is required, as for `load` (O §5). Here `score` is a number of the script:

```text
publishToPlayers(key: "pushups", playerId: opponent.playerId, updateValue: { score: current.score, result: "lost" }, default: { score: 0, result: null })
publishToPlayers(key: "best", updateValue: max(current, score), default: 0)
publishToPlayers(key: "stats", updateValue: { games: current.games + 1, best: max(current.best, score) }, default: { games: 0, best: 0 })
```

- No update is lost when players change the value at the same moment. The host compares the stored value with the one
  the formula started from; if someone changed it in between, the formula runs again on the newest value (optimistic
  concurrency) (O §5).
- Because the formula can run more than once, it must not do anything else: no `say`, no ask, and no call of a function
  that changes something. The compiler enforces this (O §5).
- Values from the script, such as `score`, are computed once, before the update (O §5).
- The result must fit the entry's type, checked as for any other stored value (O §5).

**`loadFromPlayers`** reads entries. Its result is a list, `[]` when nothing matches (O §3):

```text
let me = getTeaseMetadata()
let top = loadFromPlayers(key: "pushups", sortBy: "score", descending: true, limit: 10)
let recent = loadFromPlayers(key: "pushups", limit: 5, excludeCurrentPlayer: true, excludeClaimed: true)
let rivals = loadFromPlayers(key: "pushups", where: "level" >= 3, all: ["cage"], none: ["no-pain"])
let total = loadFromPlayers(key: "pushupsTotal", playerId: me.teaseId)
```

- `order:` is `"newest"`, the default, `"oldest"`, or `"random"` (61715 point 7).
- `sortBy:` instead sorts on a field of the value, with `descending:`; `descending: false` sorts ascending. Giving both
  `order:` and `sortBy:` is an error (O §3).
- `limit:` caps the number of entries, and `excludeCurrentPlayer: true` leaves out the current player's own entry (O
  §3); `excludeClaimed: true` leaves out the entries under a claim (61715 point 6).
- `where:`, `all:`, `any:` and `none:` filter on the entries' tags exactly as in `findImages`
  ([Tagged selection](../specifications/accepted-syntaxes-v30.md#tagged-selection)). `loadFromPlayers`,
  `countPlayers` and `claimFromPlayers` use the one tag query of `findImages`, `findScripts` and `goto tagged`, so a
  later extension of it applies to all of them (O §3, §4).
- With `playerId:`, the result is that one entry, or `null` when there is none: `total` above is the Tease's own entry,
  or `null` while it does not exist yet (O §3).
- The Tease's own entry never appears among the players unless it is asked for with the Tease's own id as `playerId:`.
  It is also not counted or claimed (O §3).
- A date filter is not added until practice needs one; stale entries are left to `expiresIn:` (61715 point 7).

**`countPlayers`** counts entries without fetching them. It takes the same filters as `loadFromPlayers` and returns `0`
when nothing matches (O §3), `excludeClaimed:` included (61715 point 6):

```text
let finished = countPlayers(key: "pushups", excludeCurrentPlayer: true, excludeClaimed: true, where: "level" >= 3)
```

**`claimFromPlayers`** takes an opponent whom no other player can claim while the claim lasts. It returns the entry, or
`null` (61715 point 4):

```text
let opponent = claimFromPlayers(key: "pushups", claimFor: 1 day, any: ["rope", "cuffs"])
if opponent != null {
    say "Your opponent did ${opponent.value.score} push-ups."
}
```

- One atomic step chooses an entry and marks it as claimed, so two players claiming at the same moment never get the
  same entry (O §3).
- `claimFor:` is required and has no default, so the maker always states how long a claim lasts (61715 point 4). When
  the claim ends, the entry is free again and another player may claim it, so a forgotten or accidental claim holds an
  entry no longer than that (59242 point 12), unless its `expiresIn:` time has passed: then it is gone (64036 point 1).
  The `claimFor:` durations in the examples are illustrations; which durations are admitted is not decided.
- `playerId:` claims one particular player again, after one's own claim ran out or while it still holds, and gives
  `null` when somebody else has them by then (61715 point 4; owner, 2026-12-01).
- To check its own claim before writing, a script compares the `claimedUntil` it got back from its claim with
  `getTime()`; there is no `claimedByMe` (61715 point 5).
- When the claimed player publishes the entry again with their own `publishToPlayers`, it is free again at once (O §3).
  A write by another player, such as a result written back, does not free it (59242 point 12). A `value:` write after
  the claim has expired gives `false` (owner, 2026-12-01).
- While an entry is claimed, `removeFromPlayers` does not remove it, and it does not expire under `expiresIn:` (59242
  point 12).
- `loadFromPlayers` still shows a claimed entry (O §3), unless `excludeClaimed: true` (61715 point 6).
- It never returns the current player's own entry, and has no option for it; `loadFromPlayers` with `playerId:` reads
  that one (59242 point 13).
- It takes the same `order:`, `sortBy:` and tag filters as `loadFromPlayers`, without `limit:` (O §3). Its `order:`
  defaults to `"oldest"`, so that whoever waits longest is claimed first (61715 point 7; owner, 2026-12-02).

**`removeFromPlayers`** withdraws the current player's own entry. It returns `true` when it removed the entry (O §3),
and `false` when there was none or the entry is claimed (59242 point 12):

```text
let removed = removeFromPlayers(key: "pushups")
```

A push-up contest in which player B claims player A and writes A's result back (O §3, with the names above):

```text
// player A: publish, and later look for the result
let mine = publishToPlayers(key: "pushups", value: { score: 23, result: null })
let entry = loadFromPlayers(key: "pushups", playerId: mine.playerId)
while entry != null and entry.value.result == null {
    say "Waiting for your opponent…"
    wait 1 min
    entry = loadFromPlayers(key: "pushups", playerId: mine.playerId)
}
```

```text
// player B: claim A only when the game starts, then write A's result
let opponent = claimFromPlayers(key: "pushups", claimFor: 1 h)
if opponent != null {
    let theirs: integer = opponent.value.score
    let done: integer = askInteger "How many push-ups did you do?"
    let result = "won"
    if done > theirs {
        result = "lost"
    }
    publishToPlayers(key: "pushups", playerId: opponent.playerId, value: { score: theirs, result: result })
}
```

### 7. Connection, local mode, and access boundaries

The functions of decisions 5 and 6, and `load` and `save` with `teaseId:`, are blocking host calls. When the host cannot
reach the server, there is no error and no crash: the Playroom shows "This Tease needs a connection to continue" and
waits, and when the connection is back, the script continues where it was (O §6; 61715 point 2; 59242 point 15 excepts
only the ordinary forms, below). An error in the script itself, such
as an invalid value, is an ordinary runtime error (O §6); a `save` with `teaseId:` to a key that is not writable is a
failed write (decision 2; O §2).

In local mode, without a server, the same functions work against what the host keeps in the browser. Other players are
then absent, so lists of their entries are empty (O §6).

In an online session without a connection, ordinary `load` and `save`, without `teaseId:`, do not wait: they go on with
the data the host keeps on the device, and the host syncs it with the server when the connection is back (59242 point
15). So does `delete`, which V30 makes the same as `save null` (ruling 61108 on #1048). A standalone Playroom keeps its
data local, as before (the owner's assignment of online play, #6068, comment 89197).

Access boundaries, V30's list with the forms of decisions 2, 5 and 6:

- current player and running Tease: ordinary `load` and `save`;
- current player and another Tease: `load` and `save` with `teaseId:`, and `getTeaseMetadata(id)`;
- other players and running Tease: `publishToPlayers`, `loadFromPlayers`, `countPlayers`, `claimFromPlayers` and
  `removeFromPlayers`;
- another player and another Tease: not allowed.

### 8. Names

- `countPlayers`, `claimFromPlayers` and `removeFromPlayers` are protected engine names beside `publishToPlayers`,
  `loadFromPlayers` and `getTeaseMetadata`, and `loadFromTease`, which `load` with `teaseId:` replaces (O §2), no longer
  is. This part is built: V30 [§38](../specifications/accepted-syntaxes-v30.md#protected-engine-names) and
  `TEASESCRIPT_PROTECTED_NAMES` in `src/language-facts.ts` (ruling 98580 on #1048, point 3).
- `current` is contextual: it is the stored value only inside `updateValue:`, and otherwise an ordinary identifier (O
  §5).
- `teaseId` and `playerId` are fields, not protected names, so `let playerId = opponent.playerId` and
  `let teaseId = "019a…"` stay ordinary declarations (O §1). So are `claimedBy` and `claimedUntil`, fields of an entry
  (61715 point 5) that V30 §38 does not list.

## Not decided

- The header (#6350's Scope): how a value is written, as text in quotes like the other fields or bare; whether the
  fields are an error in a file other than `main.tease`; what a malformed value or one field without the other gets.
- How a Tease names several authors, in `author:` and in `authorId:`, and whose Teases then count as the author's own
  (decision 3). That a Tease can have more than one is decided (owner, 2026-12-24).
- What a Tease without the ids gets from a `save` with `teaseId:` to a key that does not exist (decisions 1 and 2).
- The combinations of options of `publishToPlayers` and `loadFromPlayers` #1100 asks about that no decision settles: a
  call of `publishToPlayers` that gives both `value:` and `updateValue:`, or neither; how an explicit `playerId:` goes
  with `loadFromPlayers`' selection options (`order:`, `sortBy:`, `limit:`, `excludeCurrentPlayer:`, `excludeClaimed:`,
  the tag filters); and which other combinations are errors.
- How an explicit `playerId:` goes with the selection options of `countPlayers` and `claimFromPlayers`: no decision names
  it.
- What values `claimFor:` takes: 61715 accepted its name and that it is required, not the value 59256 proposed (an exact
  duration above zero, without an upper limit).
- The other details #1100 lists that no decision settles: the order and evaluation order of the options, and what a
  malformed tease id gives; `firstSessionAt` and `lastSessionAt` of a Tease with no sessions; whether a write to another
  player's entry changes its `publishedAt`; whether publishing again keeps an entry's tags and expiry, and its
  `entryNumber` after a removal; the default of `descending:` and where entries without the `sortBy:` field go; when
  `updateValue:`'s `default:` is evaluated, also for a missing entry of another player, and what fixes an entry's type;
  the Tease's own entry's `publicName` and `entryNumber`; whether a foreign id in `publishToPlayers` is a compile or a
  runtime error; and what a `value:` write to another player's entry gives to who never had a claim.
- Online play's, recorded on #6068 (comment 89514): co-authors, and an author who changes account; when a permission
  opened or closed without a connection takes effect, and how two such changes settle.

## Consequences

- When built, these texts change: V30 [§25](../specifications/accepted-syntaxes-v30.md#25-persistent-storage-and-keys),
  [Script-global and cross-script data](../specifications/accepted-syntaxes-v30.md#script-global-and-cross-script-data),
  [§41](../specifications/accepted-syntaxes-v30.md#file-header) and its closing summary; the reference's `save`,
  `load`, file header and data entries; the terminology of [`PRODUCT.md`](../PRODUCT.md); and the saved-data transfer
  format ([`DATA-AND-API.md`](../DATA-AND-API.md#saved-data-transfer)), which carries the permission (#6351).
- Saved data keeps a permission beside each value (#6351).
- A script that declares `countPlayers`, `claimFromPlayers` or `removeFromPlayers` gets `TSV001` now, and one that
  declares `loadFromTease` no longer does.

## Alternatives considered

- `writableBy:` as a list of tease ids (O §2): "Ik wil de Tiege-ID variant niet." (speech to text) ("I do not want the
  Tease-ID variant."); a Part 2 that does not exist yet has no id, so Part 1 could not open its key to it without being
  published again (89486).
- A `save` without `writableBy:` that makes the key read-only again (O §2), replaced by decision 3 (89486 point 3).
- A permission kept for the key while it holds no value, so that a key saved again is open again; decision 3 removes it
  with the value (97849 point 3).
- No check of an author in local mode (89488, and the coordinator's advice), replaced by the header's two fields
  wherever a Tease carries them (97849 point 4).
- An Export of values only, with the permission kept by the host (the coordinator's advice), replaced by decision 4.
- A permanent claim (O §3), replaced by a claim that lasts `claimFor:` (59242 point 12, 61715 point 4).
- `playerAlias` (O §3), renamed `publicName` (59242 point 14); `update:` (O §5), renamed `updateValue:` (61715 point 1);
  `order: "first"` (O §3), replaced by `"oldest"` (61715 point 7).
- V30's read-only `loadFromTease`, replaced by `load` with `teaseId:` (O §2).
