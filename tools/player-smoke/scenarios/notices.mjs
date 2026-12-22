// The browser smoke's notices on a phone's screen, over a copy of a package that `NOTICE_FILES` is written into.
import { hitAtCentre } from "../hit-at-centre.mjs";
import { navigate, physicalClick, setViewport, value, waitFor } from "../driver.mjs";

/** A permanent button at the top of the rail, then an image the package does not hold, which the Playroom reports. */
export const NOTICE_FILES = {
  "main.tease": `let edge = showPermanentButton "I am close" { say "Pressed.", instant }
showButton "Ready"
showImage "images/missing.jpg"
wait 60 s
edge.remove()
exit
`,
};

/** A notice shows beside the rail's button, which a press in its middle still reaches (#8029). */
export async function noticeBesideButtonScenario(cdp, origin) {
  await setViewport(cdp, 412, 780);
  await navigate(cdp, `${origin}/player/?package=tap-restyle`);
  await waitFor(cdp, "!!document.querySelector('[data-session-start]')", 15_000, "No Start");
  await physicalClick(cdp, "[data-session-start]");
  await waitFor(cdp, "!!document.querySelector('[data-foreground-controls] button')");
  await physicalClick(cdp, "[data-foreground-controls] button");
  // Where it rests: it slides in from above the button.
  await waitFor(
    cdp,
    "document.querySelector('[data-sonner-toast][data-mounted=true]')?.getAnimations().length === 0",
  );
  if (
    !(await value(
      cdp,
      `(${String(hitAtCentre)})(document.querySelector('[data-permanent-button]'))`,
    ))
  )
    throw new Error("A notice lies over the middle of the rail's button");
}
