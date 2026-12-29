# Playroom UI foundations

The shared presentation contract of every Standard Playroom surface: surface hierarchy, Playroom conditions,
geometry and overflow, interaction states and input methods, z-order and overlays, themes, and accessibility.
The authority and evidence rules of the [overview](../PLAYROOM-UI.md) apply to it.

## Surface hierarchy

The Standard Playroom fills the available Playroom viewport and uses the following normal presentation regions. A region
may reserve space, overlay another region, or temporarily hide according to the responsive and custom-presentation
rules, but changing a backing surface must not implicitly delete unrelated controls.

```text
+-----------------------------------------------------------------------+
| tools menu / panels | Stage                                            |
|                     | top title / global controls overlay             |
|                     | timer / background-control overlay at the right |
|                     +-------------------------------------------------+
|                     | transcript, including foreground controls       |
|                     | composer overlay at the bottom                  |
+---------------------+-------------------------------------------------+
```

`stage` is the structural name. Standard image/video/media presentation is one kind of stage content; later canvas,
custom HTML, games, and other accepted custom presentation may use the same structural region without forcing the
surrounding Playroom geometry to change.

### Visual hierarchy

- **Canvas surface:** the continuous Playroom background, including stage and conversation ambience.
- **Chrome surface:** the tools menu and opaque tools drawer.
- **Component surface:** tool panels, composer, and ordinary Standard controls. The composer's bar is 96 % opaque, with
  no backdrop blur (owner, 2026-12-16).
- **Media-control surface:** translucent title/global controls and timer material over the stage; a top-bar control's
  hover and press also draw a ring in the material's ink inside it, which the photo behind cannot cancel as it can the
  fill's change.
- **Stage surface:** the structural primary-content region; media may use its available rectangle.
- **Content identity:** speaker, authored control, and theme colours remain distinct from unrelated application chrome
  roles; the Stage photo's colours colour the play area's background alone
  ([Stage and media presentation](STAGE-MEDIA-AND-TIMERS.md#stage-and-media-presentation)).

The tools framework sits beside the primary stage/conversation composition on comfortable layouts and becomes an
overlay drawer when constrained. Title/global controls and the timer/background rail overlay the stage. Foreground
controls belong to the transcript scroll surface; the composer overlays its bottom. The stage and transcript remain
present even when empty.

## Playroom conditions

The Playroom combines independent conditions rather than choosing a phone, tablet, or desktop mode. The Playroom exposes
them on its shell; [`usePlayerConditions.ts`](../../../player/vue/src/interaction/usePlayerConditions.ts) owns their
shared browser signals. Add a responsive rule to the condition that describes its actual constraint; do not infer device
identity or add a separate width breakpoint for touch or rounded corners.

| Condition | Signal | Current behavior |
| --- | --- | --- |
| Horizontal space | Usable visual-viewport width compared with the greater of `900px` and the complete minimum dock composition, including the open sidebar's width as shown | The tool owner switches between a dock and an overlay drawer. A narrow desktop window can use the drawer; at the default `16rem` sidebar the dock needs `961px`, and a larger browser font needs more. |
| Vertical space | Usable visual-viewport height; `<= 700px` is the current compact baseline | Timers use compact presentation when either the horizontal or vertical condition is constrained. Fullscreen is a separate state. |
| Touch and hover | `any-pointer: coarse` and `any-hover: hover`, independently; each pointer event still identifies the pointer actually used | Touch taps, mouse hover, and keyboard focus retain their distinct menu behavior, including on hybrid devices. Primary coarse input without hover identifies the fallback corner-clearance case. The composer's default focus reads the input last used before these ([Answer and use dialogs](ANSWER-AND-USE-DIALOGS.md)). |
| Raised software keyboard | Composer input focused while the visual viewport shrinks by more than the current `120px` detection allowance on a touch-capable browser | The composer uses the normal reading width above the keyboard; Send keeps the existing focus behavior. |
| Composer edge clearance | Browser safe-area inset; when it reports zero, a touch-first viewport spans the screen width and the composer is at the bottom near its sides | Only the composer receives up to `32px` side clearance. A narrow browser window on a touchscreen laptop keeps the normal composer width. This does not change the transcript, tool layout, or bottom spacing. |
| Fullscreen top clearance | Browser top safe-area inset; in fullscreen, a touch-first viewport reaching the display edge also needs a minimum when the browser reports zero at a camera cutout | The Playroom shell begins its usable rectangle below that clearance. Media, title controls, tools, transcript, and composer all stay inside it. The canvas background continues behind the clearance. Normal presentation uses the browser-reported inset. |

These conditions can overlap. For example, a tablet in split screen can have constrained horizontal space, touch
input, and a raised keyboard at the same time. Fullscreen is a Playroom/browser state, separate from a future package
full-Playroom takeover.

Use available dimensions rather than device classes. Portrait/landscape or aspect ratio may be used as an optimization
signal when both axes are constrained: a tall shape can spend relatively more vertical space to preserve horizontal
content, while a wide/short shape can preserve vertical control extent because horizontal reading room is more abundant.
A narrow tall desktop window and a similarly shaped phone should therefore converge on the same layout reasoning.
Foldables likewise use their currently available dimensions rather than a special device category.

The supported sizes are the [guide's](../DESIGN-AND-REVIEW-UI.md#supported-sizes-and-capability): a phone in landscape
counts only where its visible height is at least 600 px, as an unfolded foldable's may be; a normal phone in landscape
is no test case or layout target (owner, 2026-12-04, replacing the portrait-only decision of 2026-11-13).

Manual open/closed tool intent is preserved across resizing and rotation when the tool region owns focus or remains the
active interaction context. A responsive change must not spontaneously open a previously closed drawer. When an open
docked strip becomes an overlay drawer while focus is elsewhere, it may close so that it does not unexpectedly block the
active Playroom region. A future persistent user preference may refine this session-local policy separately.

The Playroom must size against the currently usable visual viewport when a software keyboard or similar browser UI reduces
available space. A pinch magnifies the Playroom as it stands, as a photo is magnified, and never lays it out again; a
browser's own zoom does lay it out again (owner, 3 December 2026, 65833 on #5137). The notification panel and a tool
panel's menu keep their place on the magnified page, so that a finger can bring each part of them into view.

## Global geometry and overflow

The Playroom shell itself does not normally scroll. Scrolling belongs to the specific region that owns the overflowing
content. Major numerical values below are POC reconstruction/tuning baselines unless explicitly marked otherwise.

| Item | POC baseline / intended rule |
| --- | --- |
| Playroom viewport | full viewport width and currently usable visual-viewport height; `100dvh` is the CSS baseline and the outer document is not the normal scroll owner |
| Playroom chrome outer spacing | fixed `8px` for top controls, menu edges and right rail; independent of root font size |
| Playroom chrome control size | compact controls use `calc(1rem + 16px)`; top controls share a size derived from icon/text size and padding |
| top-control overlay | shared control size plus `8px` outer spacing above and below; it does not reserve a separate title row in the stage/conversation split |
| content below top controls | one 16px visible gap from the controls' lower edge to the first tool-menu control or timer; no separate outer timer-halo space is reserved |
| stage/conversation allocation | user-adjustable split, currently starting at 60% stage / 40% conversation; the starting ratio and panel minimums remain provisional. See [Stage and media presentation](STAGE-MEDIA-AND-TIMERS.md#stage-and-media-presentation) |
| tool panel | independent width presets, currently `14rem`, `18rem`, `24rem`, and `32rem`, with `18rem` as the default; available dock/drawer space may cap the rendered width. These values remain provisional |
| readable conversation maximum | current `880px` reading width inside a `896px` outer column; keep a cap for ultrawide readability and visually retest, including browser zoom |
| protected primary content | the current fit calculation protects a `380px` conversation baseline plus surrounding chrome/gutters; remeasure with the complete dock composition |
| normal conversation side gap | current `8px` on each side of the reading width; the narrow composer has separate edge clearance |
| constrained tools drawer | shows the menu or one active tool; the active tool's selected width is capped at `90%` of usable viewport width. Its saved wide-layout width is preserved |

Keeping the stage roughly square when practical is a design goal, not a hard 1:1 layout invariant. The goal exists so
both portrait and landscape media remain useful. Side panels should not casually crush the stage into a narrow strip,
but a rigid 1:1 rule must not cause surprising responsive transitions. Final dock/overlay decisions should use the full
set of layout constraints.

Current dynamic safe-area insets reported by the browser affect Playroom chrome and controls. The bottom composer has the
limited touch-first side-clearance fallback described above because browsers can report zero beside rounded corners;
viewport width comparisons tolerate small browser rounding and scrollbar differences. The whole Playroom viewport has a
scoped touch-first top minimum in fullscreen when a browser reports zero despite drawing through a camera cutout. Do not
infer a device model or apply that fallback to a narrow desktop window, including one with touch input. A maximized
touch-first rectangular screen can still qualify because the web platform cannot report its corner shape. Stage/media
remains allowed to occupy its complete visual region rather than receiving identical safe-area padding by default.
Development-only Visual Lab controls live in the development preview. Their fixture content and provisional
presentation values do not redefine this specification. The shared `2px` focus outline remains the accepted Playroom
baseline rather than a tuning control.

Scrolling ownership:

- transcript: vertical conversation scrolling, with one native browser scroll owner across the reading column, both
  margins and its overlay thumb, so wheel units and motion match everywhere in the conversation region;
- tool-panel strip: horizontal scrolling in the dock when the open panels exceed its allocation;
- each tool body: its own vertical scrolling;
- right background-control/status stack: vertical scrolling when needed;
- composer input: internal vertical scrolling after its constraint-based growth limit;
- Playroom shell: no normal scrolling. A finger that moves down over it does not reload the page as a phone's browser
  otherwise does, since that would stop a Tease halfway; the browser's own reload button does. Hosted, the parent page
  sets this while a room stands, because a frame's own setting has no effect; the hallway keeps the browser's gesture.

Input axes remain predictable. Vertical wheel input stays vertical and horizontal wheel input stays horizontal; reaching
an edge on one axis must not silently repurpose that input to the other axis. Nested content should not create a second
scrollbar for the same axis/responsibility.

### Typography and visible control geometry

Current typography and component geometry are provisional visual baselines. Values marked for tuning may change through
`Visual Lab` before production without implying a compatibility promise.
The reading size is shared by transcript bubbles, loose prose, and composer input. Headings scale relative to that size,
and authored `[size]` spans scale relative to their containing text, including inside headings. Changing the reading
size therefore scales ordinary text, headings, and authored size spans together without changing Playroom chrome text.

| Element | Current Playroom baseline |
| --- | --- |
| UI font stack | system stack `ui-sans-serif, system-ui, sans-serif`; the POC bundles no UI web font |
| title | `14px`, weight `500` |
| speaker name | current bubble attribution uses `0.75rem`, weight `500`; this remains a visual baseline |
| speaker message and loose prose | shared reading size `1rem` (16px at the current browser base), line-height `1em + 8px`; authored speaker font may replace the UI font |
| player-authored message | shared reading size, following the same transcript rhythm |
| normal composer text / Send | composer uses the shared reading size; Send remains `14px`, weight `700` |
| narrow composer text | composer keeps the shared reading size; Send remains `14px` |
| timer time/value | tabular numerals; size follows timer diameter, with smaller text for visible times of one hour or more. Mystery typography does not expose duration; exact type proportions remain provisional |
| Playroom action button label | `0.875rem` (14px at the current browser base), weight `600`, line-height `1.3` |
| global controls | shared derived top-control size and corner radius (`--player-top-control-radius`), also for the truncating title pill and the sidebar's own controls, tool icons, and panel-header controls; display controls share a translucent group |
| dialog box | the shared dialog's defaults, which a dialog of its own layout (Random draw, the code's lightbox) replaces: `24px` padding, at least `16px` from the window's left and right edges, and the close (X), in px, so a larger browser font gives its room to the content; one column no wider than the box. In every dialog, a title keeps `20px` clear of the close (X), on both sides while it is centred, and a button's label wraps where even stacked at full width it does not fit, and breaks within a word that even a whole line does not hold. A native field whose own content is wider than the column, Lock's time or the storage editor's Type, scrolls sideways on its own until its redesign (#7548). At 360 px wide and up to 32 px browser text, no dialog is wider than the window (#7268) |
| dialog close (X) | a `32px` button with a `20px` icon, centred `24px` from the dialog's top and right edges; its click target reaches `4px` further on each side (`40px`) |
| dialog that scrolls | a dialog's final group and its buttons, brought into view by focus, by a Tab the browser scrolls for or by the dialog itself, keep the dialog's padding below them (`24px`; a scroll margin, which a control's own margin overrides), as scrolling to the end shows it; at a scroller's end, only the room it has (the Random draw picker's `1rem` inset). The final group is every `DialogActions` row; a custom final group carries `data-dialog-final` in its template, or it gets no room. Only final groups and their controls get this margin, so fields and every other control scroll as before; a nearest scroll can leave part of a group taller than the view out of it. Not covered: a Tab that wraps round the dialog's end, which the focus scope moves without scrolling (#7501). (#7434) |
| tool panel | per-tool width presets capped by available allocation; see the global geometry table |
| tool-panel header | shared chrome spacing/control sizes; a title, reordering grip, Panel settings, and pin control. Panel settings uses a compact trigger when its full label does not fit |
| integrated composer shell (POC tuning candidate) | `42px` high for one line at the current reading size, `24px` corner radius, `2px` vertical padding, and `8px`/`4px` start/end padding |
| composer input / Send (POC tuning candidate) | `36px` minimum height at the current reading size; input has `6px` vertical padding and grows upward for longer text, a question's hint included; Send keeps its full button bounds while its fill is inset `2px` vertically |
| right background control | wraps inside the current stage-rail allocation and uses the shared Playroom action-button material; exact rail sizing remains provisional |

Tool-panel header and body share one component surface. The header separator and shared controls provide hierarchy
without adding a second chrome-colour band.

The shared UI guide adopts the current `1px` border, moderate-radius, visible-focus, and interaction-state
vocabulary as a shared starting baseline. Playroom-specific widths, heights, and spacing remain owned here rather than
becoming universal dimensions.

## Interaction states and input methods

### Neutral controls

Ordinary neutral controls use the shared progression without geometric movement:

1. default: quiet control surface with `border-subtle`;
2. hover: `border-default` plus `surface-hover` fill;
3. pressed/active: `border-strong` plus `surface-pressed` fill;
4. keyboard focus: a `2px` outline in the neutral `focus-ring` role, the primary text tone, with `2px` visible
   separation and no layout shift. The outline is the only focus mark; components add no ring of their own. The
   Playroom's neutral colour and `2px` separation replace the shared accent and `1px` baseline, so focus looks alike in
   both modes, does not follow an author's accent, and stays apart from the accent of primary actions;
5. disabled: dedicated readable disabled surface/border/text roles and non-interactive semantics/cursor behavior.

A mouse's pointer is a hand over whatever it can press: a button, link, menu row, select or disclosure, and the label of
a checkbox, radio or switch. Over a disabled control it is not, and dragging, resizing and text fields keep their own
shapes (#8400).

A non-interactive status item is a separate semantic/visual class, not a disabled control.

### Primary and authored control colours

The primary `Send` action uses the Playroom/theme solid accent family. Per-control authored colour does not redefine the
Playroom accent; changing the global accent belongs to an explicit theme API. Destructive text, such as a refused
value's reason, takes the text tone of the notices' error colour, not the accent (`status-error-text`,
`player/theme/palette.ts`; owner, #4674); destructive fills and borders keep the solid accent, and the stop dialog's
mark behind a failing expression the accent's tint. Once a change has settled, that text reads at the palette's text
target by WCAG 2.1 on each surface it sits on, as the opaque sRGB bytes the theme writes for both; a colour transition
follows [Stage and media presentation](STAGE-MEDIA-AND-TIMERS.md#stage-and-media-presentation). A wider-gamut or deeper
display, a forced-colour mode and any other backing are outside that check.

For supported authored Standard controls, the developer provides only a base/fill colour. The Playroom derives enabled
hover/pressed states from that fill, keeps Playroom-owned focus/disabled treatment, and chooses readable black or white
label text; Standard control text colour is not separately author-overridable. Derived colours are presentation state,
not compiler/source semantics. The calculation is an implementation detail provided it gives the same readable result
and does not repaint unrelated Playroom chrome, speaker identity, or theme accent.

### Input capability and motion

Playroom scroll regions use theme-colored overlay scrollbars that hide when inactive. Visibility may be configured per region;
the exact hover-versus-scroll choice remains under visual evaluation.
They do not reserve extra content width or introduce another panel border. Native text-editing fields retain their
browser scroll behavior with matching scrollbar colors.
Apart from the conversation, a scroll region is a Tab stop, with a name for a screen reader, only while its content
scrolls, as measured when Tab is pressed in the page (#8684); a player who comes into the page from outside it can meet
an earlier answer once (#8682).

- hover styling applies whenever the actual browser/input capability supports hover; do not infer it from desktop versus
  phone. A phone/tablet with a mouse or hover-capable pen may legitimately receive hover feedback;
- touch/coarse activation uses pressed/active feedback without requiring hover;
- keyboard focus remains visible through `:focus-visible`-equivalent behavior;
- actual interactive controls take precedence over viewport-wide pacing-skip gestures;
- functional motion is allowed for carousel/snap movement, drawer/rail transitions, mystery-timer indeterminate motion,
  edge fades, fullscreen auto-hide chrome, content entering the transcript, and similarly meaningful state transitions;
- `prefers-reduced-motion` reduces/removes non-essential animation while preserving understandable state changes: a
  dialog, the drawer, the notification panel, a menu, a tooltip and their scrims then show and leave at once.

## Z-order, overlays, and click-through

The complete blocking/custom-overlay and critical-global-control hierarchy is not yet implemented in the Playroom; a
script's popup and a notice's toast follow it
([Foreground interaction presentation](ANSWER-AND-USE-DIALOGS.md#foreground-interaction-presentation)).

The maintained relative layering direction is:

1. ordinary Standard Playroom content;
2. floating timer/background-control surfaces;
3. tools drawer and its scrim, with the drawer above its own scrim;
4. blocking modal or custom overlay;
5. critical fullscreen/global auto-hide controls needed to leave or operate the Playroom.

Exact numeric `z-index` values are implementation detail. The drawer scrim intentionally intercepts outside activation.
Vue owns the state and content of popovers and anchored menus, and repository-owned shadcn-vue/Reka primitives give
their semantics, focus, dismissal and collision-aware placement.
Decorative stage/media effects are pointer-neutral. Floating right controls remain interactive over the stage. A visible
overlay must not create accidental click-through into covered controls.

Custom tool/stage HTML/CSS is confined to its assigned surface and cannot escape through accidental selectors or
`z-index`. A deliberate full-Playroom takeover uses its future explicit capability rather than CSS leakage from a smaller
custom surface.

## Default themes

The Standard Playroom generates its semantic colour roles from a theme intent (`player/theme/palette.ts`) and applies
them before components consume them. The defaults are a warm light theme (surface hue `70°`, tint `75%` of the mode's
chroma cap, rose accent `#D63B61`) and a cool dark theme (surface hue `240°`, otherwise the same surface intent, blue
accent `#2255EE`). Switching light/dark applies that mode's default palette and keeps the contrast choice. A Stage
photo's colours replace the background's surface intent while it shows
([Stage and media presentation](STAGE-MEDIA-AND-TIMERS.md#stage-and-media-presentation)). Generated values and contrast targets
remain provisional and are tuned through `Visual Lab`.
Under the Controls tint A/B test's B, the controls take the theme accent's hue at the mode's chroma cap (C and D at 75
and 50 %), at the theme's own luminance for their tone, so their text keeps its contrast, whatever a photo colours and
also where the Photo accent's A switches the accent. Where sRGB holds too little colour at a control's tone, as at light
mode's, the control takes the nearest lower tone that holds it, above the canvas's, so a light-mode control is darker
than the theme's own; its hover and pressed tones stay the theme's. It goes by role: what uses the palette's control
surfaces takes it (buttons, the story's choices, selects), and the composer's bar and the top bar each by a role of
their own; a disabled control keeps its colours without the tint; the shared media material (the camera's and the
viewfinder's) and the conversation's surfaces do not.

The palette follows the project-owned Radix-inspired twelve-step role-band convention described in the shared UI guide;
there is no Radix runtime or CSS dependency.

## Theme and customization boundary

The application palette does not own speaker/person colours, authored transcript spans, authored per-control fills, or
technical masks; the Stage photo's colours feed it
([Stage and media presentation](STAGE-MEDIA-AND-TIMERS.md#stage-and-media-presentation)). The Playroom/theme accent remains
theme-owned; local control colour never changes it, and only the Stage photo does, under the Photo accent A/B test's A.

Standard Playroom theme precedence is: explicit user-selected theme, package/developer-selected default, then platform
default. A package may select a default but cannot force it against a user override.

Custom themes are standalone, light, or dark. A developer may provide one or a light/dark pair; both variants are not
required. A standalone theme is used as authored. A mode-qualified theme uses the variant matching the effective
light/dark mode; a missing variant falls back to the corresponding platform theme. Do not synthesize or auto-convert it.
Exact author-facing schema/names remain upstream API work. Theme registration, user/package precedence, and
missing-variant fallback are not yet implemented in the Playroom.

Standard theming covers defined semantic colour roles, not arbitrary CSS. Geometry, fonts, spacing, DOM/chrome
ownership, and other Standard Playroom properties remain Playroom-owned unless a later explicit capability says otherwise.
Authored speaker/rich-text/control colours that carry script meaning are content semantics, not theme defaults. User
theme or accessibility preferences must preserve that meaning: for example, a story-defined red control cannot simply
be recoloured blue. Accessibility treatment may add or alter non-semantic presentation while retaining the authored
distinction. Theme API shape, preference persistence beyond [Playroom Settings](OPEN-TOOLS-AND-CHANGE-SETTINGS.md#playroom-settings), exact authored-colour
fallback mechanics, and numeric accessibility thresholds remain open; see [OPEN-DECISIONS.md](../../OPEN-DECISIONS.md). Ordinary
transcript text does not accept unrestricted raw HTML. Fully custom HTML/CSS/TypeScript uses the separate custom
view/tool/stage capability inside the accepted sandbox.

## Accessibility invariants

Higher-authority ADR 0018 requires a programmatic accessible name for every Standard UI text field, number field, choice
group, and button. The Playroom preserves that requirement regardless of visible hint text or authored styling: a button's
visible label is its accessible name, and the localized default names it only when the label is blank.

Additional maintained presentation invariants:

- keyboard focus is visibly distinguishable and does not rely on hover;
- touch interaction does not depend on hover state;
- drawer dismissal is available through outside activation and `Escape`;
- actual controls take precedence over viewport pacing-skip gestures;
- disabled controls remain readable and distinguishable from enabled quiet states;
- status items expose non-interactive semantics rather than disabled-button semantics;
- switches/toggles and selects expose their correct control semantics;
- tool-carousel next/previous controls and horizontal scrolling remain keyboard/pointer accessible when those controls are
  present;
- authored Standard control fills receive Playroom-owned readable black/white label text;
- reduced-motion preference suppresses non-essential motion without changing layout or interaction semantics.

Text sizes are decided ([Supported sizes and capability](../DESIGN-AND-REVIEW-UI.md#supported-sizes-and-capability)).
Final minimum-control sizing, custom-view accessibility responsibility, and exact numeric contrast requirements remain
controlled by accepted accessibility requirements plus unresolved decisions; do not invent a project-wide threshold here
without an accepted source.
