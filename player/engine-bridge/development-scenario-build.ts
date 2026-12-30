import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { compilePlayerProject } from "../runtime/compile-project.js";
import type { HeldBuild } from "../runtime/generated-runner.js";
import type { InstructionPlan } from "../../src/playback.js";
import type { PlayerScriptDiagnostic } from "../runtime/runtime-adapter.js";
import type { ScriptIdentity } from "../runtime/script-identity.js";
import { loadBuildSource } from "./build-source.js";
import { ArtifactReference } from "./artifact-reference.js";
import type { DevelopmentScenario } from "./player-ops.js";

/*
 * The development preview's scenario scripts, and their generated builds (`prepare {kind:"scenario"}`). The engine's
 * host loads this module only for such a prepare, so that no other play loads the scenarios or the generator. The page
 * names a scenario and never sends its source; the host compiles its own copy here, generates its
 * module and loads it through the build load, as a package's build is loaded.
 */

// Development opening content.
const openingScenario = `
speaker guide { title: "Coastal Guide" }
showImage "images/coast.svg"
playAudio async "sounds/chime.wav"
say as guide "Where would you like to go?", instant
let answer = askChoice as guide coast: { text: "Stay by the water", background: "seagreen" }, lights: { text: "Follow the lights", background: "gold" }, harbour: { text: "Explore the old harbour", background: "hsl(265 45% 50%)" }, sunset: "Wait for sunset", long: "Take the longer path along the water so we can finish our conversation before reaching the lighthouse."
showButton as guide "Continue", background: "seagreen"
showImage "images/dusk.svg"
let next = askChoice as guide stay: "Stay a little longer", walk: "Walk together"
showButton as guide "Finish"
exit
`;

// Development camera content in Mistress Vera's voice: the session camera is requested at Start, `takePhoto()`
// captures silently from it once open and she has said so, and the saved photo is shown again in a later run.
const cameraScenarioSource = `
speaker mistressVera {
    title: "Mistress"
    firstName: "Vera"
    color: "#c2185b"
    avatar: "avatars/mistress-vera.svg"
}
speaker mistressVera
showImage "images/playroom.svg"
playAudio async "sounds/command-chime.wav"
let previous: string? = load "camera.photo", default: null
if previous != null {
    showImage previous
    say "Look what I kept from last time.", instant
    showButton "Take another, Mistress"
}
say "Face the camera and hold still. I'm taking your picture.", instant
let photo: string? = takePhoto()
if photo != null {
    showImage photo
    save photo as "camera.photo"
    say "Got you. That one is mine now.", instant
} else {
    say "No camera? Then you stay unseen, for now. We go on without a photo.", instant
}
showButton "Yes, Mistress"
exit
`;

// Development camera view content: the script shows the camera in the floating window while the player gets into frame,
// takes the photo, moves the camera view over the Stage image, and hides it. The script alone takes the photo.
const viewfinderScenarioSource = `
speaker mistressVera {
    title: "Mistress"
    firstName: "Vera"
    color: "#c2185b"
    avatar: "avatars/mistress-vera.svg"
}
speaker mistressVera
showImage "images/playroom.svg"
say "Time for your picture. Get into the frame and look at me.", instant
let view = showCamera
showButton "I'm ready, Mistress"
let photo: string? = takePhoto()
if photo != null {
    showImage photo
    say "There you are. I'll keep that one.", instant
} else {
    say "No camera? Then you stay unseen, for now. We go on without a photo.", instant
}
showButton "Put me on your Stage"
view.placement = "stage"
say "Now you are on my Stage, over your picture.", instant
showButton "Back to the window"
view.placement = "window"
say "Back in your little window.", instant
showButton "Yes, Mistress"
hideCamera
say "Good. That's enough looking for now.", instant
showButton "Thank you, Mistress"
exit
`;

// Development permanent buttons content: the script shows buttons beside the Stage and continues. A click runs the
// button's block, while the button stays in place, inactive; a block may remove a button, and Pause interrupts the
// waiting story and returns to it. Stop removes the other buttons and ends the story from its block, so Pause, pressed
// after it, waits for that block and never runs.
const permanentButtonsScenarioSource = `
speaker mistressVera {
    title: "Mistress"
    firstName: "Vera"
    color: "#c2185b"
    avatar: "avatars/mistress-vera.svg"
}
speaker mistressVera
showImage "images/playroom.svg"
let count = 0
let counting = showPermanentButton "Count one" {
    count += 1
    say "That makes \${count}.", instant
    wait 2 s
}
let hint = showPermanentButton "Give me a hint" {
    hint.remove()
    say "Count out loud. That was your only hint.", instant
}
showPermanentButton "Pause", persist: true {
    say "Catch your breath. Tell me when you are ready.", instant
    showButton "Ready, Mistress"
}
let stop = showPermanentButton "Stop" {
    counting.remove()
    hint.remove()
    stop.remove()
    say "Stopped at \${count}. Only Pause stays now.", instant
    showButton "Yes, Mistress"
    exit
}
say "Count for me with the buttons beside the Stage. Press Stop when you want to stop.", instant
showButton "Done counting"
say "\${count}, then. Good.", instant
showButton "Thank you, Mistress"
exit
`;

const SOURCES: Readonly<Record<DevelopmentScenario, string>> = {
  opening: openingScenario,
  camera: cameraScenarioSource,
  viewfinder: viewfinderScenarioSource,
  buttons: permanentButtonsScenarioSource,
};

/**
 * Scenario `name` compiled, its module generated and loaded through the build load (`loadBuildSource`); or the
 * diagnostics of a source that does not compile. A form the generator does not admit
 * rejects (`GenerationRefused`).
 */
export async function developmentScenarioBuild(
  name: DevelopmentScenario,
): Promise<
  | {
      readonly kind: "built";
      readonly plan: InstructionPlan;
      readonly build: HeldBuild;
      readonly artifact: ArtifactReference;
    }
  | {
      readonly kind: "notCompiled";
      readonly diagnostics: readonly PlayerScriptDiagnostic[];
      readonly identity: ScriptIdentity;
    }
> {
  const source = SOURCES[name];
  const compilation = compilePlayerProject(source);
  if (compilation.plan === null)
    return {
      kind: "notCompiled",
      diagnostics: compilation.diagnostics,
      identity: { title: null, author: null },
    };
  const program = generateJavaScript(compilation.plan);
  const table = JSON.stringify(program.table);
  const build = await loadBuildSource(compilation.plan, table, program.module);
  const artifact = new ArtifactReference(
    { kind: "scenario", name },
    "release",
    JSON.stringify(compilation.plan),
    table,
    program.module,
    null,
  );
  return { kind: "built", plan: compilation.plan, build, artifact };
}
