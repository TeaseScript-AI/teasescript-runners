# UI design and engineering guide

- **Use when:** designing, implementing or reviewing UI for any frontend: the Playroom, Debug, the Writer's Den, the
  technical playground and the later Laravel frontend. Broad or cross-cutting work reads the whole guide; narrow work
  uses the route below.
- **Does not define:** product features, runtime or host protocols, trust boundaries, a surface's exact visual design,
  framework choice, or TeaseScript semantics. A surface's own rules live in its specification, such as the
  [Standard Playroom UI](PLAYROOM-UI.md).

## Focused reading route

For a narrow task, read the matching sections plus [Change and verification](#change-and-verification) when editing,
and [UI design review](#ui-design-review) when reviewing.

- **Choosing whose view to work and judge from:** [Perspectives and scores](#perspectives-and-scores).
- **Choosing or building a control, field, list, dialog or other element:** [Guidelines per element](#guidelines-per-element)
  and [References](#references).
- **Screen sizes, orientation, keyboards, touch, mouse or browser features:**
  [Supported sizes and capability](#supported-sizes-and-capability).
- **Anything that appears, goes away or changes size, refused values and messages:** [A stable layout](#a-stable-layout).
- **Loading, caching, requests, server queries, timers, animation or idle cost:**
  [Performance and efficiency](#performance-and-efficiency).
- **Text a person reads:** [Writing](#writing).
- **Palette, themes, control states, focus, hover or press feedback:** [Visual system](#visual-system).
- **Geometry, docking, overlays, scrolling or demo content:** [Engineering guardrails](#engineering-guardrails).
- **Designing or redesigning a screen and justifying its choices:** [Design from the function](#design-from-the-function),
  and [The blank canvas](#the-blank-canvas) for a surface with no approved design.
- **Debug or the Writer's Den:** [Creator experience](#creator-experience).

## Perspectives and scores

Builders design from, and reviewers judge from, the view of known people and guides, so that the project need not
invent and write out every rule itself (owner, 2026-12-02, 2026-12-04). A perspective is any person or school whose
vision is relevant to the situation and to TeaseScript's goals; the table below is a start, not the list. Each stands
for that person's or school's whole body of work as you know it, and the question beside a name is where that view
starts, not its limit: Steve Jobs's view covers not only a clear first use but whether the parts belong together and
the whole UI feels right (owner, 2026-12-18). At each choice, while designing and not only in review, ask what they
would do here and whether they would be satisfied, as if they were building TeaseScript; a written line is evidence of
that thinking, not its aim (owner, 2026-12-02). They are well known and likely in a language model's training data, so
the guide names them and their question rather than copying them. Where a source's familiarity is in doubt, ask a fresh
model what it knows without looking it up and check its answer against the source (owner, 2026-12-04).

**Which perspectives apply.** Start with the person, the task they must finish and what getting it wrong costs. A player
is the average Facebook or Instagram user, not a developer: a design made for another audience, such as T3 Code's, can
be the basis, but adapt it to ours instead of copying it one to one (owner, 2026-12-16). For a changed interaction, use
Nielsen. Add a perspective when it judges a distinct consequence of the change, such as a false comparison, an
accidental disclosure or a blocked keyboard task. For a purely visual change, start with the visual or accessibility
role it changes. For work no row names, such as an admin page, a profile or a statistics page, use the people or schools
whose vision fits that work, in the table or not, and name what each judges. Judge each perspective on the flow under
review, built or before the build the prototype or the design, including the changed states that bear on it.

**Jobs on an expert screen.** On an expert screen, such as Debug in use, judge repeat work by its own task: a first-use
view alone can favour removing state, controls or shortcuts that experts need, as Final Cut Pro X's 2011 redesign showed
when its established editors lost workflows they relied on.

| Category | Perspective | The question to score |
| --- | --- | --- |
| Audience, function and recovery | **Jakob Nielsen**, [usability heuristics](https://www.nngroup.com/articles/ten-usability-heuristics/) | Can the person find and finish the task in words they know, tell what happened, and recover with their work intact? |
| The whole, first use and flow | **Steve Jobs**, start with the experience and work back to the technology ([WWDC 1997](https://allaboutstevejobs.com/videos/keynotes/wwdc_1997_closing_chat)) | Do the parts belong together as one whole, does the flow make its main action clear the first time, and do its details hold up in use? |
| Unfamiliar controls | **Don Norman**, [signifiers](https://jnd.org/signifiers-not-affordances/) | Do the control's label, placement and feedback say what it acts on and what changed? |
| Finding and scanning content | **Steve Krug**, [Don't Make Me Think](https://www.stevekrug.com/dont-make-me-think/) | Can someone scanning the catalog, forum or profile tell where they are, what is there and where to go next? |
| Desktop, moderation, repeated or high-consequence work | **Ben Shneiderman**, [Eight Golden Rules](https://www.cs.umd.edu/users/ben/goldenrules.html) | Can someone repeat the task by keyboard and see what is selected, what will change and how to undo it? Does extra room show useful context? |
| Forms and small screens | **Luke Wroblewski**, [Web Form Design](https://www.lukew.com/resources/web_form_design.asp) | Can someone enter, check and correct the value with its context in view, also with a software keyboard up? |
| Access across inputs, zoom and assistive technology | **W3C** [WCAG 2.2](https://www.w3.org/TR/WCAG22/) and the [ARIA Authoring Practices](https://www.w3.org/WAI/ARIA/apg/patterns/) | Can the person operate the control, perceive its state and recover, with the input and presentation they use? |
| Writing and feedback | **GOV.UK content design**, [writing for user interfaces](https://www.gov.uk/service-manual/design/writing-for-user-interfaces) | Does the journey need this text at all? If so, from this screen alone, can the reader say what happened, what a setting changes or what to do next, in few words? |
| Available space | **Ethan Marcotte**, [Responsive Web Design](https://alistapart.com/article/responsive-web-design/) | Does the task fit the width and height it actually gets, split screen, long text and a keyboard up included? |
| Stability, motion and latency | **web.dev** [layout-shift debugging](https://web.dev/articles/debug-layout-shifts) and **Nielsen** on [response times](https://www.nngroup.com/articles/response-times-3-important-limits/) | Do the things the person may press stay put and respond promptly, and is a change understandable with reduced motion? |
| Visual system | **Dieter Rams**, [good design](https://www.vitsoe.com/us/about/good-design) | What job does each visible choice do, and does it make the surface easier to use and recognizably TeaseScript? |
| Story pacing, attention and onboarding in play | **Celia Hodent**, [onboarding](https://celiahodent.com/gamers-brain-ux-onboarding/) | Will a player following the Tease notice the cue when it matters and learn what they can do from playing? |
| Learning and writing a Tease | **Bret Victor**, [Learnable Programming](https://worrydream.com/LearnableProgramming/) | Can a beginning creator see an example's effect and find and correct the script line, and an experienced one go straight to it? |
| Inspecting a session | **Andrew Ko and Brad Myers**, [the Whyline](https://www.cs.cmu.edu/~NatProg/papers/Ko2004Whyline.pdf) | Can a creator start from the story event in Debug and reach the statement, condition, wait or draw that explains it, with exact state when needed? |
| Sharing, personal fields and audience | **Helen Nissenbaum**, [contextual integrity](https://digitalcommons.law.uw.edu/wlr/vol79/iss1/10/) | Before saving or sharing, can the person tell which fields go to which audience and notice when that changes? |
| Choosing statistics | **Stephen Few**, [dashboard design](https://www.perceptualedge.com/articles/dmreview/intelligent_dashboard.pdf) | What question or decision earns each figure its place? |
| Presenting statistics | **Edward Tufte**, [The Visual Display of Quantitative Information](https://www.edwardtufte.com/book/the-visual-display-of-quantitative-information/) | Can the reader make the intended comparison with a correct sense of units, period, scale and missing data? |
| Performance and efficiency | The people in [Performance and efficiency](#performance-and-efficiency) | Is the task usable promptly on the browser and connection it gets, and what work keeps running once it is? |
| Design evidence | **Steve Krug**, [Rocket Surgery Made Easy](https://sensible.com/rocket-surgery-made-easy/) | Can the reviewer reproduce the task and its changed states, and point to what the built screen, the prototype or the design shows? |

A design names which principle each choice follows (owner, 2026-12-02). A surface may name its own pattern references,
as the [Playroom](PLAYROOM-UI.md#follow-the-approved-playroom-screens) does.

**Scores.** A UI design review scores the change as a whole and each screen, dialog or feature it adds or changes on its
own, so that a poor element is never carried by a good whole: for each it names each perspective it used and gives it a
score from 1 to 10 with one sentence on why; a screen on a phone and on a desktop is judged apart, its light and dark
variants together, and what one of them does worse is named (owner, 2026-12-04, 2026-12-09, 2026-12-18). The scale has
no anchors (owner, 2026-12-04). A confirmed problem keeps its consequence and finding
class whatever the scores. The aim is 8 or 9 for each perspective used, about as many of each; a 7 can stand for a
perspective that bears little on the change. A lower score is repaired, or the coordinator records why not; the repair
removes or shortens before it adds (owner, 2026-12-06).

The perspectives are a trial. After the first few review rounds that use them, the builder and the reviewer are asked
what the perspectives added, and this guide is tuned from that (owner, 2026-12-04).

## References

Use these by name; read the page or section only for a disputed detail, exact keyboard behavior or support that may have
changed. TeaseScript's approved behavior decides product questions, HTML and W3C sources decide web mechanics, and design
systems give examples for the matching task and input.

| Reference | Use it for |
| --- | --- |
| **WHATWG HTML, W3C WCAG and ARIA Authoring Practices** | Native elements and form behavior; access; a custom widget's semantics and keys. |
| **GOV.UK Design System** | Web forms, questions, errors, summaries, dates and copy. |
| **U.S. Web Design System** | Further web patterns: calendars, date ranges, file input, pagination, profiles. |
| **Apple Human Interface Guidelines** | Apple conventions for touch, labels, focus, menus, shortcuts and windows. |
| **Material Design 3** | Touch and adaptive patterns: navigation, sheets, feedback, pickers. |
| **Microsoft Fluent and Windows guidance** | Desktop commands, menus, toolbars, focus navigation and keyboard accelerators. |
| **GNOME HIG** | Linux shortcut conventions, before a Windows or Mac binding is assumed universal. |
| **IBM Carbon** | Dense admin controls: tables, filters, sorting, selection, batch actions. |
| **UK Analysis Function charts and WAI tutorials** | Chart choice, labels, exact-value tables and text for a visual comparison. |
| **MDN and the W3C and WHATWG specifications** | An exact CSS or API feature and its browser support. |
| **VS Code documentation** | Established editor behavior, such as suggestions and keyboard navigation. |

## Guidelines per element

Start from the element's job and reuse a native element or an approved component where one fits. Check labels, values,
activation, focus, dismissal and failure against the element's guideline below. Give each new element a link to its
pattern in its design or review. For a composite, look up each part. For an element with no row, link the closest
pattern, name what differs and how it still works with every supported input, and add its row here once it is reusable.
A surface's approved appearance and behavior govern its own components.

| Element | Guideline |
| --- | --- |
| Link and button | A link navigates; a button performs a command and its label names the action. Keep native keyboard operation. [APG button](https://www.w3.org/WAI/ARIA/apg/patterns/button/) |
| Button whose label changes | Keep the width of its longest label and indicator, so that neither it nor its neighbours move; the visible label is the announced one. The Playroom's answer controls show the pattern (`player/vue/src/interaction/FormControls.vue`). |
| Icon button | Give it a name and a visible focus marker; add a visible label where the icon alone is unfamiliar or ambiguous. [APG button](https://www.w3.org/WAI/ARIA/apg/patterns/button/) |
| Toolbar | Group frequent commands and keep them reachable when it overflows; predictable focus and arrow keys. [APG toolbar](https://www.w3.org/WAI/ARIA/apg/patterns/toolbar/) |
| Text field, textarea, composer | A visible label, format hints that stay visible while typing, drafts kept through a refusal, multiline entry and text composition respected. [GOV.UK text input](https://design-system.service.gov.uk/components/text-input/) |
| Password and sign-in | The right `autocomplete`, paste allowed, a named show/hide control. [GOV.UK password input](https://design-system.service.gov.uk/components/password-input/) |
| Number, units and slider | Typing for exact values and limits; a slider to explore a range, with a named value, keys and a precise alternative where the task needs one. [APG slider](https://www.w3.org/WAI/ARIA/apg/patterns/slider/) |
| Checkbox, radio and switch | Checkboxes for independent choices, radios for one of a visible set, a switch for an on/off setting applied at once; the group labelled. [APG switch](https://www.w3.org/WAI/ARIA/apg/patterns/switch/) |
| Toggle button | A stable label with the pressed state exposed, such as Mute. [APG button](https://www.w3.org/WAI/ARIA/apg/patterns/button/) |
| Select, combobox, autocomplete | A select for a bounded list, a combobox for typed search or suggestions, with predictable acceptance and dismissal. [APG combobox](https://www.w3.org/WAI/ARIA/apg/patterns/combobox/) |
| Listbox and Tease choices | A listbox selects a value from a visible list; a Tease's choices use its surface's approved controls. [APG listbox](https://www.w3.org/WAI/ARIA/apg/patterns/listbox/) |
| A date known by heart | Typed, with labelled parts or a visible format, so a birth date or a distant year is quick to enter. [GOV.UK dates](https://design-system.service.gov.uk/patterns/dates/) |
| Planning calendar and date range | A calendar where weekdays, availability or distance from today matter, with today and the selection distinguishable and typing offered too. [USWDS date picker](https://designsystem.digital.gov/components/date-picker/) |
| Time and duration | Typed exact values with format and units; the time zone shown where it matters; slots when a choice is required. [USWDS time picker](https://designsystem.digital.gov/components/time-picker/) |
| Colour input, themes and swatches | A swatch's name or value and its selected state exposed; an editable value where precision matters; text contrast kept in each theme. [HTML colour input](https://html.spec.whatwg.org/multipage/input.html#color-state-(type=color)) · [WCAG contrast](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html) |
| File input, import, export and copy | A file picker beside any drop target; the accepted format, the result and a retry; what personal content goes along, made clear before export. [USWDS file input](https://designsystem.digital.gov/components/file-input/) |
| Refused value and form summary | [Refused values](#refused-values); after a multi-field submission, a summary linking each field. [GOV.UK error summary](https://design-system.service.gov.uk/components/error-summary/) |
| Headings, navigation, breadcrumbs | Headings and landmarks for scanning, links for destinations, the current location marked. [WAI page structure](https://www.w3.org/WAI/tutorials/page-structure/) |
| Pagination | The current page clear; search and filters kept when moving between pages. [USWDS pagination](https://designsystem.digital.gov/components/pagination/) |
| Tabs, disclosures, accordions | Tabs switch peer panels; a disclosure opens detail in place, such as **Technical details**; an accordion groups related sections. [APG disclosure](https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/) |
| Scroll area, split pane, resize handle | Scrolling content reachable by keyboard; a keyboard and a click or tap alternative to dragging. [APG splitter](https://www.w3.org/WAI/ARIA/apg/patterns/windowsplitter/) |
| Menu and context menu | A menu groups commands, a select picks values; context commands also from a visible trigger, with focus returned. [APG menu button](https://www.w3.org/WAI/ARIA/apg/patterns/menu-button/) |
| Tooltip and popover | A tooltip only for optional explanation on hover or focus; actions belong in an explicitly opened popover usable by touch and keyboard. [APG tooltip](https://www.w3.org/WAI/ARIA/apg/patterns/tooltip/) |
| Dialog, confirmation, sheet | A modal only when acknowledgement or a decision is required; it names the consequence and the action and manages focus in and out. Its heading and buttons read as a question and its answers without the body; no confirmation that adds no new consequence. [APG dialog](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/) |
| Disabled control | It says why it is unavailable or what is still missing, beside it or on focus; never silently disabled. |
| Toast, banner, notifications | A brief announced toast for secondary feedback; what a person may need again stays in context or in a notification history. Vibration and sound belong here only; a Tease's own sounds are the creator's audio. [WCAG status messages](https://www.w3.org/WAI/WCAG22/Understanding/status-messages.html) |
| Progress and busy state | Measured progress when the total is known, a named waiting state otherwise; the action keeps its geometry. [HTML progress](https://html.spec.whatwg.org/multipage/form-elements.html#the-progress-element) |
| Timer | Its state understandable without announcing every tick; the Tease's timing and visibility rules apply. [ARIA timer](https://www.w3.org/TR/wai-aria/#timer) |
| Empty state, result count, status badge | What the result means and the next useful action where there is one; an empty collection, "nothing matches", loading and failure told apart; status in words as well as colour. [GOV.UK UI writing](https://www.gov.uk/service-manual/design/writing-for-user-interfaces) · [GOV.UK tag](https://design-system.service.gov.uk/components/tag/) · [Atlassian empty states](https://atlassian.design/foundations/content/designing-messages/empty-state/) |
| Card and list | A list for comparable items; cards only where each item is a real group of content. [USWDS card](https://designsystem.digital.gov/components/card/) · [WAI content structure](https://www.w3.org/WAI/tutorials/page-structure/content/) |
| Search and filters | Labelled controls, active filters shown and removable. [USWDS search](https://designsystem.digital.gov/components/search/) |
| Table and grid | A semantic table for reading and comparison, with the sort direction; grid keys only where cells are interactive. [WAI tables](https://www.w3.org/WAI/tutorials/tables/) |
| Selection and bulk actions | The selection count and the scope of a bulk action, across pages included. [Carbon data table](https://www.carbondesignsystem.com/building-blocks/core/components/data-table/guidelines) |
| Statistic, chart, legend | The display matches the comparison; units and period labelled; values in words too; series told apart by more than colour. [Analysis Function charts](https://analysisfunction.civilservice.gov.uk/policy-store/data-visualisation-charts/) |
| Avatar, image, media, carousel | A text alternative where the media means something; image room kept; direct carousel controls. [WAI images](https://www.w3.org/WAI/tutorials/images/) |
| Audio, video, camera | Discoverable controls, clear permission and failure states, alternatives where applicable. [WAI media](https://www.w3.org/WAI/media/av/) |
| Conversation, transcript, forum stream | Ordered content with who wrote it; the reader's place kept when content arrives; returning to the latest is explicit. [APG feed](https://www.w3.org/WAI/ARIA/apg/patterns/feed/) |
| Code, editor, diagnostics, inspection tree | Selectable code, direct source jumps, a named location per diagnostic, and its correction shown where the message gives one. [APG tree](https://www.w3.org/WAI/ARIA/apg/patterns/treeview/) |

## Supported sizes and capability

TeaseScript is not built for a phone: "Het is gewoon een website die werkt op desktop en telefoon … Dit moet gewoon op
ieder scherm goed werken. En we hebben toevallig een telefoon waar je kunt testen." ("It is simply a website that works
on desktop and phone … This simply has to work well on every screen. And we happen to have a phone you can test on.")
Desktop, tablet and all kinds of phones (owner, 2026-12-21). The test phone is the device there is to test on, not the
device the product is made for.

Every device with a browser and a screen at or above the minimum works well, whatever its input: touch, mouse and
keyboard, pen, or tablet-like use. A device's or a browser's strength is used where it exists, while the same Tease
stays acceptable elsewhere. This is decided by capability, such as the space and the input, never by detecting a
device (owner, 2026-12-04). VR gets only what is cheap and harms no other experience; there is no VR device to test with.

The supported sizes, in CSS px as visible inside the browser, are a starting point, adjusted by experience (owner,
2026-12-02 and 2026-12-04):

- **Portrait:** at least 360 × 667.
- **Tablets, laptops and desktops:** at least 1280 × 600.
- **Landscape** (wider than tall): supported when the visible height is at least 600, so its width is at least that
  too. An unfolded foldable or a tablet qualifies; a normal phone in landscape, with its address bar and keyboard, does
  not.
- **With a software keyboard up:** at least 280 px of height stays usable above it, at a width of at least 360.

They are the smallest mainstream screens, about 95 % of internet users; raising the height to about 700 px would roughly
double the share left out. Like a game's minimum requirements, they may rise. Where review shows that 280 px is too
little, it may advise raising it, weighed against the devices players have. Nothing smaller is a test case. The extra
room of larger screens is used; not everything is designed for the smallest one.

**Storage.** Enough free browser storage is a minimum requirement, like the minimum screen size (owner, 2026-12-08,
[87535 on #5653](http://agents.home.arpa:3000/TeaseScript-AI/teasescript-platform/issues/5653#issuecomment-87535)).
When storage is full or the browser refuses it, the Playroom builds no complex workaround for a full disk and tests
nothing below the requirement but the message itself (2026-12-08). On 2026-12-21 he added
([140607 on #7708](http://agents.home.arpa:3000/TeaseScript-AI/teasescript-platform/issues/7708#issuecomment-140607)):
"We hebben gewoon een eis dat er altijd wat ruimte beschikbaar is voor onze playroom." ("We simply have a requirement
that some room is always available for our Playroom.") The Playroom only says that storage is full: "Je mag alleen
melden dat de opslag vol is." ("You may only report that the storage is full.") Its own leftovers it does clear, after
a Tease is played or when the next one opens: "Of je moet gewoon wel ons eigen rotzooi opruimen" ("Or you just have to
clean up our own mess"). Where the message is still missing:
[#6046](http://agents.home.arpa:3000/TeaseScript-AI/teasescript-platform/issues/6046).

These sizes hold at the browser's default text size (100 %, 16 px), for which the design is made: 100 % at these sizes
is the goal. At larger text, such as 125 or 150 %, a screen that still looks good, or at least practical, is welcome,
and screens are checked at 150 %; something odd at 150 or 200 % is repaired with the least effort, never at the cost of
100 %, and larger text is not a goal in itself. On a larger screen a player can zoom in; with this much content, a
screen that shows only a few letters at a time stops working somewhere (owner, 2026-12-20). A page a player magnifies,
with the browser's zoom or with two fingers, is hardly supported: up to 150 % is acceptable, something odd there is
repaired with the least effort, and it is never work to focus on (owner, 2026-12-20, 2026-12-24).

### Size layouts from the space

Base layout on the usable viewport or container and on the content, not on device categories: phone, tablet, laptop and
desktop shapes are test cases, not modes. The same space gives the same layout, in a split-screen tablet or a narrow
desktop window alike. CSS `orientation` says whether the viewport is wider than tall, not how a device is held.

- Wrap before changing the composition, with Grid or Flex and content minimums; a breakpoint is where the content
  stops fitting.
- Use `clamp()` when the layout stays and a size varies within bounds, a container query when a component changes with
  the space it gets, and a media query for a real change of viewport, input or user preference.
- Protect a useful minimum for the primary content before side regions take space, and count their current reservations
  in the fit decision. Use extra room for useful context, such as a rail, an inspector or a detail pane, not merely
  because it exists. One long wrappable line does not force a wide panel; dense content is not squeezed into avoidable
  scrolling.
- Prefer CSS layout, wrapping and intrinsic sizing to JavaScript measurement.

### Browser edges are layout inputs

Viewport height, safe areas, scrollbars, software keyboards and short windows change the usable space without changing
the UI. Account for them in the owning layout layer, and give a scroll container an explicit overflow or gutter rule
where a scrollbar appearing would change usable geometry. Use current browser-reported safe-area insets, not their static
maximum or a guess from the device. For a software keyboard, use the visual viewport the browser resizes; where it
reports a keyboard rectangle instead, use that, and never add a second bottom reservation to a reported occlusion.
Re-evaluate once a viewport change settles rather than assuming a keyboard height. Keep actions clear of keyboards,
cutouts and a reported hinge; a segmented viewport may use panes, with the ordinary layout as its fallback. A surface's
own exceptions stay with it, such as the Playroom's in
[Playroom conditions](playroom-ui/LAYOUT-INPUT-AND-THEMES.md#playroom-conditions).

### Input capability

Do not infer hover from the device or the primary pointer alone: a touch device can also have a mouse or a hovering pen.
Use `any-hover` for optional hover feedback and `any-pointer: coarse` for touch-sized targets, and handle each event by
the input actually used. A person may switch between touch, mouse, pen and keyboard in one session without losing focus,
a draft or commands. Swipe, drag, hover and right-click actions also have an ordinary control. Frequent desktop tasks
may add shortcuts shown with their commands, leaving the browser's and the system's free. Focus stays visible.

The touch experience is not carried one to one to the desktop, where swiping and drag handles work badly: each form is
designed for touch and for mouse and keyboard, and a design shows both (owner, 2026-12-02).

**A tap is meant** (owner, 2026-12-21): "Ga ervan uit dat wanneer iemand op het scherm tikt, de bedoeling is dat die op
het scherm tikt." ("Assume that when someone taps the screen, they meant to tap the screen.") He said it of a guard
against a quick second tap, which solved a problem nobody had; it made a button that returns at every beat impossible
to press, and went out again (owner, 2026-12-23, #8027). So a guard against a person's own input is built for a fault a
person has met, not for one that can only be constructed (the runtime and Playroom coordinator's reading of his intent
in [Filling builder places](../ORCHESTRATION.md#filling-builder-places)).

Detect features, not browsers, with `@supports` or an API check, and handle a refusal, a denial or a cancel: offer
native Share and keep a copyable link; offer fullscreen with an exit and keep normal use if the request fails. When a
bug appears only on a real phone or another input, treat that as evidence rather than forcing emulation to reproduce it.

## A stable layout

> **A stable layout.** Nothing jumps that the person did not ask to move: a button does not slide away as they press it,
> and text does not jump because an image or a message arrived late. When they ask for a change, such as opening details
> or enlarging a window, the screen changes, because that is what they pressed for.

Owner decision, 2026-12-19.

Content that appears or goes away later, such as a message, an image, a font or a list, has its room kept for it, or
shows over the page without pushing anything aside. Where the screen is too short of room for that, as for a timer in
a phone's top bar, the rule is met as closely as possible: what only identifies or decorates, such as the title, gives
way first, and what the person may press moves last (owner, 2026-12-04).
Give a late image its aspect ratio or a stable box, and a font fallback metrics that match. Keep a control's hit area
stable through focus, busy labels, errors and updates; a label that changes keeps the room of its longest. Reserve room
for wrapped text and text zoom, not for one line. Motion shows a cause, progress or a transition, and respects reduced
motion; whether it is smooth is judged from its frames as a person sees them, and a rate or a count stands beside that
as its measure, never in its place (owner, 2026-12-18).

The Playroom's browser smoke checks this mechanically, in the interactions its scenarios name
([Playroom browser and visual verification](../testing/VERIFY-PLAYROOM-AND-BRIDGE.md#playroom-browser-and-visual-verification),
which says when a change runs it).

### Refused values

> When a value is refused, keep the value editable. Show what to change beside its control and keep the reason readable
> while the value is still refused. Give the message room in advance or anchor it where it can stay visible without
> moving or covering the field or the actions needed to recover. Associate it with the field and announce a new refusal.
> Use a tooltip for optional explanation.

Owner decision, 2026-12-04. A message that floats over the page moves nothing, but one that goes away by itself is
missed by a person who looked away, so a correction stays until the person acts; the Playroom's
[composer notice](playroom-ui/ANSWER-AND-USE-DIALOGS.md#composer-and-foreground-interactions) is an example. Announce a
new refusal once, not each keystroke. Refuse a value once the person has left the field or submits, not while they type
or before they start. Where each Playroom message shows is in its
[overview](PLAYROOM-UI.md#which-message-shows-where).

## Performance and efficiency

For every frontend, what counts is (owner, 2026-12-04):

- the interface feels responsive;
- data is cached and refreshed only when it changed, so a reload does not wait for a list it already had;
- as few round trips between client and server as possible before something renders;
- the least data sent;
- server queries that do not compute for long, such as a historical trend on an admin page;
- an idle page uses next to no CPU or GPU;
- scrolling repaints only what moves;
- no pointless work in the code.

Between two equally good designs, the better-performing one wins. A much better design that performs very badly and
cannot be optimized loses to a slightly lesser one that is still very good. Efficiency must not overshoot into a worse
experience (owner, 2026-12-04). Check the person's task again after an optimization.

**Input to output without waiting.** A person's input shows its effect as fast as possible. The goal is that our own
code costs no extra frame, in the Playroom when the script asks for no delay; for an animation that counts for its
start, not its end. So count frames of latency, not 16 ms from tap to screen: the touchscreen, the phone and the browser
take longer than that even when our code takes no time, and the owner expects about 30 ms to be reachable (2026-12-19).
This is a goal, not a requirement, on every surface: missing it is no reason for a review round. Keep work that need not
be between input and output, such as storage, checks and maintenance, off that path, in parallel or while the interface
waits, where practical. Work that must run in sequence to stay correct, for example to avoid race conditions, stays in
sequence (owner, 2026-12-04). A gain on that path of less than a frame counts too: "ik wil goede performance dus een
halve frame is ook goed" ("I want good performance, so half a frame is good too"; owner, 2026-12-21). Read a gain after
a tap at the reply row's frame callback, counted from when the page handles the tap's release, against `main` in the
same sitting: a row that enters the page sooner and then waits for the same style work has saved nothing (the runtime
and Playroom coordinator's measure, 2026-12-21).

**No pointless work in the Playroom.** Useful work is done; pointless work is not. Useful work done once is not done
again while its result still holds, because the second and third time are pointless: the Playroom once took about
400 ms to show a photo after a press, because things were computed three times, thrown away twice and only used the
third time. Looking ahead to win the player time is useful work. While nothing heavy happens, the Playroom leaves the
CPU alone, like a quiet web page, so a phone does not grow warm or drain its battery for nothing. This is about real
waste: holding a landing over a trifle, such as one spare wake beside a step the player sees anyway, is nitpicking
(owner, 2026-12-14, 2026-12-15 and 2026-12-21).

| Perspective | The question to ask |
| --- | --- |
| **Steve Souders**, [High Performance Web Sites](https://stevesouders.com/examples/rules.php) | Which request holds up the first useful view, which can run beside it, and which work can wait until asked for? |
| **Ilya Grigorik**, [High Performance Browser Networking](https://hpbn.co/) | On a repeat visit, can the person use the last valid view at once, and how cheaply does the browser learn of a change? |
| **Jeremy Wagner, Philip Walton and Barry Pollard**, [Optimize INP](https://web.dev/articles/optimize-inp) | From a press or key to the next visible response, where did the time go: input delay, handler work or presentation? |
| **Paul Lewis and Chrome DevTools**, [rendering performance](https://web.dev/articles/rendering-performance) | When the content scrolls or a timer changes, which parts of the screen and which rendering stages do work? |
| **WebKit's power guidance**, [web content and power](https://webkit.org/blog/8970/how-web-content-can-affect-power-usage/) | Once the person stops, what keeps waking the page, a Worker or the GPU, and does it serve them? |
| **Markus Winand and PostgreSQL**, [Use The Index, Luke](https://use-the-index-luke.com/) and [EXPLAIN](https://www.postgresql.org/docs/current/using-explain.html) | How much data does the query read and compute for what the page shows, and does work multiply with rows or time buckets? |

A review measures what the change can affect: input to visible feedback and the request chain to useful content; a
fresh, a repeat and a changed-data visit; transferred bytes by code, data and media; query count, time and rows for a
changed route; and a quiet sample of the settled page, a scroll and a running timer, with the browser and hardware named.
A rendering technique alone is no measured cost: the timers of an earlier Playroom design ran a gaming laptop at full
power with twenty CSS timers updating 60 times a second, and a later SVG design solved it (owner, 2026-12-04).

**Performance in a UI pull request, a trial.** Its body carries one fixed scenario of the touched surface, such as Start
of a pinned Tease in the Playroom, with a row for each figure the change can affect (transfer, requests, time to the
result, query cost) and columns for `main`, the pull request, the delta and a dated reference, measured the same way on
both. It has no ceilings and no bot until the trial has shown sensible budgets, and the goal of no extra frame is no
budget (owner, 2026-12-04).

## Writing

Players are not technical: expect the average social-media user. Text a player sees uses the
[glossary](../PRODUCT.md#terminology)'s player words (a Tease, not a package) and no browser or engine terms. Text for
creators uses the glossary's creator words. Check when a message appears and that each claim in it matches the code or
accepted contract. An error says in plain words what happened and what the person can do, and what is safe where the
reader may fear a loss; the cause, with the real error and its code, goes under a collapsed **Technical details**
(owner, 2026-11-11). Each cause the code tells apart gets its own message, never two joined with "or", and no error
blames the reader ("invalid", "you entered the wrong …"). Before a choice that affects their work, say what it keeps,
replaces or loses (owner, 2026-12-10).

- Explain a setting by what changes when it is on, who sees the change, and what it keeps, where the label and its
  options leave those unclear; show a visual change in place where words cannot. A switch or checkbox names what
  happens when it is on, never a negative such as "Disable hints".
- Help that a creator opens for something advanced is written for a beginner who has never programmed: first the idea in
  everyday words, then why the feature exists and what it does, then what each control does. In the Random draw dialog,
  for someone who debugs a script for the first time, three sentences were too short (owner, 2026-12-19).
- Present tense for a current state, past tense for a finished event, a verb on a control that acts. One meaning per
  verb across the product: **Delete** removes for good, **Remove** takes out of a list or a link, **Clear** empties
  stored values, **Cancel** stops an action, **Close** shuts a dialog or panel.
- Ordinary words, short active sentences, sentence case, a calm and direct tone; say a thing once. In prose, whole
  sentences that address the reader as you and your, with everyday contractions (can't, won't, you'll), no filler such
  as "Please", "Successfully" or "Note:", no bold words in the middle of a text, which read as AI slop (owner,
  2026-12-19), and numbers as digits (3 values); read it aloud.
- Write a screen's heading, body, button labels and feedback together, with what a screen reader announces. Show a
  message only when there is something to know or do, where it is needed. In instructions, name a control the reader
  still has to find.
- Read each new or changed message with only what its reader has at that moment.

Examples from the Playroom (owner, 2026-12-10):

| Before | After |
| --- | --- |
| "Copy this to report the problem. It holds nothing of the Tease." / "Not copied" | **Error details** / "Copy these details if you report this problem." |
| "Your saved session couldn't be checked." | **Browser storage didn't respond** / "We couldn't load your session or saved data. Try again." |
| "Start begins a new session. Saved data stays." | **This session can't continue** / "You'll need to start again. Your saved data won't be lost." |
| "This ends the current session. Progress it has not saved is lost; afterwards, Start begins a new session with the imported data." | "This ends your current session. You'll start again with the imported data." |

The text of a compiler or runtime message follows [Messages](../DIAGNOSTICS.md#messages); this guide covers where such
a message shows, how it is announced, and how the person recovers from it, in the editor or the Playroom.

References: GOV.UK's [writing for user interfaces](https://www.gov.uk/service-manual/design/writing-for-user-interfaces),
Apple's [HIG on writing](https://developer.apple.com/design/human-interface-guidelines/writing), Microsoft's
[Writing Style Guide](https://learn.microsoft.com/en-us/style-guide/welcome/), Torrey Podmajersky's *Strategic
Writing for UX*, and Nielsen Norman Group's
[error-message guidelines](https://www.nngroup.com/articles/error-message-guidelines/).

## Visual system

A visible decision is made deliberately and as part of one system. No technique is banned for itself: a gradient, a
rounded card, a system font or a centred layout is fine where it serves a role. The problem is an unexamined bundle of
defaults that could belong to any product.

- **Palette:** a small role-based tonal system; the accent does real hierarchy or identity work, checked in the rendered
  states, and does not wash every surface.
- **Typography:** deliberate type roles. A system font is fine when it serves the product.
- **Surfaces and shape:** a small surface vocabulary and coherent radii, borders, shadows and dividers.
- **Layout rhythm:** composition comes from the task and the information, not a default of centred headings over equal
  cards; cards, a list or a table are chosen by the grouping and comparison the reader needs.
- **Icons and imagery:** one icon system and domain-relevant media.
- **Motion:** it communicates state, hierarchy or cause.

Accessibility, readable hierarchy and clear interaction stay stronger constraints than novelty. Surfaces feel related
without sharing one composition.

### Colour roles

Start from a small tonal system mapped to semantic roles: application and subtle backgrounds; component backgrounds for
default, hover and pressed or selected; passive, interactive and strong or focus borders; solid accent fills and their
states; lower- and higher-emphasis text. A neutral control moves through neutral states and an accent control through
its accent; do not turn every hover into the accent. Focus is its own state and changes no geometry. Keep as few
near-identical surface tints as the hierarchy allows, without flattening real roles. Judge tonal steps perceptually
(OKLCH or Oklab) and text and controls with contrast checks; colour-distance numbers are diagnostics, not thresholds.

Keep application chrome apart from content identity: speaker, avatar, package and media colours may arrive at run time
and never become fixed application accents. A role keeps its colour across layouts. Inverse text is a text role, and a
disabled control has a recognizable neutral state.

Use CSS `oklch()` for palette primitives in one theme-owning place, mapped to semantic tokens that components use; a
theme changes the mapping, not component rules. Technical mask colours and content colours are outside this. The
default structure is the Radix twelve-step role bands, without a Radix dependency: steps 1–2 backgrounds, 3–5 component
states, 6–8 borders, 9–10 solid accent, 11–12 text. The values are the project's; do not copy Radix values or invent
steps to fill all twelve. A surface's specification owns its palette, such as the [Playroom's](PLAYROOM-UI.md).

### Defaults and the control baseline

Theme defaults, component defaults, state colours and content accents each have one owner; do not define one moving
default in CSS and in JavaScript or data unless one deliberately overrides the other. Local identity styling never
repaints unrelated chrome.

New surfaces start from one restrained control vocabulary, deviating where the component, workflow, accessibility or
composition gives a concrete reason:

- a `1px` neutral border and moderate non-pill rounding: `6px` for compact icon and tool controls, `7–8px` for inputs,
  containers and primary buttons;
- flat ordinary controls, without shadows for affordance;
- neutral states `border-subtle`, `border-interactive` on hover, `border-strong` while pressed;
- the solid accent family for primary actions, with its own hover and pressed roles;
- a `2px` accent focus outline with `1px` separation;
- paint-only hover and press feedback, unless movement means something;
- a toggle that unfolds details uses the shared disclosure trigger (in the Playroom
  `player/vue/src/components/ui/collapsible/CollapsibleDisclosure.vue`): left-aligned with a leading chevron that turns
  while open, not a full-width outlined button with a trailing chevron, which reads as a select;
- button placement (owner, 2026-12-10, 2026-12-19): in a dialog, at the bottom right, with Cancel or Close left of the
  main action; where they do not fit side by side, stacked at full width, never a staggered row; on a card in a page
  with left-aligned text, left-aligned under that text; on a hallway screen with one main action, that action centred
  under the card, as **Start** and **Continue** are.

A surface's specification owns its exact sizes, spacing and palette unless this baseline adopts them.

## Engineering guardrails

### One owner for geometry

Grid tracks, reserved space, margins, media bounds, title clearance, safe-area room and scroll regions each have one
identifiable owner. If two selectors set the same geometric property for the same state, ask which owner is wrong before
adding an override. Responsive CSS describes real changes, not base geometry restated per breakpoint. Visual effects stay
paint-only: colour, opacity, shadow, outline, mask, filter.

### Presence, reservation, content and interaction

For any docked, collapsible, floating or overlay region, keep apart its visual surface, the space the layout reserves for
it, the controls and content that stay usable, and the layer that receives or blocks input. A change to one does not
silently change the others. An overlay or scrim that intercepts outside input prevents click-through. Keep automatic
responsive defaults apart from explicit choices: resizing or rotating never silently undoes a person's open, closed,
docked or expanded choice unless the product decides so, and state changes are explicit and testable.

### Content independent of demo markup

Behavior attaches to durable containers and data, not to placeholder elements, and keeps working when real media,
canvas, custom UI or site content replaces a demo. Decorative effects are clipped to their surface, take no input unless
that is their purpose, and never stand in for hidden layout. Repeated content, such as messages, actions, settings and
results, is data rendered by shared code; add an abstraction only for a concrete repeated responsibility.

### Anchored UI inside usable space

Popovers and anchored menus use the surface's component primitives for semantics, focus, dismissal and collision-aware
placement (flip and shift), not hand-kept offsets. The trigger works by pointer, keyboard and touch; outside press and Escape
dismiss, and focus returns where appropriate. Add no positioning dependency without a requirement the foundation cannot
meet.

## Design from the function

Decide first which information, colour and interaction a screen or component needs for what it is for, and design from
there. When room is short, those keep it: what only identifies or decorates (an avatar, a name, a title the player has
already seen) gets smaller or goes first, and the content and the buttons stay (owner, 2026-12-02).

What opens from an element grows out of that element as one whole: from its place, in its own material and continuous
through the change, so the person sees one thing change state, not a second thing stuck on beside it (owner,
2026-12-02, 2026-12-18). A tooltip is a fallback where nothing better is found (owner, 2026-12-18).

The timer pill in the title bar of the Playroom's prototype (branch `proto/playroom-screens`, not on `main`; #5137) is
an example of what this means, not a rule. Both versions below do the same thing. On the left, a separate "+2" button
opens a white card beside the pill, and the list reads as something stuck on. On the right, the pill itself, "+2"
included, unfolds into the list in the bar's own colour, and the whole feels like one thing (owner, 2026-12-19).

![The timer list before and after: a separate +2 button and a white card beside the pill, then the pill unfolding into
the list](examples/timer-pill-before-after.png)

Before designing a screen, take two or three real situations of the person who uses it, not the fields the software
happens to have and no invented personas, and answer for each: which decision they make here; which practical
condition spoils it if they learn it too late; which information helps that decision and what can go. List the needs
that are assumptions rather than known, beside the prototype, for the owner to keep or strike (owner, 2026-12-10).

A passing internal step gets no message of its own, and a mechanism's design does not settle what a person is shown:
text and announcements alike need something to know or do ([Writing](#writing)). A new flow lists its screens and
messages, including those only a screen reader hears: the words, when each comes, and what the person does with it;
doubtful screens or messages go to the owner with that list (owner, 2026-12-06).

Every revision of a design the owner judges comes with the links of a working prototype he can try himself and with
a small set of labelled pictures that shows every variant, the compared options side by side; it need not show every
combination: the phone in light and the desktop in dark, for example, already show both sizes and both themes. It says
when there are more pictures. Trying it finds what no picture shows (owner, 2026-12-02, 2026-12-08). Two recordings
shown side by side run in sync, from the same input and at the same speed, so that a difference he sees is the product's
and not the recording's (owner, 2026-12-18). To judge whether something moves well, the owner gets a recording of the
variations, one movement at a time, long enough to look at, at normal speed and slowed down: four at once could not be
judged. With it comes something to try by hand that suits the case, such as #7425's page, where one picks the version
and the screen, plays it slower and moves through it with a finger; the two strengthen each other. The link to try it
stands at the top (owner, 2026-12-19, 2026-12-20). How something feels is the owner's to judge, by playing: agents do
not grasp it (owner, 2026-12-23). An agent measures and builds, and brings it to try early (the owner's assistant).

How a new design reaches him. These are means to his intent in [the workflow](../DEVELOPMENT-WORKFLOW.md#normal-flow);
the coordinators change them where another way serves it better (owner, 2026-12-19):

- A maker makes the prototype together with a sparring partner, who also uses the running prototype itself and looks at
  it as he would. The two are one piece of work.
- He may take a prototype into a session of his own with a builder and hand it back as what he has in mind. What he
  approves or hands back is what the build is held to.
- Every approved design has one findable place: its branch on the forge, and one comment headed as his approval that
  names its head and holds its pictures at a phone's and a desktop's size. The surface's document lists it per screen,
  as the Playroom's does under [Approved designs](PLAYROOM-UI.md#approved-designs), and every brief for that screen
  cites it.
- A better idea for a screen he approved is a quick mock beside the current screen. It gets one independent look from
  the [perspectives](#perspectives-and-scores), without the coordinator's own requirements, and goes to him along with
  the next thing he looks at anyway.
- A prototype that changes something shared, such as the theme, a dialog's frame or the title bar, goes to him alone
  and first.
- A prototype is brought up to date just before he looks, its note names the `main` it stands on, and it is sent the
  moment it is ready.
- A small touch, such as a word, a colour or a rounding, lands with one picture of before and one of after for each
  screen it alters, on a phone or a desktop, whichever shows it; no full set. On a screen he approved he sees that
  picture before it lands (owner, 2026-12-23).

On a surface with an approved design, start from it and reuse its patterns and components, as the
[Playroom's approved screens](PLAYROOM-UI.md#follow-the-approved-playroom-screens) say.

### Design by sparring

For design work where the owner's taste decides, such as a screen, a piece of UI or an animation, a maker builds a working prototype and spars about it with a partner, before the owner looks at it and before production. The partner takes the owner's role: it looks at the work as the relevant visionaries would, drawing on all it knows of their work, not only the one question the UI guide gives each (it reads the guide's perspectives and his decisions for that screen before it starts, and asks itself, for instance, whether Jobs would find this beautiful), and judges the whole and each element, so a good whole does not carry a weak element. The lenses give it the right mindset; they are not there to produce a report. The maker thinks through the same perspectives while it builds, not only when the partner asks. The partner also opens the running prototype itself, uses it as a player would, tries things out and looks for anything odd, and talks from that feeling; pictures the maker sends help, but looking at them and answering is a review, not sparring, because pictures show what the maker chose to show and a player meets everything else (owner, 2026-12-19).

They start broad. First they look at what already exists for this kind of thing: how well-made apps and design systems solve it (for a message's motion, for instance, Telegram, iMessage and Material Design), as inspiration and as a yardstick. From that and their own ideas the maker quickly makes several rough mocks, so different that each shows another direction; the partner picks two or three worth trying, asks for more if none convinces it, or adds ideas of its own ("try one where ..."). Only those few are worked out further, each as a quick working version, so they can feel how it moves and responds; together they choose one to work out as the prototype the owner sees. The few working versions go to him too, in his demo with the finished one, so he sees what else was tried. For a small touch, such as a word or a colour, this step is not needed.

Sparring is a conversation: short messages back and forth about what one sees, what feels wrong and what could work instead, a little longer when the intent needs it. For example, the maker asked "Any objection in one or two sentences?", and the partner answered in two: no objection, but painting the press at once flashes the button when a scroll starts on it, so clear it when the touch is cancelled. The partner is free in how it spars. A grade is fine, but not a table of every element, perspective and grade each time, and not the long report of a final review or audit. So brief it as a sparring partner, not as a reviewer with a review to deliver. Both look at the same working prototype, push back with arguments and try real alternatives. Each says when the other's way of working does not suit it, and together they find one that suits both.

Ideally the partner comes from another lab, so two models trained on different data bring out the best in each other. That is an intent, not a requirement, and who builds may matter little. Where motion matters, a model that can watch video (today Astra) records itself using the interface and watches it back for jumps and odd moments that stills miss; the other can work from pictures and frames. The maker starts its own partner and talks with it directly, and the owner talks with the maker directly, so the lines stay short.

What made it work:
- They start from what exists and why: `main` and the owner's earlier words and decisions for that screen, cited by their comment link. When the partner proposed scrolling inside the code block, the maker cited his "Why scroll inside the code block at all?"; the partner withdrew it and improved the design within that choice. A departure from what he chose is shown as a conscious option, never made silently. The maker gets his approved design for that screen in its brief, by its place, so starting from it does not depend on someone remembering it.
- The partner names as a principle the fault the owner feels but cannot put into words, such as "a second thing turns up, instead of the same thing growing". Each round removes one more thing that was stuck on.
- They work on one element at a time, try it with real touches on a real phone, and give the owner a link he can try himself. They show him the whole screen on a phone and a desktop, folded and unfolded, alongside close-ups.
- They measure instead of guessing: only the intended edge moves, at phone and desktop sizes, at the top, middle and end.
- One design language: the same fade says "there is more" everywhere, and the same motion and timing are used everywhere.

What the two disagreed on and did not settle goes to the owner in a sentence or two with the prototype, not hidden in a result that looks agreed.

The independent UI design review comes at the end, not in rounds during the sparring.

This describes an intent. Where part of it does not help the work, say so and adjust.

## The blank canvas

AI-built UI tends to the average: the same glows, shadows and layouts as every other product. On a surface with no
approved design, such as the future Laravel frontend or a logo, do not copy the average; take a deliberate design risk
tied to the task (owner, 2026-12-04). Start with representative content and a real task. In a runnable prototype,
compare a familiar composition with one deliberate choice of hierarchy, typography, imagery or navigation that expresses
the product, and name the improvement that would justify keeping it. Keep familiar controls, access to the task, a
stable layout and recovery. Ask which part of the composition comes from the real Tease, community or creator workflow,
and whether it keeps its identity without decorative gradients, glows and stock art. Do not trade one fashionable
default for another merely to look distinctive. The owner judges the result through the prototype and pictures of
[Design from the function](#design-from-the-function).

## Creator experience

Without creators there are no Teases, so their experience is first-class. Debug works well for a beginning creator
without becoming very complex, and still presents all needed information, advanced information included (owner,
2026-12-04). A debugger for a story differs from one for code: start from the story event (what just happened, where the
script waits, what can change it, how to go on), and reach source, values, conditions, timing and earlier outcomes from
there. Give an expert a short route to exact source and state without the beginner's path. In the Writer's Den, valid
source is discoverable and the first error actionable. Try a change once as a new creator and once as one who needs the
exact cause, with Victor's and the Whyline's questions in [Perspectives and scores](#perspectives-and-scores).

## UI design review

The UI work bullet in [Self-review and assigned review](../review-and-audit/IMPLEMENTATION-AND-REVIEW.md#self-review-and-assigned-review)
sets who reviews and when. The reviewer exercises the task and its changed states in the built flow, or before the
build in the prototype or the design, at the supported sizes and inputs the change touches, and has pictures of the real
page, or of the prototype or the design. Where the change moves something, the reviewer also
[records it in use](../testing/VERIFY-PLAYROOM-AND-BRIDGE.md#local-browser-smoke-and-future-host-e2e-gate) and watches
that as a video, or has a model watch it that can: pictures and single frames do not show whether it moves well (owner,
2026-12-16, 2026-12-18, 2026-12-19). Where that failed, the review says what was tried. The reviewer first lays the
pictures beside the design the owner approved for that screen (`tools/player-pictures/sheet.mjs` makes labelled sheets
of the two) and says whether it is still that design. Only after that does it give scores (owner, 2026-12-19). It
scores the change as a whole and each screen, dialog or feature on its own ([Scores](#perspectives-and-scores)).
Findings follow the normal finding classes. An existing screen or text is judged as a new one would be: being on `main`
does not make it right, and what looks wrong is reported (owner, 2026-12-07).

The review follows the person's whole journey through the changed flow, from where it starts through completion or
recovery, across the screens that already exist, and uses each working control on the way to check that it does what
its label says, or in a static design traces the action each control stands for (owner, 2026-12-07). It first names
what the person needs to know or do on that journey and challenges every screen, card, message or step of the change
that serves none of it ([Writing](#writing)), with
the change's added, changed and removed texts in front of it. A new word for something the product or the language
reference already names, such as **Play here** for **Continue**, is a finding; the product's word with a place added,
such as **Continue here**, is the same word. A fault on a screen the change does not touch, and that does not depend
on the change, is listed apart, for an issue, and is no finding against the change. A brief may add to the review but
never narrows it or settles which screens, messages or words exist; only an owner decision about the review's scope
narrows it. A repair that adds a screen, card or message gets the same review. For a compile error or warning the
review judges its wording, place and recovery; whether it exists is settled where it is defined (V30 and
[`DIAGNOSTICS.md`](../DIAGNOSTICS.md)) (owner, 2026-12-06).

**Checklist.** An extra pass after the review, not its limit: a fault the guide names is a finding whether this list
names it or not (owner, 2026-12-07). Where the behavior is implemented, the reviewer tries it and checks the code; for a
static design or a part of a prototype not yet implemented, it traces the intended behavior in the design and names what
remains unverified.

- Each control does what its label says. A button's label names the action in one word; two or three only where one
  would be unclear, such as **Keep waiting**; never a sentence.
- The result of every choice offered is clear; none is left for the reader to guess. The reviewer tries each choice
  and checks in the code why each message appears, what recovery it offers and what each choice keeps, replaces or
  loses.
- Where the product can recover by itself, it does; where nothing was lost, nothing is said.
- An error says in plain words what happened, and why where the reader would otherwise wonder whether it was meant.
- Only words from the glossary, one for each thing; text a player sees has no creator or technical words.
- A thing is said once; what the reader can infer is cut; the software is not a person who asks or thinks. The
  reviewer reads the text aloud, with what a screen reader announces.
- A control the change adds or moves is built as the controls beside it are, and stands in the same place at every
  supported size; where it differs, the review says whether that is right.
- Each control and screen the change adds is named in the review with one sentence on whether it earns its place. A
  design's own choice is judged like any other; only an owner decision that names the control settles it.

**Examples.**

*The dialog after a lost engine.* Before, every lost engine showed this dialog:

```text
The session stopped unexpectedly
You can continue from the last kept point. Progress since then may be lost.
[ Continue from last kept point ]   [ Close ]
```

| In that dialog, before | After | Why |
| --- | --- | --- |
| The dialog after every lost engine | Play goes on by itself. Only where the last action was lost, a notice at the bell: "The Playroom restarted after an error. The last thing you did wasn't saved." The dialog shows only when the engine is lost again shortly after. | Nothing to do when nothing was lost; the notice says what happened and why. |
| **Continue from last kept point** | **Continue** | A sentence that repeats the text; "kept point" is no player word. |
| **Close**, which led to the hallway | **Exit** | The label promised to close the dialog. |
| The text told what Continue does, not Close | Each button's result is clear from its label | No choice is left for the reader to guess. |
| A first draft of the notice: "Your last answer wasn't saved, so you'll be asked again." | "The last thing you did wasn't saved." | The reader infers the rest; a tap is no answer; the Playroom does not ask. |

## Change and verification

Before editing, identify the owning module or layer and the invariants that must stay. For a responsive or interaction
change, exercise the fit boundary and both sides of it, portrait and landscape, short windows, the supported sizes,
automatic and manual panel states, resizing, input inside and outside overlays, keyboard focus, touch press, scroll
position and safe areas, as relevant. Text that a creator, a player or a file supplies varies in length and shape, so
exercise it that way, across those sizes, and never with one example: a long word with no place to break, or many
entries, fails where a short name fits. For visual-only work, compare key layout rectangles before and after, so that
decoration changes no geometry. Reproduce a reported bug and inspect the computed layout and state before naming a cause
from a screenshot. When several fixes in a row add special cases around one invariant, stop and reassess ownership or
the state model. Remove experimental styling, or fold it into its owner, once a direction is accepted.

Current breakpoints, colours, fonts, demo media, labels, shapes and framework choices are implementation details unless
a controlling source accepts them, as [`PLAYROOM-UI.md`](PLAYROOM-UI.md) does for selected Playroom values. This guide
does not override architecture, security, runtime, package, accessibility, product or host and Playroom protocol
decisions owned elsewhere.
