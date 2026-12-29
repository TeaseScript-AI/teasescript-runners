// The browser smoke's composer edge clearance across a display change (LAYOUT-INPUT-AND-THEMES.md, "Composer edge
// clearance"), on `tap-restyle`: the viewport stays the same while the screen under it widens and narrows again.
import { navigate, value, waitFor } from "../driver.mjs";

const EDGE = "document.querySelector('[data-player-edge]').dataset.playerEdge";

/**
 * A touch-first window of 392 × 745 on a screen 392 wide is protected at the edge; on a screen 784 wide it no longer
 * reaches the edge and is normal; back on 392 it is protected again. The window's own size never changes, so only a
 * focus change tells the Playroom to look again, as the one at each step does.
 */
export async function screenEdgeScenario(cdp, origin) {
  const screen = (screenWidth) =>
    cdp.call("Emulation.setDeviceMetricsOverride", {
      width: 392,
      height: 745,
      screenWidth,
      screenHeight: 800,
      deviceScaleFactor: 1,
      mobile: true,
    });
  await screen(392);
  await cdp.call("Emulation.setFocusEmulationEnabled", { enabled: true });
  await cdp.call("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  try {
    await navigate(cdp, `${origin}/player/?package=tap-restyle`);
    await waitFor(cdp, "!!document.querySelector('[data-session-start]')", 15_000, "No Start");
    await value(cdp, "(document.querySelector('[data-session-start]').click(), 0)");
    await waitFor(
      cdp,
      "!!document.querySelector('[data-foreground-controls] button')",
      15_000,
      "No choice",
    );
    await waitFor(cdp, `${EDGE} === "protected"`, 5_000, "Not protected on a screen 392 wide");
    for (const [width, edge] of [
      [784, "normal"],
      [392, "protected"],
    ]) {
      await screen(width);
      await value(
        cdp,
        "(document.activeElement?.blur(), document.querySelector('[data-foreground-controls] button').focus(), 0)",
      );
      await waitFor(cdp, `${EDGE} === "${edge}"`, 2_000, `Not ${edge} on a screen ${width} wide`);
    }
    return null;
  } finally {
    await cdp.call("Emulation.setTouchEmulationEnabled", { enabled: false });
    await cdp.call("Emulation.setFocusEmulationEnabled", { enabled: false });
    await cdp.call("Emulation.clearDeviceMetricsOverride");
  }
}
