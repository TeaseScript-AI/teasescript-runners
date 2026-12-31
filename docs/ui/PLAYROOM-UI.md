# Standard Playroom UI specification

- **Status:** Provisional maintained normative specification for the intended Standard Playroom presentation.
- **Purpose:** Define the intended Standard Playroom presentation built on the Vue Playroom: observable layout,
  responsive behavior, interaction presentation, and visual states, independently of the current HTML/CSS/JavaScript
  implementation.
- **Authority:** Accepted ADRs and accepted specifications remain higher authority for the exact architecture, runtime,
  language, isolation, and persistence scope they decide. The temporary [Upstream contract integration](#upstream-contract-integration)
  section below records Owner-decided Playroom behavior that still needs synchronization into those upstream contracts.
- **Implementation state:** The Playroom is the Vue implementation under `player/vue/src/`. Its implemented
  transcript, foreground interaction, pacing, runtime timer, Stage image, and audio paths use the shared runtime
  adapter. Browser video playback, production host integration, and several provisional presentation values remain
  incomplete.

This document may lead the implementation. A missing POC feature or an implementation bug does not redefine the desired
Playroom contract. Conversely, behavior found only in current HTML/CSS/JavaScript is evidence rather than contract until it
is adopted here or by a higher-authority source. When implementation is deliberately changed first, this specification
must be synchronized once the desired result is accepted.

A competent implementation should be able to reproduce the maintained Standard Playroom from this document plus the
accepted platform/runtime contracts without copying the existing source. A review agent should likewise use this
observable contract instead of treating current selectors, DOM structure, CSS techniques, or demo fixtures as
requirements.

## Authority and scope

The most relevant higher-authority sources are:

- [ADR 0001](../decisions/0001-browser-first.md): browser-first UI and responsive PWA direction;
- [ADR 0012](../decisions/0012-custom-view-capability.md): accepted blocking and non-blocking/asynchronous custom-view capability;
- [ADR 0016](../decisions/0016-resumable-pending-action-runtime-contract.md): foreground versus background pending
  actions and reconstruction from canonical state;
- [ADR 0018](../decisions/0018-first-standard-library-poc-contract.md): Standard chat composer, foreground controls,
  transcript completion behavior, pacing skip input, and accessibility requirements;
- [accepted V30 syntax](../specifications/accepted-syntaxes-v30.md): accepted permanent-button, media, speaker colour,
  font, avatar, and other capability semantics;
- [ARCHITECTURE.md](../ARCHITECTURE.md), [runtime/](../runtime/README.md), [SECURITY.md](../SECURITY.md), and
  [DATA-AND-API.md](../DATA-AND-API.md): Playroom/runtime/host ownership and isolation boundaries.

This document owns the maintained **Standard Playroom presentation**: what surfaces exist, where they appear, how they
respond to viewport constraints and user panel choices, and how Standard controls look and behave. It does not define
TeaseScript syntax, action settlement, host message schemas, package permissions, persistence formats, or custom-view
lifecycle.

General reusable UI engineering and visual-design guidance lives in
[DESIGN-AND-REVIEW-UI.md](DESIGN-AND-REVIEW-UI.md). That guide informs implementation quality but does not
replace the Playroom-specific contract here.

Playroom verification follows [`TESTING.md`](../TESTING.md), including its local browser and scoped visual-check route.
Before READY, a change to what the Playroom shows takes screenshots in light and dark, on desktop and phone, and READY
answers from them (owner, 2026-11-08):

- Is any information shown twice?
- Is any text stating the obvious?
- Does anything move, flicker or reflow? A status element takes no layout space.
- Is any element present without a purpose?
- Are disabled controls visibly disabled?

READY for a change to `player/` or its fixture packages also holds the whole `pnpm run test:player:browser` run on its
head, as [`testing/RUN-CHECKS-AND-RECORD-EVIDENCE.md`](../testing/RUN-CHECKS-AND-RECORD-EVIDENCE.md#checks-and-corpora-by-component) requires; a scenario or
two is not that run.

ADR 0001 fixes the responsive PWA direction; exact offline, storage, cache, and update lifecycle choices remain in
[`OPEN-DECISIONS.md`](../OPEN-DECISIONS.md) rather than being duplicated here.

## Current maturity boundary

Current implementation status belongs in [`PHASE-STATUS.md`](../../PHASE-STATUS.md);
[`player/README.md`](../../player/README.md) records implementation seams and development-only behavior. This
specification may lead the implementation. The Playroom presents supported transcript, foreground interaction, and
pacing behavior from canonical runtime state. Its development preview opens one runtime choice scenario and adds Visual
Lab, Layout Debug, the Stage media picker, Theme Lab, and timer/background-button presentation fixtures. The default
build plays a package named by `?package=<id>` without that preview; the development server or explicit `?dev` URL
opt-in loads it. Both play generated code. Playroom Settings' Debug menu adds the Debug panel
([Playroom Settings](playroom-ui/OPEN-TOOLS-AND-CHANGE-SETTINGS.md#playroom-settings)); [`DEBUGGER.md`](../DEBUGGER.md#playroom-debug)
says which build offers it and what it holds, and `player/README.md` describes its controls.
Runtime timers, permanent buttons, the Stage image, and audio are wired; browser video playback and production host
integration remain separate work. Values marked for retesting remain provisional tuning baselines.

A current implementation detail is not a durable requirement merely because it exists. Owner-confirmed behavior here is
the target unless higher authority conflicts with it.

## Upstream contract integration

This temporary checklist records Owner-decided behavior that still needs synchronization into its runtime, Standard
Library, persistence, or accepted-language owner. It is not a second permanent authority layer. Remove an item when its
controlling source adopts it; remove this section and its router references when empty.

- **Long-lived control presentation:** for the toggles, selects, and status items beyond permanent buttons, the
  [maintained right-rail sections below](playroom-ui/STAGE-MEDIA-AND-TIMERS.md#right-timer-and-background-rail) choose
  inactive-in-place and visible-history behavior that still needs final visual testing and later
  accepted-language/Standard-Library synchronization. Runtime value, scheduling, stale-event, media-continuity,
  lifecycle, and provenance semantics are maintained in
  [`runtime/INTERACTIONS.md`](../runtime/INTERACTIONS.md#long-lived-standard-controls); exact public API names and
  author syntax remain open.
- **Timer presentation metadata:** the [maintained timer section below](playroom-ui/STAGE-MEDIA-AND-TIMERS.md#timer-presentation)
  defines visible/mystery/hidden presentation and optional labeling. Authored timers carry visible/mystery/hidden
  display and optional labels (see [`runtime/TIME-AND-MEDIA.md`](../runtime/TIME-AND-MEDIA.md#timers-and-scene-time));
  `player/runtime/runtime-adapter.ts` derives presented timers and observation deadlines from runtime state. The
  Playroom renders runtime timers in its right rail; its development preview shows timer fixtures only while no runtime
  timer is presented. Stable generic-label numbering across timer lifecycle changes remains unsynchronized.

## Reading map

This overview and the topic files below form the Standard Playroom UI specification. Read the shared presentation
contract together with each affected surface. All applicable rules retain their authority, conditions, exceptions and
provisional status. The [Upstream contract integration](#upstream-contract-integration) checklist remains required for
Playroom work while non-empty, regardless of which surface file the task uses.

| File | Read it when |
| --- | --- |
| [LAYOUT-INPUT-AND-THEMES.md](playroom-ui/LAYOUT-INPUT-AND-THEMES.md) | Changing shared Playroom geometry, viewport and keyboard fit, input behavior, overlays or themes. |
| [ANSWER-AND-USE-DIALOGS.md](playroom-ui/ANSWER-AND-USE-DIALOGS.md) | Changing the composer, choices, forms, foreground controls, dialogs or the action button. |
| [START-RESUME-AND-END-A-SESSION.md](playroom-ui/START-RESUME-AND-END-A-SESSION.md) | Changing activation, Continue, progress, failure, recovery, exit or Playroom notices. |
| [STAGE-MEDIA-AND-TIMERS.md](playroom-ui/STAGE-MEDIA-AND-TIMERS.md) | Changing the Stage, media or camera, or the timer and background rail. |
| [OPEN-TOOLS-AND-CHANGE-SETTINGS.md](playroom-ui/OPEN-TOOLS-AND-CHANGE-SETTINGS.md) | Changing the top bar, Playroom Settings, data and session transfer, tool panels or dock and drawer behavior. |
| [READ-AND-SCROLL-THE-CONVERSATION.md](playroom-ui/READ-AND-SCROLL-THE-CONVERSATION.md) | Changing how conversation content enters, renders, follows or keeps a reading position. |

## Which message shows where

Each row's topic holds the conditions, the exact wording and the exceptions.

| Message | Where it shows | Detail |
| --- | --- | --- |
| A refused value in a dialog or form field | Beside its field, while it stays refused | [Foreground interaction presentation](playroom-ui/ANSWER-AND-USE-DIALOGS.md#foreground-interaction-presentation) |
| A refused composer answer | The composer notice, floating above the input without taking room | [Composer and foreground interactions](playroom-ui/ANSWER-AND-USE-DIALOGS.md#composer-and-foreground-interactions) |
| A Playroom notice: something about the session's environment, such as blocked audio, or a refused Paste or file in an import dialog | A toast, and the notification panel behind the bell; a restart after a lost engine connection only the panel | [Playroom notices](playroom-ui/START-RESUME-AND-END-A-SESSION.md#playroom-notices) |
| A condition that matters only to a creator debugging | A Playroom notice shown only in the debug room | [Playroom notices](playroom-ui/START-RESUME-AND-END-A-SESSION.md#playroom-notices) |
| A Tease that cannot start or cannot be opened, or an explained refusal to continue a kept session | A card on the start page, or a hosted Tease's [hallway](playroom-ui/START-RESUME-AND-END-A-SESSION.md#the-hallway), in place of **Start** or above it, with **Technical details** collapsed when available | [Session start and user activation](playroom-ui/START-RESUME-AND-END-A-SESSION.md#session-start-and-user-activation) |
| A session that stopped, or the end | A dialog over the page with **Close**, after a lost engine connection **Continue** or **Start again** and **Exit**, after a fault of ours a report to keep and **Exit**, and after a stop a collapsed **Technical details** (**Exit** for **Close** in a hosted room, back to the hallway); after a script or Playroom error, also an error notice in the notification panel, without a toast, whose **Details** opens the dialog again | [Session end and failure](playroom-ui/START-RESUME-AND-END-A-SESSION.md#session-end-and-failure) |
| A hosted Tease's kept session that could not be read | A card of the hallway in place of its choices, with **Try again** | [The hallway](playroom-ui/START-RESUME-AND-END-A-SESSION.md#the-hallway) |
| A long wait for the engine | A dialog over the page with **Keep waiting**, **Stop this Tease** and a collapsed **Technical details** | [Session end and failure](playroom-ui/START-RESUME-AND-END-A-SESSION.md#session-end-and-failure) |
| Debug's countdown of a foreground wait | Not decided. Today it is a muted status line below the foreground controls, which moves the conversation; the owner rejected it on 2026-11-18, and where it belongs waits for Debug's redesign | [Playroom Debug](../DEBUGGER.md#playroom-debug) |
| The story's text | The conversation | [Transcript](playroom-ui/READ-AND-SCROLL-THE-CONVERSATION.md#transcript) |

Nothing shows between the conversation and the composer ([Follow the approved Playroom
screens](#follow-the-approved-playroom-screens)).

## Follow the approved Playroom screens

Before proposing or building Playroom UI, look up how the approved screens are built and follow that pattern and its
components instead of designing a new one. A design the owner asks for may weigh a new pattern against them, as
[Design from the function](DESIGN-AND-REVIEW-UI.md#design-from-the-function) and
[The plan](../DEVELOPMENT-WORKFLOW.md#the-plan) say; the patterns the bullets name as rejected stay rejected.

- The layout is the composer at the bottom, the conversation above it, and the Stage above that. Nothing is placed
  between the conversation and the composer: no error line, no stop line, no notice line. That pattern was rejected
  several times and is not proposed again.
- A message the player must read, such as a session that stopped, is a dialog over the page: plain text, **Close**
  (**Exit** after a hosted room's end or script or Playroom error), and
  a collapsed **Technical details**. It uses the dialog that the end of a session
  (`player/vue/src/start-and-end/SessionEndDialog.vue`) and Debug's random value
  (`player/vue/src/debug/random/RandomDrawPicker.vue`) use.

Owner decisions, 2026-11-18.

An approved screen changes only when that is the task. A find of an agent that went looking for faults does not make it
the task: first ask whether anything is broken, which is whether a real player would do this and be worse off (owner,
2026-12-21: "nitpicks, er moet wel een mens last van hebben"). A notice that lies over a button for a moment is not
broken: a phone's own notification does that too, and the player swipes it away (owner, 2026-12-23, after a notice that
worked well was narrowed for a press on a button under it). A change made for something else that alters an approved
screen is a fault: its reviewer sends it back, and it does not go to the owner as a picture. For a change that can alter
a screen, the reviewer compares before and after with the approved screen once on the pull request and sends back
anything that changed unintentionally; the owner then gets only the screens that really changed, before and after side
by side on one page, never the unchanged ones. A difference that nobody can see, such as a gradient a step or two off,
is no change (owner, 2026-12-24), and the check on the pictures lets it through (`tools/player-pictures/png.mjs`). A
small touch that is easy to undo does not land unseen here either: he sees it first. Only what is visibly broken for
anybody who looks, such as digits that run over a timer's ring, is repaired without asking, and the screen keeps its
look otherwise (owner, 2026-12-23); and a picture in which only the pictured script is spelled anew, because the
language changed as the owner decided, lands without that look (owner, 2026-12-31). This keeps his attention for the
changes he wants while the comparison catches the rest cheaply; it is his intent, not a rule to satisfy to the letter
(owner, 2026-12-21: screens he built by hand with effort were overturned by rules meant for other screens, and he has no
time to look at every picture).

A dialog's buttons stand in `player/vue/src/components/DialogActions.vue`, which places them as the
[button placement rule](DESIGN-AND-REVIEW-UI.md#defaults-and-the-control-baseline) says (owner, 2026-12-10), stacking
them only where they do not fit the row's own width (#6203). Its exceptions: the Import text dialog's four buttons, two
rows of equal buttons on a phone and one row from the `sm` width; and Unlock's Copy and Download beside its key, which
are that field's controls. Controls that stand with the part they act on: Unlock's Try again, in place of the lock's
moment; Export's Select all and Select none, over its list; Import's Choose file…, in its drop area; the Random draw
dialog's outcomes; and Playroom Settings' Export…, Import… and Clear, each under its setting. Another button outside
the row is first named here: `tests/player/player-dialog-buttons.test.ts` fails it until then.

The Playroom's design follows Jakob Nielsen's usability heuristics, Luke Wroblewski on forms and small screens, and
Apple's Human Interface Guidelines, with Material Design 3 as a reference for patterns: the Playroom runs in browsers on
Android and iPhone, so a pattern both platforms share is familiar to every player (owner, 2026-12-02).

### Approved designs

One line a screen: its branch on the forge, its head and the owner's approval, as
[Design from the function](DESIGN-AND-REVIEW-UI.md#design-from-the-function) says.

- **Random draw dialog** (Debug, #7099): `proto/i7099-path-unfold` at `325e827293178c7c90117a7d589a608335c374d4`;
  his approval, [129436 on #7099](http://agents.home.arpa:3000/TeaseScript-AI/teasescript-platform/issues/7099#issuecomment-129436).
- **Timer** (#7278): his own prototype of 17 December, the page `playroom-compare.html`, `proto/i7278-owner-timer` at
  `ac1bad4b9800c2ad7ecb0aefc36238e6adc15c9d`; his decision on it,
  [123766 on #6860](http://agents.home.arpa:3000/TeaseScript-AI/teasescript-platform/issues/6860#issuecomment-123766),
  read through [127305 on #7278](http://agents.home.arpa:3000/TeaseScript-AI/teasescript-platform/issues/7278#issuecomment-127305),
  which names what he looked at and makes its 30 frames a second an example, not a limit.
- **Top bar** (#5285, not built): variant C, `proto/playroom-screens` at `96605288b04f3070437c4b6d3acdf1935514d47b`; the
  owner's choice,
  [65376 on #5137](http://agents.home.arpa:3000/TeaseScript-AI/teasescript-platform/issues/5137#issuecomment-65376). Its
  timer pill is the later one on the Random draw dialog's branch above, the `/timer` page
  ([129594 on #5137](http://agents.home.arpa:3000/TeaseScript-AI/teasescript-platform/issues/5137#issuecomment-129594)).

## Open decisions

Unresolved Playroom product/design choices are owned by [OPEN-DECISIONS.md](../OPEN-DECISIONS.md). This specification
marks affected behavior as open at the point where it matters, rather than maintaining a second checklist here. An open
question is not permission for an implementation to choose a durable project policy silently; a POC may use a local
reversible presentation choice only while it remains identified as provisional.

## Non-contract implementation details

An equivalent implementation may freely change:

- DOM nesting, element IDs/classes, CSS selectors, Grid/Flex choice, cascade layers, JavaScript helper structure, or
  module/file names;
- whether a geometry invariant is expressed with Grid, Flexbox, intrinsic sizing, container queries, or another
  browser-native mechanism;
- internal presentation data types and host and development preview bootstrap seams;
- exact local measurement code used to obtain intrinsic tool-strip preference, provided the observable sizing contract
  is preserved;
- development fixture tool names/content, placeholder messages, timer values, sample media, and action labels.

Do not preserve an implementation technique merely because the current POC uses it. Preserve the observable behavior,
authoritative upstream semantics, and explicitly recorded geometry/state/theme contracts instead.
