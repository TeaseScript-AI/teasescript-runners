import { assertEqual, evaluate, openTab, physicalClick, touchTap, value } from "../driver.mjs";

// A press in a tab behind another goes through, by the mouse and by touch (#6244). In a tab of its own: focus
// emulation, which `hostedPlayroomScenario` leaves on in the smoke's tab, keeps that tab visible behind another.
export async function pressBehindScenario(origin, debugPort) {
  const behind = await openTab(debugPort, `${origin}/smoke/`);
  try {
    await evaluate(
      behind.cdp,
      `document.body.innerHTML = '<button id="pressed">Press</button>';
      window.__presses = [];
      document.querySelector('#pressed').addEventListener('click', (event) => window.__presses.push(event.pointerType));`,
    );
    for (const press of [physicalClick, touchTap]) {
      const front = await openTab(debugPort, `${origin}/smoke/`);
      try {
        assertEqual(
          await value(behind.cdp, "document.visibilityState"),
          "hidden",
          "The tab behind the new one",
        );
        await press(behind.cdp, "#pressed");
      } finally {
        await front.close();
      }
    }
    assertEqual(
      await value(behind.cdp, "window.__presses.join()"),
      "mouse,touch",
      "The presses behind a tab",
    );
  } finally {
    await behind.close();
  }
}
