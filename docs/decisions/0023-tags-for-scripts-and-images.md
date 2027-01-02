# ADR 0023: Tags for scripts and images (file headers, tagged selection, and XMP image tags)

**Status:** Accepted
**Decision source:** Owner decisions in issue #572 (2026-10-04); a tag is chosen and not written, and
photos that creators share (§2 and §6; owner, 2026-12-30)

## Context

Authors pick a random script or image by what it shows: a punishment module, a bedroom photo. Legacy tease apps encode
this in folder names. ADR 0022 gave projects explicit file targets, but files had no metadata, and images had no
author-visible tags.

## Decision

### 1. File header

```tease
---
title: "Strict punishment"
author: "Mistress X"
description: "Corner time with lines, for after a failed task."
tags: "chastity", punishment: 4
keywords: "chastity", "femdom", "long session"
---
say "Your punishment begins."
exit
```

1. Every file may start with a header between two `---` lines, with one `field: value` per line and values written as
   TeaseScript literals, but for the version (rule 6). It is not YAML: indentation has no meaning, and nothing in it
   executes or reads variables.
2. `title`, `author`, and `description` are shown on the website and in an editor overview of many files.
3. `tags` drives selection inside the package. `keywords` (main file) feeds the future website catalog search and never
   affects selection.
4. The header leaves room for later catalog fields, each needing its own decision: sex toys marked absent, optional, or
   required; kinks rated by the author and matched against the player's own ratings; body or gender requirements.
5. `main.tease`'s header also takes `check: "strict"`, for the whole Tease (owner, 2026-12-30; [ADR
   0021](0021-static-types.md) rule 1.10). Not built: #7927.
6. `main.tease`'s header also takes `version: 2.0.0`, the Tease's own version, which the creator types (owner,
   2026-12-30; comment 200618 on #9524). It is no TeaseScript literal: [V30
   §41](../specifications/accepted-syntaxes-v30.md#file-header) gives its form and how two versions compare. The website
   makes sure that the published version is the script's, and not lower than the one published before (the same
   decision). Not built: the website's part.

### 2. Tags

1. Tag names use lowercase ASCII letters, digits, and hyphens. Input is normalized (`Punishment` → `punishment`). `:` is
   reserved for the number. (An agent's design, shown to the owner on 2026-10-04 and not answered.)
2. A tag may carry a number: `punishment: 4`. A valued tag also counts as present. A tag without a number makes numeric
   comparisons false (the agents').
3. A tag gets a lasting ID behind its name, so that it can be renamed and nothing breaks, and several spellings can be
   one tag (owner, 2026-12-30; [ADR 0040](0040-lasting-ids-under-names.md), which says what is open). Built in the
   language and the engine (#9808); a photo taken in play keeps the name and number alone until #9512.
4. **A creator does not write a tag, but chooses it in the Writer's Den** (owner, 2026-12-30):
   "Een creator kiest de tekst uit een menuutje en de GUI zet de tekst neer." (A creator chooses the text from a little
   menu, and the GUI puts the text there.)
   - The owner makes a list of tags beforehand. A creator can make a new one in the Den, "En dan krijgt die tag
     automatisch een ID" (and then that tag gets an ID by itself).
   - The first line in the editor is where the code begins. The Den shows the metadata somewhere else, and a creator
     sees them at the top of the file only in an export.
   - So it is after `tagged` in the code, as they were told and found a smart idea: you choose from the same list and
     see the name alone, with the ID behind it.
   - The `tease` program adds a tag too, with a command.
   - Whoever edits the file by hand can break things ([ADR 0039](0039-what-we-guarantee.md)).

   Not built. The Writer's Den is a prototype on which the owner still has to give feedback, and there it is to be
   worked in.

### 3. Selection

```tease
showImage tagged "bedroom", "punishment"                        // comma = and
goto tagged "punishment", none: ["intense"]
goto tagged "punishment" > 3 and not "public"                   // valued tag comparison
showImage tagged ("bedroom" or "bathroom") and not "outdoor"
call tagged "chastity", from: "modules/*.tease"
```

1. Inside `tagged`, a quoted name tests presence, and a quoted name followed by a comparison reads that tag's number.
2. `and`, `or`, `not`, and parentheses work as in conditions. The right-hand side of a comparison is an ordinary
   expression, so `"punishment" > minimum` reads the script variable `minimum`.
3. Selection draws from the session random generator, and catalogs are checkpointed, so restoring never draws again. An
   account or local image catalog is frozen per session (the agents'; the owner's is that a photo once chosen stays
   chosen, decision on shared photos below).
4. A `goto tagged` or `call tagged` that no file can match is a scene that is not there yet (the assistant's and the
   compiler coordinator's reading; the owner was shown files, labels and endings): a warning, and the play stops there,
   when #9564 builds [ADR 0022](0022-multi-file-scripts.md) §4.5. It then replaces the compile error of §4 for these
   two.

### 4. Lists for counting and custom logic

```tease
let pool = findScripts(from: "modules/*.tease", where: "punishment" > 3)
if pool.length > 0 { goto (pool.random()) } else { goto "fallback.tease" }
let photos = findImages(where: "bedroom" and "punishment")
```

1. `findScripts` returns script references (ADR 0022). `findImages` returns image references, which are text.
2. A `goto tagged` or `call tagged` that provably matches no file is a compile error, under the conditions in
   [V30 §41](../specifications/accepted-syntaxes-v30.md#tagged-selection). A `showImage tagged` that provably matches no
   image is a warning, since the photos may still be added, and the script goes on without an image (owner, 2026-12-30,
   #9538). A query used as a list may be empty.

### 5. Image tags

1. Image tags live in the image file itself as XMP keywords, an open standard (ISO 16684-1). Formats or tools that cannot
   embed use an `image.jpg.xmp` sidecar. A valued tag is the keyword `punishment: 4`.
2. The catalog the engine uses is generated from the images and never hand-edited, so losing it loses no tags.
3. The editor gets a tag UI that writes these keywords, so beginners never see XMP. Tags from Lightroom, digiKam,
   darktable, Windows Explorer, or Apple Photos exports carry over, because these tools write the same keywords. Folder
   names can be mapped to tags once, explicitly, at import.
4. During development a temporary server folder is scanned. Laravel stores uploaded images and their extracted tags
   later.
5. Private photos stay on the player's device unless the player consents to upload. A script can tag a photo when it is
   taken: `let photo = takePhoto(tags: ["bedroom", "punishment: ${level}"])`.

### 6. Photos that creators share: the owner's direction, not worked out

The owner told their assistant what they want (2026-12-30, 20:06Z to 20:23Z). No issue builds it.

1. A photo is stored once, in one central place on the server. Each Tease has a virtual folder that points to its
   photos, so one photo can be in ten Teases.
2. A query looks in the Tease's own photos as a rule, so that a room stays the same room. A script can also ask for a
   photo by a general tag from all that creators share, as for a room that surprises. Whoever has tagged a photo has
   done it for the other creators too, so that nobody does that work twice. No step leaves out shared photos by the
   player's limits: the owner struck it (2026-12-30). The limits that a player has hold as they do everywhere.
3. The newest list of shared photos is fetched from the server when the player opens the Tease. That it changes is
   right. They were told, and agreed, that a photo once chosen stays chosen: a player who goes on with Continue sees the
   same one.
4. An `otherwise` with a photo of one's own is practical, and no warning asks for it: "Maar ik zou er geen waarschuwing
   voor geven." (But I would give no warning for it.) While writing, the creator sees in the Writer's Den how many
   photos fit.
5. Reporting a wrong tag comes later.

Not decided: how a script asks for the shared photos, and which tags belong to the photo and which to a Tease's folder,
since today they stand in the photo itself (§5.1).

## Consequences

- Header metadata never reaches the instruction stream. Script tags enter the plan with the script catalog; image tags
  enter it as a generated image catalog.
- The canonical specification gains each part when it is implemented: V30 §41 holds the header and tag rules, and later
  parts add tagged selection, the list functions, and image tags there.
- Per-player encryption of uploaded private photos is a later decision.

## Alternatives considered

- A `metadata { tags: [...] }` block: no new delimiter, but it reads like JSON and hides the boundary between metadata
  and the script.
- YAML front matter: familiar, but unquoted strings and indentation would mean something different from the TeaseScript
  below it.
- A separate numeric field such as `tagValues: { intensity: 4 }`: typed, but one tag would then live in two places with
  two spellings.
- A hand-edited `assets.json` as the only home of image tags: simple, but losing the file loses every tag.
- Hand-numbered tags such as `punishment1` to `punishment4`: no numbers needed, but no comparisons either.
