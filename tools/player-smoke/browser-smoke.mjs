// The browser smoke's run, which `tools/player-browser-smoke.mjs` starts once its guard passes; that file holds
// its contract.
import { copyFile, cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { execFile, spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { MANIFEST_FORMAT, MANIFEST_VERSION } from "../../dist/player/publication/manifest.js";
import { findChromium } from "../find-chromium.mjs";
import {
  closingLayersScenario,
  closingRecovery,
  CLOSING_LAYER_FILES,
} from "./scenarios/closing-layers.mjs";
import { pressBehindScenario } from "./scenarios/press-behind.mjs";
import { reducedMotionScenario } from "./scenarios/reduced-motion.mjs";
import { debugMenuOffScenario, debugRoomScenario } from "./scenarios/debug-room.mjs";
import { debugRecordingScenario } from "./scenarios/debug-recording.mjs";
import { debugRecoveryScenario } from "./scenarios/debug-recovery.mjs";
import {
  debugRewindEntryScenario,
  debugRewindScenario,
  debugRewindStageScenario,
} from "./scenarios/debug-rewind.mjs";
import {
  debugRecordingContinueFaultsScenario,
  debugRecordingContinueScenario,
} from "./scenarios/debug-recording-continue.mjs";
import {
  debugRecordingStorageScenario,
  RECORDING_SPACE_FILES,
  recordingSpaceScenario,
} from "./scenarios/debug-recording-storage.mjs";
import {
  DEBUG_STEPS_AUDIO_FILES,
  debugStepsAudioScenario,
  DEBUG_STEPS_AUDIO_ENDED_FILES,
  debugStepsAudioEndedScenario,
  debugStepsKeptScenario,
  debugStepsPanelScenario,
  debugStepsScenario,
  debugStepsUnavailableScenario,
} from "./scenarios/debug-steps.mjs";
import {
  DEEP_PATH,
  debugRandomAdoptScenario,
  debugRandomFormScenario,
  debugRandomHandoffScenario,
  debugRandomKeptScenario,
  debugRandomKindsScenario,
  debugRandomLostScenario,
  debugRandomOpeningScenario,
  debugRandomPathScenario,
  debugRandomSitesScenario,
  debugRandomStepsAndTimeScenario,
  debugRandomWaitDialogScenario,
  debugRandomWaitingScenario,
  debugRandomWithdrawnScenario,
} from "./scenarios/debug-random.mjs";
import { generatedButtonScenario } from "./scenarios/generated-button.mjs";
import {
  GENERATED_MEDIA_BLOCK_FILES,
  GENERATED_MEDIA_FILES,
  generatedMediaBlocksScenario,
  generatedMediaScenario,
} from "./scenarios/generated-media.mjs";
import { generatedPackageScenario } from "./scenarios/generated-package.mjs";
import {
  hostedDebugRoomScenario,
  hostedDefaultFocusScenario,
  hostedFrameLossScenario,
  hostedFrameReloadScenario,
  hostedPlayroomScenario,
  hostedRewindScenario,
  hostedTabsScenario,
  hostedRefusedSessionScenario,
  hostedUnansweredReadsScenario,
  themeModeKeptScenario,
} from "./scenarios/hosted.mjs";
import { releaseKeepsSessionScenario } from "./scenarios/releases.mjs";
import { publishedFilesScenario } from "./scenarios/published-files.mjs";
import { prefillsScenario } from "./scenarios/prefills.mjs";
import { formChoiceListScenario } from "./scenarios/form-choice-list.mjs";
import { formLayoutScenario } from "./scenarios/form-layout.mjs";
import { rootMarksScenario, tapRestyleScenario } from "./scenarios/restyle.mjs";
import { PHOTO_ASPECT_FILES, photoAspectScenario } from "./scenarios/photo-aspect.mjs";
import { playroomWorkScenario } from "./scenarios/work-sources.mjs";
import { RAIL_STOPS_FILES, railStopsScenario } from "./scenarios/rail-stops.mjs";
import { screenEdgeScenario } from "./scenarios/screen-edge.mjs";
import { clockDueScenario } from "./scenarios/clock-due.mjs";
import { TIMER_RING_FILES, timerRingScenario } from "./scenarios/timer-ring.mjs";
import {
  softKeyboardBlurScenario,
  softKeyboardComposerGrowthScenario,
  softKeyboardFormAnswerScenario,
  softKeyboardFormFieldScenario,
  softKeyboardMagnifiedScenario,
  softKeyboardMagnifiedNoticesScenario,
  softKeyboardNarrowedScenario,
  softKeyboardPasswordToTextScenario,
  softKeyboardPickerScenario,
  softKeyboardPrefilledScenario,
  softKeyboardTallQuestionScenario,
  softKeyboardTextToPasswordScenario,
} from "./scenarios/soft-keyboard.mjs";
import { composerStatesScenario, instantAnswersScenario } from "./scenarios/answers.mjs";
import { freshPressScenario } from "./scenarios/fresh-press.mjs";
import { questionStaysScenario } from "./scenarios/question-stays.mjs";
import { readExtra } from "./extra.mjs";
import { leftOutText, listedEntries, runListed } from "./core-refusals.mjs";
import { NOT_PLAYED, notPlayed } from "./changed-build.mjs";
import { playScenarios, ScenariosFailed, stopAtFirstOption } from "./scenario-run.mjs";
import { NEEDS, PART_RECORD, partOption, splitNames } from "./smoke-parts.mjs";
import { scriptRefusal } from "./script-refusal.mjs";
import { AT_DENSITY, machineArguments, withMachine } from "./machine.mjs";
import { recordPage, writeStop } from "./stop-record.mjs";
import { settleArtifacts } from "../failure-artifacts.mjs";
import { FIXTURE_PACKAGES, startSmokeServer } from "./server.mjs";
import * as driver from "./driver.mjs";
import { pairClips } from "./clips/pair.mjs";
import { recordClip } from "./clips/record.mjs";
import {
  connectCdp,
  reservePort,
  setViewport,
  terminateBrowser,
  waitForBrowser,
  waitForBrowserClose,
  watchBrowser,
} from "./driver.mjs";
import {
  editCompileScenario,
  lateInitialLoadScenario,
  unansweredCatalogScenario,
} from "./scenarios/playground.mjs";
import {
  conversationScenario,
  entrancesScenario,
  insecureOriginScenario,
  messageUpdatesScenario,
  packageScenario,
} from "./scenarios/conversation.mjs";
import { followAtHeightsScenario, smartFollowScenario } from "./scenarios/smart-follow.mjs";
import { conversationWheelScenario } from "./scenarios/conversation-wheel.mjs";
import { transcriptMovesScenario } from "./scenarios/transcript-moves.mjs";
import {
  defaultFocusScenario,
  keyboardScenario,
  lostFocusScenario,
} from "./scenarios/keyboard.mjs";
import { dialogActionsScenario } from "./scenarios/dialog-actions.mjs";
import { dialogsAtLargeTextScenario, LONG_WORDS } from "./scenarios/dialogs-at-large-text.mjs";
import {
  pacingSkipScenario,
  pacingSkipCameraScenario,
  pacingSkipTapScenario,
  pacingSkipTwoGatesScenario,
  pacingSkipScrollScenario,
} from "./scenarios/pacing.mjs";
import { destructiveTextScenario } from "./scenarios/destructive-text.mjs";
import { ownFaultScenario } from "./scenarios/own-fault.mjs";
import { withOwnFault } from "./own-fault.mjs";
import {
  stopDebugOffScenario,
  debugHistoryStorageScenario,
  generatedSessionTransferScenario,
  generatedStoragePlayScenario,
  keptSessionScenario,
  savedDataExportScenario,
  savedDataImportScenario,
  scriptStorageScenario,
  sessionTransferScenario,
} from "./scenarios/storage.mjs";
import {
  abChoicesLeaveScenario,
  cameraScenario,
  packageCameraScenario,
  photoColourScenario,
  photoFadeBackgroundScenario,
  photoFormatsScenario,
  photoVignetteScenario,
  soundWithoutNetworkScenario,
  viewfinderScenario,
} from "./scenarios/media.mjs";
import {
  composerEditPathScenario,
  generatedLockScenario,
  lockKeptScenario,
  lockScenario,
  passwordCompositionScenario,
  passwordInterruptionScenario,
  passwordScenario,
  publicKeyScenario,
} from "./scenarios/lock.mjs";

const LAN_HOST = "player-lan.test";
/** The window each scenario starts in, whatever the one before it left. */
const WINDOW = [1440, 900];
await main();

async function main() {
  const extra = await readExtra(process.env, FIXTURE_PACKAGES);
  const stopAtFirst = stopAtFirstOption(process.env.PLAYER_SMOKE_STOP_AT_FIRST);
  const part = partOption(process.env.PLAYER_SMOKE_PART);
  const tree = part === null ? null : await checkedOut();
  const chromium = await findChromium();
  if (chromium === null) {
    console.log("player-browser-smoke: SKIP Chromium executable not available");
    return;
  }

  const { server, address, origin } = await startSmokeServer(
    FIXTURE_PACKAGES,
    extra?.packages ?? null,
  );
  const debugPort = await reservePort();
  const profile = `/tmp/teasescript-player-chromium-${process.pid}`;
  await mkdir(profile, { recursive: true });
  const browser = spawn(
    chromium,
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      // Two synthetic cameras that show the test card for the camera scenarios, like a phone's front and back cameras;
      // permissions are granted or denied per scenario through CDP.
      "--use-fake-device-for-media-stream=device-count=2",
      // A local-network name for the same server: plain HTTP there is not a secure context, unlike 127.0.0.1.
      `--host-resolver-rules=MAP ${LAN_HOST} 127.0.0.1`,
      ...machineArguments(),
      `--remote-debugging-port=${debugPort}`,
      "--remote-allow-origins=*",
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  const chromiumWatched = watchBrowser(browser);
  const browserClosed = waitForBrowserClose(browser);

  let scenarioError;
  let scenarioFailed = false;
  let cleanupError;
  const started = performance.now();
  // Each scenario the run reached with its seconds; a stop at one scenario ends in the last.
  const ran = [];
  // Each scenario that failed with its error, unless the run stopped at it.
  const failed = [];
  const leftOut = [];
  // The names of the scenarios the run was asked for, before a part of them was taken.
  let all = [];
  try {
    const target = await waitForBrowser(debugPort, browser, chromiumWatched);
    // Each scenario's closure reads this binding when it runs, so a fresh page after a failure reaches the next one.
    let cdp = await connectCdp(target.webSocketDebuggerUrl);
    try {
      await cdp.call("Page.enable");
      await cdp.call("Runtime.enable");
      let exported;
      const scenarios = [
        [
          "playground",
          async () => {
            // The page the last late load left, with an example's plan current.
            await lateInitialLoadScenario(cdp, origin);
            await editCompileScenario(cdp);
          },
        ],
        ["unansweredCatalog", () => unansweredCatalogScenario(cdp)],
        ["scriptStorage", () => scriptStorageScenario(cdp, origin)],
        ["conversation", () => conversationScenario(cdp, origin)],
        ["pacingSkip", () => pacingSkipScenario(cdp, origin)],
        ["pacingSkipTap", () => pacingSkipTapScenario(cdp, origin)],
        ["pacingSkipTwoGates", () => pacingSkipTwoGatesScenario(cdp, origin)],
        ["pacingSkipScroll", () => pacingSkipScrollScenario(cdp, origin)],
        ["pacingSkipCamera", () => pacingSkipCameraScenario(cdp, origin)],
        ["freshPress", () => freshPressScenario(cdp, origin)],
        ["questionStays", () => questionStaysScenario(cdp, origin)],
        ["smartFollow", () => smartFollowScenario(cdp, origin)],
        ["followAtHeights", () => followAtHeightsScenario(cdp, origin)],
        ["keyboard", () => keyboardScenario(cdp, origin)],
        ["defaultFocus", () => defaultFocusScenario(origin)],
        ["lostFocus", () => lostFocusScenario(origin)],
        ["hostedDefaultFocus", () => hostedDefaultFocusScenario()],
        ["dialogActions", () => dialogActionsScenario(cdp, origin)],
        [
          "dialogsAtLargeText",
          () =>
            withPackageCopy("debug-room", (debugOrigin) =>
              withPackageCopy(
                "garden",
                (wordsOrigin) => dialogsAtLargeTextScenario(cdp, origin, debugOrigin, wordsOrigin),
                LONG_WORDS,
              ),
            ),
        ],
        ["insecureOrigin", () => insecureOriginScenario(cdp, `http://${LAN_HOST}:${address.port}`)],
        ["package", () => packageScenario(cdp, origin)],
        ["keptSession", () => keptSessionScenario(cdp, origin, profile)],
        ["releaseKeepsSession", () => releaseKeepsSessionScenario(cdp)],
        ["publishedFiles", () => publishedFilesScenario(cdp)],
        ["hostedPlayroom", () => hostedPlayroomScenario(cdp)],
        ["hostedRewind", () => hostedRewindScenario(cdp)],
        ["hostedDebugRoom", () => hostedDebugRoomScenario(cdp)],
        ["hostedTabs", () => hostedTabsScenario(cdp, debugPort)],
        ["hostedFrameLoss", () => hostedFrameLossScenario(cdp, debugPort)],
        ["hostedFrameReload", () => hostedFrameReloadScenario(cdp, debugPort)],
        ["hostedRefusedSession", () => hostedRefusedSessionScenario(cdp)],
        ["hostedUnansweredReads", () => hostedUnansweredReadsScenario(cdp)],
        ["themeModeKept", () => themeModeKeptScenario(cdp, origin)],
        [
          "savedDataExport",
          async () => {
            exported = await savedDataExportScenario(cdp, origin, profile);
          },
        ],
        ["savedDataImport", () => savedDataImportScenario(debugPort, origin, exported)],
        ["sessionTransfer", () => sessionTransferScenario(debugPort, origin, profile)],
        [
          "generatedSessionTransfer",
          () =>
            withGeneratedPackage("ask", (generated) =>
              generatedSessionTransferScenario(debugPort, generated, profile),
            ),
        ],
        [
          "generatedStoragePlay",
          () =>
            withGeneratedPackage("storage-default-waits", (generated) =>
              generatedStoragePlayScenario(debugPort, generated, profile),
            ),
        ],
        [
          "generatedMedia",
          () =>
            withGeneratedPackage(
              "media-start",
              (generated) => generatedMediaScenario(cdp, generated),
              GENERATED_MEDIA_FILES,
            ),
        ],
        [
          "generatedMediaBlocks",
          () =>
            withGeneratedPackage(
              "media-cue-pass",
              (generated) => generatedMediaBlocksScenario(cdp, generated),
              GENERATED_MEDIA_BLOCK_FILES,
            ),
        ],
        ["generatedButton", () => generatedButtonScenario(cdp, origin)],
        ["generatedPackage", () => generatedPackageScenario(cdp, origin)],
        ["stopDebugOff", () => stopDebugOffScenario(cdp, origin, profile)],
        ["ownFault", () => withOwnFault((faulty) => ownFaultScenario(cdp, faulty))],
        ["debugMenuOff", () => debugMenuOffScenario(cdp, origin)],
        ["debugRoom", () => debugRoomScenario(cdp, origin, profile)],
        ["debugRecording", () => debugRecordingScenario(cdp, origin)],
        ["debugRecordingContinue", () => debugRecordingContinueScenario(cdp, origin)],
        ["debugRecordingContinueFaults", () => debugRecordingContinueFaultsScenario(cdp, origin)],
        ["debugRecordingStorage", () => debugRecordingStorageScenario(cdp, origin)],
        [
          "debugRecovery",
          () => withHeldRecoveryBuild((origin, build) => debugRecoveryScenario(cdp, origin, build)),
        ],
        ["debugRewind", () => debugRewindScenario(cdp, origin)],
        ["debugRewindStage", () => debugRewindStageScenario(cdp, origin)],
        ["debugRewindEntry", () => debugRewindEntryScenario(cdp, origin)],
        [
          "closingLayers",
          async () => {
            await withPackageCopy(
              "rewind-stage",
              (copy) => closingLayersScenario(cdp, copy),
              CLOSING_LAYER_FILES,
            );
            await withPackageCopy("kept-session", (copy) => closingRecovery(cdp, copy));
          },
        ],
        ["pressBehind", () => pressBehindScenario(origin, debugPort)],
        [
          "railStops",
          () =>
            withPackageCopy(
              "work-sources",
              (copy) => railStopsScenario(cdp, copy),
              RAIL_STOPS_FILES,
            ),
        ],
        [
          "reducedMotion",
          () =>
            withPackageCopy(
              "rewind-stage",
              (copy) => reducedMotionScenario(cdp, copy),
              CLOSING_LAYER_FILES,
            ),
        ],
        [
          "recordingSpace",
          () =>
            withPackageCopy(
              "recording-space",
              (copy) => recordingSpaceScenario(cdp, copy),
              RECORDING_SPACE_FILES,
            ),
        ],
        ["debugSteps", () => debugStepsScenario(cdp, origin)],
        ["debugStepsPanel", () => debugStepsPanelScenario(cdp, origin)],
        [
          "debugStepsAudio",
          () =>
            withPackageCopy(
              "debug-steps",
              (copy) => debugStepsAudioScenario(cdp, copy),
              DEBUG_STEPS_AUDIO_FILES,
            ),
        ],
        [
          "debugStepsAudioEnded",
          () =>
            withPackageCopy(
              "debug-steps",
              (copy) => debugStepsAudioEndedScenario(cdp, copy),
              DEBUG_STEPS_AUDIO_ENDED_FILES,
            ),
        ],
        [
          "debugStepsKept",
          () => withHeldDebugBuild((held, build) => debugStepsKeptScenario(cdp, held, build)),
        ],
        [
          "debugStepsUnavailable",
          () =>
            withHeldDebugBuild((held, build) => debugStepsUnavailableScenario(cdp, held, build)),
        ],
        ["debugRandomKinds", () => debugRandomKindsScenario(cdp, origin)],
        [
          "debugRandomPath",
          () =>
            withPackages(
              "teasescript-deep-path-",
              (packages) =>
                mkdir(join(packages, DEEP_PATH.name, ...DEEP_PATH.folders), { recursive: true }),
              DEEP_PATH.name,
              (deep) => debugRandomPathScenario(cdp, deep),
              DEEP_PATH.files,
            ),
        ],
        ["debugRandomSites", () => debugRandomSitesScenario(cdp, origin)],
        ["debugRandomWaiting", () => debugRandomWaitingScenario(cdp, origin)],
        ["debugRandomStepsAndTime", () => debugRandomStepsAndTimeScenario(cdp, origin)],
        ["debugRandomKept", () => debugRandomKeptScenario(cdp, origin)],
        ["debugRandomLost", () => debugRandomLostScenario(cdp, origin)],
        [
          "debugRandomForm",
          () => withHeldDebugBuild((held, build) => debugRandomFormScenario(cdp, held, build)),
        ],
        ["debugRandomAdopt", () => debugRandomAdoptScenario(cdp, origin)],
        [
          "debugRandomHandoff",
          () => withHeldDebugBuild((held, build) => debugRandomHandoffScenario(cdp, held, build)),
        ],
        [
          "debugRandomOpening",
          () => withHeldDebugBuild((held, build) => debugRandomOpeningScenario(cdp, held, build)),
        ],
        ["debugRandomWaitDialog", () => debugRandomWaitDialogScenario(cdp, origin)],
        ["debugRandomWithdrawn", () => debugRandomWithdrawnScenario(cdp, origin)],
        ["debugHistoryStorage", () => debugHistoryStorageScenario(cdp, origin)],
        ["photoColour", () => photoColourScenario(cdp, origin, profile)],
        ["photoFormats", () => photoFormatsScenario(cdp, origin)],
        ["soundWithoutNetwork", () => soundWithoutNetworkScenario(cdp, origin)],
        ["destructiveText", () => destructiveTextScenario(cdp, origin)],
        ["photoVignette", () => photoVignetteScenario(cdp, origin)],
        ["photoFadeBackground", () => photoFadeBackgroundScenario(cdp, origin)],
        ["abChoicesLeave", () => abChoicesLeaveScenario(cdp, origin)],
        ["messageUpdates", () => messageUpdatesScenario(cdp, origin)],
        ["conversationWheel", () => conversationWheelScenario(cdp, origin)],
        ["transcriptMoves", () => transcriptMovesScenario(cdp)],
        ["entrances", () => entrancesScenario(cdp, origin)],
        ["camera", () => cameraScenario(cdp, origin)],
        ["viewfinder", () => viewfinderScenario(cdp, origin)],
        [
          "packageCamera",
          () =>
            withGeneratedPackage("capture", (generated) => packageCameraScenario(cdp, generated)),
        ],
        ["lock", () => lockScenario(cdp, origin)],
        ["password", () => passwordScenario(cdp, origin)],
        ["passwordInterruption", () => passwordInterruptionScenario(cdp, origin)],
        ["passwordComposition", () => passwordCompositionScenario(cdp, origin)],
        ["composerEditPath", () => composerEditPathScenario(cdp, origin)],
        ["lockKept", () => lockKeptScenario(cdp, origin)],
        [
          "generatedLock",
          () =>
            withGeneratedPackage("lock-file", (generated) => generatedLockScenario(cdp, generated)),
        ],
        ["publicKey", () => publicKeyScenario(cdp, origin, profile)],
        ["prefills", () => prefillsScenario(cdp, origin)],
        ["instantAnswers", () => instantAnswersScenario(cdp, origin)],
        ["composerStates", () => composerStatesScenario(cdp, origin)],
        ["softKeyboardTextToPassword", () => softKeyboardTextToPasswordScenario(cdp, origin)],
        ["softKeyboardPasswordToText", () => softKeyboardPasswordToTextScenario(cdp, origin)],
        ["softKeyboardBlur", () => softKeyboardBlurScenario(cdp, origin)],
        ["softKeyboardPicker", () => softKeyboardPickerScenario(cdp, origin)],
        ["softKeyboardFormAnswer", () => softKeyboardFormAnswerScenario(cdp, origin)],
        ["softKeyboardFormField", () => softKeyboardFormFieldScenario(cdp, origin)],
        ["softKeyboardTallQuestion", () => softKeyboardTallQuestionScenario(cdp, origin)],
        ["softKeyboardNarrowed", () => softKeyboardNarrowedScenario(cdp, origin)],
        ["softKeyboardMagnified", () => softKeyboardMagnifiedScenario(cdp, origin)],
        ["softKeyboardMagnifiedNotices", () => softKeyboardMagnifiedNoticesScenario(cdp, origin)],
        ["softKeyboardComposerGrowth", () => softKeyboardComposerGrowthScenario(cdp, origin)],
        ["softKeyboardPrefilled", () => softKeyboardPrefilledScenario(cdp, origin)],
        ["formLayout", () => formLayoutScenario(cdp, origin)],
        ["formChoiceList", () => formChoiceListScenario(cdp, origin)],
        ["tapRestyle", () => tapRestyleScenario(cdp, origin)],
        [
          "photoAspect",
          () =>
            withPackageCopy(
              "page-timed",
              (copy) => photoAspectScenario(cdp, copy),
              PHOTO_ASPECT_FILES,
            ),
        ],
        ["rootMarks", () => rootMarksScenario(cdp, origin)],
        ["playroomWork", () => playroomWorkScenario(cdp, origin)],
        ["screenEdge", () => screenEdgeScenario(cdp, origin)],
        ["clockDue", () => clockDueScenario(cdp, origin)],
        [
          "timerRing",
          () =>
            withPackageCopy("page-timed", (copy) => timerRingScenario(cdp, copy), TIMER_RING_FILES),
        ],
      ];
      const plays = new Map(scenarios);
      for (const [name, { scenario, density }] of AT_DENSITY)
        scenarios.push([
          name,
          () =>
            withMachine(
              { density },
              async (page) => {
                const usual = cdp;
                cdp = page;
                try {
                  await setViewport(cdp, ...WINDOW);
                  await plays.get(scenario)();
                } finally {
                  cdp = usual;
                }
              },
              name,
            ),
        ]);
      const own = new Set(scenarios.map(([name]) => name));
      const listed = listedEntries(own);
      const taken = (extra?.scenarios ?? []).filter(([name]) => own.has(name));
      if (taken.length > 0)
        throw new Error(
          `PLAYER_SMOKE_EXTRA: ${extra.module} names scenarios the smoke has: ${taken.map(([name]) => name).join(", ")}`,
        );
      for (const [name, run] of extra?.scenarios ?? [])
        scenarios.push([
          name,
          async () => {
            const result = await run({
              cdp,
              origin,
              debugPort,
              profile,
              driver,
              clips: { recordClip, pairClips },
            });
            if (result !== undefined)
              console.log(`player-browser-smoke: ${name} returned ${JSON.stringify(result)}`);
          },
        ]);
      const named = (process.env.PLAYER_SMOKE_ONLY ?? "")
        .split(",")
        .map((name) => name.trim())
        .filter(Boolean);
      const unknown = named.filter((name) => !scenarios.some(([known]) => known === name));
      if (unknown.length > 0)
        throw new Error(
          `PLAYER_SMOKE_ONLY names no scenario: ${unknown.join(", ")}. Known: ${scenarios.map(([name]) => name).join(", ")}`,
        );
      const selected = new Set(
        named.flatMap((name) => (NEEDS.has(name) ? [NEEDS.get(name), name] : [name])),
      );
      all = scenarios
        .map(([name]) => name)
        .filter((name) => selected.size === 0 || selected.has(name));
      const chosen = new Set(part === null ? all : splitNames(all, part.parts)[part.part - 1]);
      await playScenarios(
        scenarios.filter(([name]) => chosen.has(name)),
        {
          stopAtFirst,
          ran,
          failed,
          play: async (name, run) => {
            await setViewport(cdp, ...WINDOW);
            for (const entry of await runListed(name, listed.get(name), run, scriptRefusal)) {
              leftOut.push(entry);
              console.log(
                `player-browser-smoke: left out ${name}, listed under #${entry.issue} (${entry.script}): ${entry.refused.split("\n")[0]}`,
              );
            }
          },
          // A play at another density records the page of its own browser.
          record: async (name) => {
            if (!AT_DENSITY.has(name)) await recordPage(cdp, name);
          },
          fresh: async () => {
            cdp = await freshPage(debugPort, cdp);
          },
          note: () => leftOutText(leftOut),
        },
      );
      const extraNames =
        extra === null
          ? ""
          : `, and the extra scenarios ${extra.scenarios.map(([name]) => name).join(", ")}`;
      const leftOutNames = new Set(leftOut.map(({ scenario }) => scenario));
      if (selected.size > 0 && leftOutNames.size === ran.length) {
        console.log(
          `player-browser-smoke: FAIL no selected scenario played${leftOutText(leftOut)}`,
        );
        process.exitCode = 1;
      } else if (notPlayed.length > 0) {
        console.log(
          `player-browser-smoke: NOT PLAYED in full on this locally changed build: ${notPlayed.join(", ")}; nothing failed in the ${ran.length - leftOutNames.size} scenarios that ran; exit ${NOT_PLAYED}, no pass: build a clean commit to play them${leftOutText(leftOut)}`,
        );
        process.exitCode = NOT_PLAYED;
      } else if (part !== null)
        console.log(
          `player-browser-smoke: PASS part ${part.part}/${part.parts}: ${ran.length - leftOutNames.size} of its ${ran.length} scenarios, of ${all.length} in all${leftOutText(leftOut)}`,
        );
      else
        console.log(
          (leftOutNames.size > 0
            ? `player-browser-smoke: PASS ${ran.length - leftOutNames.size} of ${ran.length} ${selected.size > 0 ? "selected scenarios" : `scenarios${extraNames}`}`
            : selected.size > 0
              ? `player-browser-smoke: PASS only ${[...selected].join(", ")}`
              : "player-browser-smoke: PASS technical playground, Playroom package addresses and the development preview played by generated code, the conversation package also over plain HTTP, `house` making no `getUserMedia` call from page initialization through the counter read after its Stage image and welcome appear, script storage, a session kept across a reload, saved data exported and imported, a session exported and continued in another profile, also one of generated code, generated code's saved values found by a second play and after their import, a session of generated code playing audio to its end, a permanent button pressed in a session of the generator's own output, a package played by the generator's own output, also in the development preview, a package address with the Debug menu off, where only that switch is new, and its Debug room: live values, storage edits, a duration's fraction read and saved whole, the end and Open in Debug, its Random draws: the picker at each kind of draw, Next time and the sites' list, what waits while it asks, Step into a draw, a timer's round in catch-up, a reload and a lost Worker while a draw waits, the debug form before the control, the shown session holding it from a Start's opening draw on, Debug and a Continue the host refused at a draw sent again after it, and the wait dialog over the picker, Debug's rewind from the page's own recording: Back to here and its point under the bar's status, the later messages named Later, input held, Back to live and Debug off, also in a framed Playroom, Debug's recording of every session with its retention, stop and clear, and what of it survives each way storage refuses it, readable text on photo colours and the vignette, destructive text on a dialog, a stop by a fault of ours with its report and Exit, the reading position while messages change and enter, smart follow on rows the smoke appends, the camera, the camera view's controls on a phone, photos taken on a package address, the lock dialogs, askPassword's field and the lock calls' password fields, also across blocks, a lock dialog kept across a reload, a file and a text locked and opened by generated code, a public key's unlock request, each question's prefill or typed text in the composer, and answers shown at once and handed over to the runtime's rows" +
                extraNames) + leftOutText(leftOut),
        );
    } finally {
      cdp.close();
    }
  } catch (error) {
    scenarioFailed = true;
    scenarioError = error;
    const folder = await writeStop(
      {
        scenario: error instanceof ScenariosFailed ? null : (ran.at(-1)?.name ?? null),
        ...(failed.length > 0 ? { failed } : {}),
        runSeconds: Math.round((performance.now() - started) / 1000),
        ran,
      },
      error,
    );
    if (folder !== undefined) settleArtifacts("player-browser-smoke", folder, false);
  } finally {
    try {
      await terminateBrowser(browser, browserClosed);
      await new Promise((resolve) => server.close(resolve));
      // Chromium helper processes can finish profile writes just after the
      // main browser process closes. Node's bounded recursive retry handles
      // that transient ENOTEMPTY window without hiding persistent cleanup failures.
      await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    } catch (error) {
      cleanupError = error;
    }
  }
  if (scenarioFailed && cleanupError !== undefined)
    console.error(
      `player-browser-smoke: the cleanup after the stop failed too: ${cleanupError.stack ?? cleanupError}`,
    );
  if (part !== null && process.env.SX_OUT)
    await writeFile(
      join(process.env.SX_OUT, PART_RECORD),
      JSON.stringify({
        tree,
        all,
        ran: ran.map(({ name }) => name),
        seconds: Object.fromEntries(ran.map(({ name, seconds }) => [name, seconds])),
        failed: failed.map(({ scenario }) => scenario),
        leftOut: [...new Set(leftOut.map(({ scenario }) => scenario))],
      }),
    );
  if (scenarioFailed) throw scenarioError;
  if (cleanupError !== undefined) throw cleanupError;
}

/** The commit this checkout stands at, or null where a file differs from it: what a part played, whatever the queue says. */
async function checkedOut() {
  const git = async (...args) => (await promisify(execFile)("git", args)).stdout.trim();
  return (await git("status", "--porcelain")) === "" ? git("rev-parse", "HEAD") : null;
}

/**
 * The page the scenario after a failed one starts in: a new tab of the browser on `about:blank`, every other tab closed
 * with `previous`'s connection, so that nothing the failed scenario left open or emulated reaches it.
 */
async function freshPage(debugPort, previous) {
  previous.close();
  const version = await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json();
  const browser = await connectCdp(version.webSocketDebuggerUrl);
  try {
    const { result: created } = await browser.call("Target.createTarget", { url: "about:blank" });
    const { result: open } = await browser.call("Target.getTargets");
    for (const { type, targetId } of open.targetInfos)
      if (type === "page" && targetId !== created.targetId)
        await browser.call("Target.closeTarget", { targetId });
    const cdp = await connectCdp(`ws://127.0.0.1:${debugPort}/devtools/page/${created.targetId}`);
    await cdp.call("Page.enable");
    await cdp.call("Runtime.enable");
    return cdp;
  } finally {
    browser.close();
  }
}

/**
 * Runs `run` with the origin of a second smoke server over the test packages, and its control of the answers for a
 * debug form (`debug-manifest.json`): `hold(ms)` holds them that long from its call, `refuse(on)` answers 503 while
 * `on`, `none(why)` says that the package has no debug form, and `answered()` counts the answers given.
 */
async function withHeldDebugBuild(run) {
  const { server, origin } = await startSmokeServer();
  let until = 0;
  let refused = false;
  let reason = null;
  let answered = 0;
  const [handle] = server.listeners("request");
  server.removeAllListeners("request");
  server.on("request", (request, response) => {
    if (!(request.url ?? "").includes("/debug-manifest.json")) return handle(request, response);
    const answer = () => {
      answered += 1;
      if (reason !== null) {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(
          JSON.stringify({ format: MANIFEST_FORMAT, version: MANIFEST_VERSION, reason }),
        );
        return;
      }
      if (!refused) return handle(request, response);
      response.writeHead(503, { "Content-Type": "text/plain" });
      response.end("refused by the smoke");
    };
    const wait = until - Date.now();
    if (wait > 0) setTimeout(answer, wait);
    else answer();
  });
  try {
    await run(origin, {
      hold: (milliseconds) => {
        until = Date.now() + milliseconds;
      },
      refuse: (on) => {
        refused = on;
      },
      none: (why) => {
        reason = why;
      },
      answered: () => answered,
    });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

/**
 * Runs `run` with the origin of a second smoke server over the test packages, and its control of the recovery Worker's
 * loads of a package's build (`manifest.json` asked by a script whose address names `recovery.worker`):
 * `hold(on)` holds them while `on`, answering the held ones once off, `held()` counts the loads held, and
 * `refuse(on)` answers them 404 while `on`.
 */
async function withHeldRecoveryBuild(run) {
  const { server, origin } = await startSmokeServer();
  let holding = false;
  let refusing = false;
  let held = 0;
  const waiting = [];
  const [handle] = server.listeners("request");
  server.removeAllListeners("request");
  server.on("request", (request, response) => {
    const recovery =
      (request.url ?? "").includes("/manifest.json") &&
      (request.headers.referer ?? "").includes("recovery.worker");
    if (recovery && refusing) return response.writeHead(404).end();
    if (!recovery || !holding) return handle(request, response);
    held += 1;
    waiting.push(() => handle(request, response));
  });
  try {
    await run(origin, {
      hold: (on) => {
        holding = on;
        if (!on) for (const answer of waiting.splice(0)) answer();
      },
      held: () => held,
      refuse: (on) => (refusing = on),
    });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

/**
 * Runs `run(origin, packages)` with a smoke server of its own over a temporary packages folder, which `prepare(packages)`
 * fills with the package `name` and `files` (path to bytes) are written over; the folder goes afterwards.
 */
async function withPackages(prefix, prepare, name, run, files) {
  const packages = await mkdtemp(join(tmpdir(), prefix));
  try {
    await prepare(packages);
    for (const [path, bytes] of Object.entries(files))
      await writeFile(join(packages, name, path), bytes);
    const { server, origin } = await startSmokeServer(packages);
    try {
      await run(origin, packages);
    } finally {
      // The browser outlives this server: its kept-alive connections would hold the close.
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    await rm(packages, { recursive: true, force: true });
  }
}

/**
 * A copy of the fixture package `name`, `files` written over it, on a server of its own, for a scenario that changes the
 * package's files.
 */
function withPackageCopy(name, run, files = {}) {
  const fixture = fileURLToPath(new URL(`../../tests/fixtures/packages/${name}`, import.meta.url));
  const copy = (packages) => cp(fixture, join(packages, name), { recursive: true });
  return withPackages("teasescript-package-copy-", copy, name, run, files);
}

/**
 * Runs `run` with the origin of a second smoke server whose only package is the waiting fixture `name` as its
 * `main.tease`, and `files` (path to bytes).
 */
function withGeneratedPackage(name, run, files = {}) {
  const fixture = new URL(
    `../../tests/helpers/generated-waiting/modules/${name}.tease`,
    import.meta.url,
  );
  const prepare = async (packages) => {
    await mkdir(join(packages, name));
    await copyFile(fixture, join(packages, name, "main.tease"));
  };
  return withPackages(
    "teasescript-generated-packages-",
    prepare,
    name,
    (origin) => run(origin),
    files,
  );
}
