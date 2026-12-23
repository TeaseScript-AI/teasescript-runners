# ADR 0030: A Tease's capabilities follow from its TeaseScript and its libraries

**Status:** Accepted; not yet built
**Decision source:** Owner decisions of 2026-12-07 on #5969, relayed by the owner's assistant (comments 84946 and
84954); points 1 to 4, the compiler coordinator's and the runtime and Playroom coordinator's, agreed the same day
(comment 84951); what a library may use, and what the player agrees to: Owner decision of 2026-12-23 (comment 164539);
point 5 and what follows from it in points 1 and 4, the owner's assistant's, the same day

Not built: #5969

## Context

The host site decides which sensitive devices the Playroom's frame gets ([`SECURITY.md`](../SECURITY.md), owner
decision of 2026-11-14); which devices a Tease gets was open as "capability declaration metadata". Today the
playground's parent page, which stands in for the host site (#5456), grants every frame the devices its host's
`/launch.json` lists, of camera and microphone, whatever the Tease uses, beside the screen wake lock, fullscreen and
autoplay the Playroom itself needs (`parentLaunch`). The Playroom's camera fact (`planHasPhotoOrCameraViewInstruction`)
tells Start whether to open the session camera and leaves `askImage` out, so it is not the list below.

## Decision

The owner's words, as relayed (84946):

> **A Tease declares no capabilities by hand. The devices it needs follow from the TeaseScript it uses: a statement
> that takes a picture asks for the camera, with no boilerplate. The host site grants the frame only those devices.**

(The relayed sentence went on: "so a TypeScript library cannot reach a device the Tease's TeaseScript does not use".
That was the relaying assistant's conclusion, not the owner's, and the decision of 2026-12-23 below replaces it.)

And: "a Tease may do anything within the agreed limits, and what was not agreed, the frame cannot do. The parent page
is the gatekeeper; that is the architecture."

The owner's addition (84954):

> **The derived list of capabilities becomes part of a Tease's metadata, beside its title, description and tags.** A
> future catalogue can then show it, and a player can filter on it before starting: no camera, file upload, Web
> Bluetooth, WebUSB, and so on. That also serves a device without a camera. Whether it is stored as tags or otherwise
> is not decided, and nothing is built now.

The owner's decision of 2026-12-23, in short:

- **A library may use any device a browser offers, such as Bluetooth or a serial port, once the player has agreed.**
- **A Tease says beforehand what it needs, its libraries included,** so a player knows it before opening the Tease.
- **The player agrees beforehand to everything the Tease needs,** the camera as much as Bluetooth, whether its
  TeaseScript or a library uses it.
- **The host page has to release a device too, not only the browser.** A player who does not want one, such as
  Bluetooth, will be able to say so in their preferences (not there yet). The host then withholds it, the browser does
  not even ask, and we can promise the player that it is not used.
- **Without that device the Tease improvises, or it cannot be played;** which one depends on the Tease. As much as
  possible should keep working.
- **A device that one browser lacks is no reason to leave it out,** such as Bluetooth in Firefox.

What the coordinators and, in point 5, the owner's assistant add, not the owner's words; since the owner's examples
reach past devices, the list and its table name capabilities (84954):

1. **Where the list comes from.** What the TeaseScript uses (point 5 adds the libraries). The compiler derives it from
   the plan, not from the source: one function in `src/plan/` over the compiled plans of every file of the Tease's
   package, with one table from an instruction or call to its capability. It is an analysis over the plan and adds no
   field to it. The compile calls it and gives the closed list of capability names with the compiled Tease, so the host
   compiles nothing. The language reference states per statement which capability it asks for, from the same table.
2. **A superset, never a subset.** Every file counts, reachable or not, and an option whose value is known only when the
   script runs counts as using its capability.
3. **The condition the table rests on.** Every form that uses a capability lowers to an instruction or call that names
   it. A form that does not is a row to add, never a reason for a declaration. In `src/plan/model.ts` at `main`
   `1a4a54511f` the built forms are:

   | Form | In the plan | Capability |
   | --- | --- | --- |
   | `showCamera`, `showCamera stage` | `showCamera` instruction | camera |
   | `hideCamera` | `hideCamera` instruction | camera |
   | `takePhoto()` | `capture` instruction, `capture: "photo"` | camera |
   | `askImage(...)` | `interaction` instruction, `interactionKind: "image"`, `preparedUi.kind: "image"` | camera; file upload |

   `askImage`'s written arguments are evaluated into an object before the interaction (a `storeTemporary`), which the
   request reads, checks and completes with its defaults when it opens. `allowCamera:` and `allowFile:` are `true` by
   default: an `askImage` counts as camera unless the plan writes `allowCamera:` as the literal `false`, and as file
   upload unless it writes `allowFile:` as the literal `false`; any other value counts (point 2). No built form uses the
   microphone or another device. V30 accepts `askVideo`, `askAudio`, `askFile`, `askFiles` and `askFolder`, not
   implemented yet (#7571); each brings its rows when built.
4. **Trust.** Where the list crosses a boundary as data beside the plan, a side that holds the plan can run the same
   function and refuse a list that names more than its plan uses and its libraries name (point 5); where the host holds
   only the generated module, the list is as trusted as the compile that made both. Today the host holds the plan: the
   parent page loads the package's generated build with its plan (`loadGeneratedBuild`), and the build identity it binds
   the frame to names that plan ([The parent's port](../DATA-AND-API.md#the-parents-port)).
5. **A library names the capabilities it needs,** and they join the list of each Tease that uses it; that Tease's
   creator writes nothing for it (the owner's assistant, 2026-12-23, carrying out the decision above). The compiler does
   not read what a library's TypeScript calls, so a call to a device the library did not name, or the player refused, is
   no compile error: it gets the browser's refusal when it runs.

## Not decided

How a library names its capabilities, and how the host checks that part of the list; how a script learns that the player
refused one; how the metadata stores the list; how the list reaches the host; and what
[`OPEN-DECISIONS.md`](../OPEN-DECISIONS.md) and [`SECURITY.md`](../SECURITY.md) keep open: device switching, quality,
reload and restore, failure recovery, several devices at once, and the exact sandbox flags and frame permissions.

## Consequences

- A Tease that uses no device, in its TeaseScript or a library, gets a frame that can reach none; the parent's grant
  from `/launch.json` gives way to the list.
- A new form that uses a capability, and each of the asks above when built, adds its row to the table.
