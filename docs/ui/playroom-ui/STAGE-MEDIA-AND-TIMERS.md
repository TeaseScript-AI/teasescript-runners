# Playroom UI stage and media

The Stage and its media presentation, and the right timer and background rail.
[`LAYOUT-INPUT-AND-THEMES.md`](LAYOUT-INPUT-AND-THEMES.md) and the authority and evidence rules of the
[overview](../PLAYROOM-UI.md) apply to it.

## Stage and media presentation

The stage is a dedicated structural surface above the transcript in the main content column and remains present even
when no media is active. An empty stage shows its normal background/ambience rather than collapsing and expanding the
transcript into that space.

The Playroom currently starts with a 60% stage / 40% conversation split. A keyboard-accessible horizontal handle lets the
user adjust the division; only its compact centered grip starts a drag. The composer grows inside the conversation
allocation. The chosen split survives viewport resizing for the current mount. The starting ratio and 20% minimum per
panel remain provisional visual baselines.

The Stage shows the persistent Stage image set by `showImage`, or its empty look after `hideImage`. An active Stage
video temporarily occupies the Stage over that image; when the video ends or is stopped, the image is visible again
([§22](../../specifications/accepted-syntaxes-v30.md#22-stage-image-audio-and-video)). Presentation follows canonical
runtime Stage and media state; browser media callbacks are observations reported to the runtime, not settlement.

A script can show the user what the session camera sees, for example to get into frame before a photo it announces, with
`showCamera` in a floating window or `showCamera stage` over the Stage image, and hide it with `hideCamera`
([§22](../../specifications/accepted-syntaxes-v30.md#camera-view)). The camera view is only a preview: it has no capture
control, and the script alone takes photos with `takePhoto()`. It shows a live image at the camera's aspect ratio,
without a visible label, mirrored (selfie view) by default, except a camera the browser reports as facing back, which is
not mirrored, as in camera apps. Captured photos are never mirrored. Its controls sit in the view's lower left corner,
clear of the Playroom's top controls over the top of the Stage and of the timer rail along its right side: a mirror
button switches the mirroring off and on while the Playroom is mounted, and where the browser reports two or more
cameras, a Switch camera button beside it selects the next camera in the browser's order, wrapping around, so a phone
flips between its front and back cameras. Its accessible name says which camera comes next where the browser reports
that, such as "Switch to back camera", and is "Switch camera" otherwise. A camera switched to starts from its own
mirroring default. The script keeps running.
The Playroom remembers the chosen camera in this browser, like its [settings](OPEN-TOOLS-AND-CHANGE-SETTINGS.md#playroom-settings).
[The security model](../../SECURITY.md#accepted-pending-action-boundary) states when the session camera is requested,
how long it is kept and how its stream is recovered. While it is recovered, the view keeps its last picture and
`takePhoto()` waits; once the camera is permanently unavailable, later captures give `null`. Without an available camera
the view is not shown. In the window it floats over the Playroom
with a slim title bar. Like a desktop window, the user drags it anywhere and resizes it from any edge or corner, keeping
the camera's aspect; focused, the arrow keys move it and + and - resize it. It floats in the whole Playroom, so showing
or hiding the tools sidebar never moves it: it lies over the docked sidebar, and the narrow layout's drawer slides over
it. It keeps its place while the Playroom is mounted, also when the script moves the view to the Stage and back. Over
the Stage, the view covers the Stage image, which stays loaded underneath, and the Stage takes the camera's aspect until
the view goes. The Playroom's camera view is the only one: the browser's own picture-in-picture is not offered for it.

Media playback is script-controlled. Audio and video elements show no native browser controls, and the Playroom offers
no seek, scrub, pause, or skip control of its own: playback the runtime did not command would make reported progress
disagree with the canonical timeline. A progress indicator may extrapolate between reports for display only. Whether
users may ever control playback is open; if accepted, such controls send typed host input to the runtime rather than
acting on the media element
([`runtime/TIME-AND-MEDIA.md`](../../runtime/TIME-AND-MEDIA.md#stage-image-and-media-playback)).

The trusted host resolves authored package-relative references, such as `sounds/bell.mp3`, to playable sources; the
runtime keeps them opaque, and arbitrary external URLs are not resolved. The development package folder holds every
image type that a current browser shows (`PACKAGE_IMAGE_TYPES` in `playground/package-folder.ts`); a file of another
type is left out. The owner would like every image format a browser shows to work and be fast, the modern ones included,
unless a format brings a real problem (2026-12-21, #7727). An audio reference the host cannot resolve, or that the
browser cannot load, is reported as a failed load; a Stage image that does not resolve, or that the browser cannot load
or decode, leaves the Stage empty. The Playroom plays audio; a `playVideo` request is reported as a failed load ("Video
playback is not supported by this Playroom yet."), so the script continues with the runtime's warning. Each such package
file is a warning [Playroom notice](START-RESUME-AND-END-A-SESSION.md#playroom-notices), once per session and authored
path, in one short line the player cannot act on: "An image could not be shown.", "A sound could not be played." or "A
video could not be played." (#5823). Its Technical details name the path and the problem, and for audio and video the
file and line of the play that started them, for example "images/hall.jpg: not found" or "sounds/bell.wav: could not be
loaded (main.tease, line 4)". Audio that loaded and then fails while it plays, as when the browser's audio output
errors, has "could not be played" there instead, and the script goes on as after a failed load: a source that loaded and
then could not be played is a different event from one that never loaded (the owner's decision of 2026-11-09). A video
that does resolve gets no notice, since only video playback itself is missing; captured photos, chosen images, and
stored files are no package files and are never reported. A stored file that is not an image, such as SVG or HTML from
`fileFromBase64`, is never shown, and stored audio and video are not played
([stored files](../../runtime/VALUES-AND-STORAGE.md#stored-files)). An authored Stage image has no alternative text yet.
Explicit transitions and custom stage rendering are not yet implemented in the Playroom; the development preview's Stage
media picker can override the Stage for layout comparison.

While the script waits for a sound, to load or to end, and the sound does not play on for ten seconds, the Playroom gives
it up (#8567): the notice above shows and the script goes on. A sound on a slow line that needs longer before it plays is
given up too; for one whose start the browser refused, the ten seconds begin when the player enables audio. Within the
ten seconds a sound that the network lost before it had loaded, or for which the host answered an error of its own
(5xx), is asked for again, as the browser is back online and at intervals of 1 s growing to 5 s (#8191); where the host
has the file, it is asked for once more at once. A file the host does not have, or that fails twice while the host has
it, is given up at once. After ten seconds were waited in vain, and until a sound has loaded, a load that fails is not
asked for again, so a player without a network waits ten seconds once. For half a minute each further play of a sound
given up after ten seconds fails at once, so that a beat whose file does not come leaves the question beside it
standing.

Standard image/video-like presentation:

- defaults to `contain`, keeping the complete media visible within the allocated stage;
- centers media within the stage unless an accepted media capability explicitly positions it otherwise;
- places the Stage and the transcript in one background: a single layer behind both, in which the media and the chat
  both sit. The background has no separate Stage or chat colour and no fade that marks where the Stage ends.
  Media-derived colour and decorative effects, such as a glow or vignette, belong to that one background, centred on
  or around the media, and stay pointer-neutral; text and controls on it keep readable contrast. Readable contrast is
  required once a change has settled; a short colour transition, such as the photo fade, may pass through lower
  contrast. An accepted author/media capability may still provide an explicit stage/background presentation. Tool
  panels and Playroom controls keep their own materials. Stage and transcript remain separate regions with separate
  content and scrolling ownership;
- uses a direct replacement as the Standard default transition; V30 `fade`/`crossfade` belong to the future layered
  scene and are not part of the Stage image and media foundation;
- does not add duplicate filename, fit, or scene-information captions merely because those values exist elsewhere.

The Stage image colours the play area's background: the photo decides the hue and colourfulness, from one of its
swatches for
the current mode, and the Playroom's own tones per mode decide how light each surface is, so text keeps its contrast. The
Photo colour family A/B test chooses the swatch: A, the Vibrant family (DarkVibrant in dark mode, LightVibrant in light
mode, else Vibrant); B, the Muted family in the same way; C, the default, a Vibrant-family swatch only when it covers at
least the set share of the photo's measured pixels, else a Muted-family swatch that does, else the largest of them, so a
small detail does not colour the Playroom. A photo without a swatch of that family takes the other family's, the larger
Vibrant one first. The play area is the top bar, the Stage, the conversation, the composer and the timers' rail, with
what is drawn in place there (#6860); the tools' sidebar and drawer and every dialog, sheet, menu, popover, tooltip
and toast keep the theme's colours, as on a page without a photo. The photo colours the background alone, and the rest
of the play area keeps the mode's colours. Under the Controls tint A/B test's B, the controls keep their tint from the
theme's accent
([Default themes](LAYOUT-INPUT-AND-THEMES.md#default-themes)). The background is deepest in colour around
what the Stage shows: the photo, or an image request's preview or the camera view over it, which keep the photo's
colour; without any, the middle of the Stage. Towards its far edges it darkens in dark mode and pales in
light mode. With the Photo accent A/B test's A,
the accent (Send, the preselected ring, and the other accent marks) takes the photo's hue too; B, the default, keeps the
theme's accent, as does a photo with too little colour; the accent is one for the whole page. A grey photo makes the
background neutral at the same tones. Without a Stage image, also when one fails to load, the theme's own colour
for the mode applies, at the
same tones and up to the same colourfulness as a photo's. A new photo and its
colour appear together: while the photo is downloaded once, decoded, and measured, the previous photo and its colour
stay, and then the photo and the colour change at once. If the colour is not ready shortly after the photo is, the
photo shows with the previous colour, and its own colour follows. After Start, the Playroom downloads every Stage image
the script names, by its path or as a candidate of `showImage tagged`, into its Cache Storage and measures it, in the
background, one at a time and starting none while the Stage waits for a photo; such a photo then shows from that copy
without a new download, and where its colours are still kept it only needs decoding. An image path the script computes
while it runs is downloaded into the cache when it shows. Of the images the script names, in the order it first names
them, the one after the photo shown is also decoded ahead, after any photo the Stage waits for. It and the photos shown
before are kept decoded, as far as the browser keeps the decode, while the script names them and until the session ends:
at most two within 16 MiB (a file's length and 4 bytes a pixel), the oldest let go first, and files from the cache only,
whose size the measuring gives: from the JPEG header where it can be read, otherwise from a decode at full size in the
measuring worker. An animated image is priced by its first frame, the one a decode ahead makes ready. An image the
worker cannot decode, such as SVG or any image in a browser without WebCodecs' `ImageDecoder`, decodes when it shows.
Otherwise the Playroom keeps in memory the file only of the photo the Stage shows or prepares, and the colours of recent
photos. A file the cache takes anew after another script left it out is measured anew. The Playroom empties its cache
when a newly opened page loads a script, so a later visit downloads changed files again, and keeps only the images a
script names when another script starts. Without Cache Storage, as outside a secure context, a photo is downloaded and
measured again each time it shows. When the browser does not let the Playroom read an image's pixels,
the previous photo's colour stays; a camera view or an image request's preview over the Stage does not change it. The
Playroom reuses recent image measurements, also when the photo colour family or its share changes. Whenever the photo
colour changes (to the first photo's colour, from one photo's colour to the next, back to the theme's colours, and with
a mode change), only the background fades, from the colour on screen, so a change during a fade goes on from there:
the old colour fades out
over the new one, blending in sRGB, and with a mode change the vignette fades beside it; the other colours change at
once with a mode or contrast change, and the Photo accent's A switches the accent in one step as the photo shows. One
more A/B test sets the fade, its B as in Milovana's player: Photo colour fade time, 0.6 s (A), 0.3 s (B, the default)
or Off (C). Off and reduced motion remove the fade. The colours are measured as node-vibrant measures its swatches
(`player/theme/node-vibrant/`).

The owner's idea for loading images, still to be worked out: first what is needed now, then the predicted next image, or
every one that can come next where an `if` branches, then the rest at low priority in the background, so that play goes
on when the connection drops. Loading every image the script uses is the choice for now. Videos should load in the
background too, probably as an option for the player; that is not decided (owner, 2026-10-14; #1125).

Accepted future background/foreground/overlay media, canvas, and custom stage rendering should replace stage content
without changing the surrounding Standard Playroom geometry. Per-asset fit/background/transition metadata may be needed
for randomly selected assets, but exact author-facing media metadata/API remains owned by the media contract rather than
filename conventions in this UI specification.

## Right timer and background rail

The Playroom's right timer/background rail is an overlay at the Playroom's right edge, not another tool panel. Timer and background-control
content have separate overflow owners. Presentation remains separate from runtime action/lifecycle ownership; fixture
content in the development preview does not create a second runtime model.

### Timer presentation

The Standard Playroom supports three timer-presentation classes:

1. **visible timer**: circular timer with actual remaining time and determinate elapsed-progress ring;
2. **mystery timer**: the same visible timer vocabulary, but the center displays `?` and the accent ring uses a stable
   indeterminate/loading-style rotation rather than exposing duration or progress;
3. **hidden timer**: no timer UI at all and no visible hint that a timer exists. Accepted blocking `wait` is the
   simple hidden blocking case; future non-blocking timers may likewise request hidden presentation.

A visible blocking timer and a visible non-blocking timer use the same visual vocabulary. Presentation must not reveal
whether script execution is blocked. Multiple visible timers may coexist: only one blocking timer can own the foreground
path at once, but background timers may add further visible timers. A visible timer may have an authored label. A lone
unlabeled visible timer need not display one; when multiple visible timers coexist, unlabeled visible timers receive
generic labels from visible presentation order (for example `Timer 1`, `Timer 2`). Internal IDs and hidden timers must
not leak through those labels. The accepted generic-label baseline places the label inside the timer below its time/value.
Stable generic numbering as timers enter and leave remains open tuning.

Normal timer text is:

- below one hour: `m:ss`;
- one hour or more: `h:mm:ss`.

From ten minutes up the digits get smaller the longer the time is, so that they stay inside the ring's track, above a
name of up to three lines too. The name does not move for it (#7253).

The determinate ring represents elapsed fraction. It moves evenly, each step in the frame whose time gave its place,
from the same reading of the clock as the digits; a long timer moves when its shown second changes. Its measure: a step
of one pixel of its travel, at most 30 and at least one a second; with reduced motion, four a second. At rest the clock
wakes for what a timer shows: a step of its ring, or the second its digits change, in the frame whose time gives its
place. It leaves a mystery, paused or interrupted timer alone, and sleeps while scene time stands still, as at Debug's
step; such a timer shows the time it stands at (#7512). The browser decides when a frame comes, and two changes can fall
close together, so a frame beside a visible step can run for nothing; that is no fault (owner, 2026-12-21). Its backing
blurs the backdrop once, its edge feathered by a mask reaching 3px past the timer's box; it fades all the way round
wherever the rail has the timer's room, which a Stage that ends at the timer does not leave (#7145, #7278, #7467).
Current horizontal and vertical space conditions select
the compact timer together: either constrained condition uses `96px`. With comfortable space, usable viewport widths
from `2240px` use `192px`; other comfortable widths use `128px`. The rail is `156px` wide with compact/ordinary timers
and `192px` with the large timer. Diameter and rail width are separate provisional layout values; no outside halo shadow
or its former reservation is restored.

Timers currently form a vertical collection in the stage overlay, including compact presentation. Their typography and
material remain visual baselines. A timer disappears when its visible action/lifecycle no longer requires presentation;
runtime lifecycle wiring is separate from the development fixtures.

When exactly one visible timer exists, its timer pane never presents a scrollbar; the complete ring fits and stays fixed
while the background-control/status list scrolls independently beneath it. When multiple visible timers exist, the timer
pane may scroll only when those timers actually exceed its allocation. A hidden timer removes its complete pane and does
not leave a scrollbar, gap, or lifecycle hint. Overflow content fades/softens at relevant boundaries rather than being
hard-clipped; with one fixed timer the upper action fade carries scrolling controls visually behind/beneath the timer
region.

Each pane is one [Tab stop](LAYOUT-INPUT-AND-THEMES.md#input-capability-and-motion), named "Timers" or "Background
controls and status", while its content scrolls (#8635).

### Background controls and status

Permanent buttons ([V30 §28](../../specifications/accepted-syntaxes-v30.md#28-permanent-buttons)) are the implemented
momentary buttons. One that the script colours takes that colour as a foreground button does
([Action button design rationale](ANSWER-AND-USE-DIALOGS.md#action-button-design-rationale)). Toggles, selects, and
status items are not yet implemented; the development preview demonstrates them only as local fixtures while the script
shows no permanent button.

The Standard rail presentation supports:

- momentary/background action button;
- toggle/switch with persistent on/off value;
- dropdown/select for one persistent mutually exclusive choice;
- non-interactive status/progress item.

They share a coherent outer visual family while preserving correct semantics and accessibility roles. A status item is
not styled or exposed as a disabled button. A switch exposes toggle semantics; a select exposes the appropriate
single-choice semantics. Determinate progress/fill may be shown on a status item and may also be used on an interactive
control when the explicit progress data is meaningful and does not obscure the control state.

From an activation until its handler finishes, an interactive right-rail control stays in place and is inactive (Owner
decision on #610): it uses the disabled presentation without a separate busy animation, cannot be activated, and is
exposed as disabled (`aria-disabled`) while it keeps keyboard focus; its committed value does not change. It becomes
active again when the handler finishes, unless the script removed it. When a focused control is removed, focus moves to
the control that takes its place. Programmatic updates visibly change the same control state but must remain
recognizable as script-initiated rather than user input. They add a neutral session event to transcript history rather
than a speaker message. Momentary buttons do not generate explanatory text on their own; narrative responses come from
the script. Feedback for programmatic updates is transient and must not add permanent text to the control or change rail
geometry. Explicit removal is a separate lifecycle operation.

Ordering is stable and deterministic at the presentation level:

- controls with explicit authored priority/order appear before controls with no explicit priority;
- explicit priorities sort from lower number to higher number;
- equal explicit priorities preserve creation order;
- unprioritized controls follow in creation order.

Equal explicit priorities are valid because creation order is deterministic; when the eventual authored syntax makes
such a static conflict detectable, compiler/authoring tooling should warn rather than reject it. Exact author syntax and
runtime data representation remain upstream work. Long labels wrap rather than widening the rail. Recorded
background-control activation history follows the
[transcript provenance rule above](READ-AND-SCROLL-THE-CONVERSATION.md#message-presentation-and-provenance).

### Vertical placement and overflow

The complete control/status group is vertically centred on the Playroom viewport, not on the Stage, whenever it fits. The
centre is a preference, not a fixed coordinate: the whole group shifts only as far as needed to stay below the timers
and inside the usable Playroom area, and individual controls are never clipped. A software keyboard reduces that usable
area. When the group cannot fit even after shifting, only the group scrolls and the timers remain fixed. With multiple
timers, the timer pane owns vertical timer overflow and the action pane continues to own action overflow.

### Stage overlay and material

The rail never reserves a right-hand track and has no backing toggle. It spans the full Playroom height while it stays
clear of the reading column, overlaying the Stage and the conversation margin. When it would cover transcript or composer
content, it falls back to the Stage height, with the controls directly below the timers. Rail dimensions remain
provisional. Timer surfaces use the current graded translucent timer material. Right-rail action
buttons remain fully opaque, including authored colours and hover/pressed states.
