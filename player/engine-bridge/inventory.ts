/* What the Playroom's main realm may load, which `tests/player/player-main-realm.test.ts` checks against the source. */

/** The `src/` modules the main realm may load, grouped by why. */
export const ALLOWED_SOURCE: readonly {
  readonly reason: string;
  readonly modules: readonly string[];
}[] = [
  {
    reason: "Values, numbers, text and colours, as the Playroom formats and checks them",
    modules: [
      "src/angle.ts",
      "src/code-points.ts",
      "src/color.ts",
      "src/conversions.ts",
      "src/deterministic-math.ts",
      "src/duration.ts",
      "src/lasting-id.ts",
      "src/color-text.ts",
      "src/named-colors.ts",
      "src/numeric-functions.ts",
      "src/runtime/errors.ts",
      "src/runtime/values/base64.ts",
      "src/runtime/values/plain-data.ts",
      "src/runtime/values/serializable-values.ts",
      "src/runtime/values/text-length.ts",
      "src/runtime/values/value-text.ts",
      "src/runtime/values/value-types.ts",
      "src/values/records.ts",
      "src/values/type-text.ts",
      "src/values/value-kinds.ts",
      "src/values/value-predicates.ts",
    ],
  },
  {
    reason: "Language facts and rules that presentation and answer checks read",
    modules: [
      "src/choice-values.ts",
      "src/form-fields.ts",
      "src/image-input.ts",
      "src/interaction-answers.ts",
      "src/interaction-completion.ts",
      "src/interaction-limits.ts",
      "src/language-facts.ts",
      "src/loop-rules.ts",
      "src/message-markup.ts",
      "src/message-presentation.ts",
      "src/public-keys.ts",
      "src/save-rules.ts",
      "src/shown-text-rules.ts",
      "src/speaker-terms.ts",
      "src/web-url.ts",
    ],
  },
  {
    reason: "Plan and source format types and constants; no plan is held",
    modules: ["src/plan/model.ts", "src/plan/source-location.ts", "src/source.ts", "src/token.ts"],
  },
  {
    reason:
      "Checks of host and storage data at the Playroom's persistence boundaries, the revisions a kept session's formats name, the checkpoint format's JSON writer, and the test for a native stack overflow, which that writer and the bridge share",
    modules: [
      "src/canonical-json.ts",
      "src/external-data-capture.ts",
      "src/plan/validation-support.ts",
      "src/runtime/entries/abi.ts",
      "src/runtime/event-validation.ts",
      "src/runtime/host-data/script-storage.ts",
      "src/runtime/host-data/stored-files.ts",
      "src/runtime/snapshot/checkpoint-json.ts",
      "src/runtime/snapshot/snapshot-format.ts",
      "src/session-formats.ts",
      "src/stack-exhaustion.ts",
    ],
  },
  {
    reason: "Readers of a published session's actions, media, timed work, draws and previews",
    modules: [
      "src/published-view.ts",
      "src/runtime/actions/form/editing.ts",
      "src/runtime/actions/form/shared-helpers.ts",
      "src/runtime/actions/form/submission.ts",
      "src/runtime/actions/form/ui-state.ts",
      "src/runtime/actions/interrupts.ts",
      "src/runtime/actions/model.ts",
      "src/runtime/background/exact-interpolation.ts",
      "src/runtime/background/media.ts",
      "src/runtime/debug/debug-preview.ts",
      "src/runtime/debug/debug-trace-limits.ts",
      "src/runtime/operations/timed-work.ts",
      "src/runtime/random/random-alternatives.ts",
      "src/runtime/random/random-kinds.ts",
      "src/runtime/scopes/capture-copy.ts",
    ],
  },
  {
    reason:
      "The form of the hash a publication names its plan by (#3155), and Debug's recording of the page's rows (#3040)",
    modules: ["src/runtime/values/sha256.ts", "src/text-hash.ts"],
  },
  {
    reason: "The reader of the source file a stop's line of code comes from (#6047)",
    modules: [
      "src/runtime/debug/source-sidecar.ts",
      "src/source-sidecar.ts",
      "src/token-classes.ts",
    ],
  },
  {
    reason: "The Start context: the host's time zone and presentation, sampled in the page",
    modules: ["src/temporal-capture.ts", "src/temporal.ts"],
  },
  {
    reason: "Regular expressions (RE2) for the text helpers above",
    modules: ["src/regex-case-pairs.ts", "src/regex-engine.ts", "src/regex.ts"],
  },
  {
    reason: "Test-only work counters, inert in production",
    modules: ["src/validation-testing.ts"],
  },
];

/** The modules that hold the engine, which run in the Playroom's Worker. */
export const WORKER_MODULES: readonly string[] = [
  "player/runtime/runtime-adapter.ts",
  "player/runtime/script-identity.ts",
  "player/engine-bridge/engine-host.ts",
  "player/engine-bridge/player-ops.ts",
  "player/runtime/compile-project.ts",
  "player/debug/debug-view.ts",
  "player/debug/random-decisions.ts",
];
