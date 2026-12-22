// The Playroom browser smoke's technical playground scenarios (the page at `/`), each taking the driver's `cdp`.
import {
  addInitScript,
  assertEqual,
  click,
  delay,
  evaluate,
  navigate,
  removeInitScript,
  value,
  waitFor,
} from "../driver.mjs";
import { heldRoutes } from "../held-routes.mjs";
import { ANSWER_WAITS } from "../page-clock.mjs";
import { startSmokeServer } from "../server.mjs";

/**
 * Holds the answer to the page's first `fetch` call whose URL ends in `held` until `window.__release()`, which gives the
 * `fetch` calls since: a timer's task after the reactions to the answer and, if the page calls `text()`, to that read.
 * That covers the fixture's two answers, the catalog's unread 404 and an example's text. `window.__requests` lists the
 * page's `fetch` calls from page load.
 */
const holding = (held) => `(() => {
  const fetch0 = window.fetch;
  let release;
  const released = new Promise((resolve) => (release = resolve));
  let answer;
  let read;
  const task = () => new Promise((resolve) => setTimeout(resolve, 0));
  window.__requests = [];
  window.__release = async () => {
    const before = window.__requests.length;
    release();
    await answer?.catch(() => {});
    await task();
    if (read) await read.catch(() => {});
    await task();
    return window.__requests.slice(before);
  };
  window.fetch = function (input, ...rest) {
    const url = String(input?.url ?? input);
    window.__requests.push(url);
    const reply = fetch0.call(this, input, ...rest);
    if (answer !== undefined || !url.endsWith(${JSON.stringify(held)})) return reply;
    answer = reply.then((response) => {
      const text = response.text.bind(response);
      response.text = () => (read = text());
      return response;
    });
    return released.then(() => answer);
  };
})();`;

/** What a late load must leave as it was: the chosen source, its revision and its plan. */
const workspaceView = `({
  name: document.querySelector('#loaded-example-name').textContent,
  revision: document.querySelector('#source-revision').textContent,
  plan: document.querySelector('#instruction-plan').textContent,
})`;

/**
 * A load of the page's own that answers after the author chose an example replaces nothing: the chosen example and its
 * plan stay. `held` is the answer held, its request sent before the choice: the package folder's catalog, which the
 * initial load waits on before it begins, or the initial load's own example.
 */
async function lateLoad(cdp, origin, held) {
  const identifier = await addInitScript(cdp, holding(held));
  await navigate(cdp, `${origin}/`);
  await waitFor(cdp, `window.__requests.some((url) => url.endsWith(${JSON.stringify(held)}))`);
  await selectExample(cdp);
  const chosen = await value(cdp, workspaceView);
  const after = await evaluate(
    cdp,
    `return window.__release().then((requests) => ({ requests, view: ${workspaceView} }));`,
  );
  assertEqual(
    JSON.stringify(after),
    JSON.stringify({ requests: [], view: chosen }),
    `Releasing ${held} triggered a fetch or replaced the chosen example`,
  );
  await removeInitScript(cdp, identifier);
}

export async function lateInitialLoadScenario(cdp, origin) {
  await lateLoad(cdp, origin, "/dev-package/catalog.json");
  await lateLoad(cdp, origin, "/examples/playground/main.tease");
}

/**
 * A package's catalog and the package folder's, which the host accepts and does not answer: once the limit on the wait
 * ends each (#6547), the package's status says why, and the folder's example loads while its images' status says why.
 */
export async function unansweredCatalogScenario(cdp) {
  const { server, origin } = await startSmokeServer();
  const [playground] = server.listeners("request");
  const holds = heldRoutes(playground, (path, end) => path === end);
  server.removeAllListeners("request");
  server.on("request", (request, response) => {
    if (!holds.takes(request, response)) playground(request, response);
  });
  const why = (selector) =>
    `document.querySelector('${selector}')?.textContent.includes('no answer within 10 seconds') === true`;
  const clock = await addInitScript(cdp, ANSWER_WAITS);
  try {
    for (const [address, end, shown] of [
      ["/?package=kept-session", "/dev-package/kept-session/catalog.json", why("#action-status")],
      [
        "/",
        "/dev-package/catalog.json",
        `${why("#image-catalog-status")} && document.querySelector('#source-revision')?.textContent.endsWith('is current.') === true`,
      ],
    ]) {
      holds.hold(end);
      await navigate(cdp, `${origin}${address}`);
      for (let tries = 0; !holds.requested(end); tries++) {
        if (tries === 100) throw new Error(`${end} was not requested`);
        await delay(100);
      }
      assertEqual(await value(cdp, "window.__answerWaitsEnd()"), 1, `Limits on ${end}`);
      await waitFor(cdp, shown, 8_000, `The page did not go on after the limit on ${end}`);
      holds.clear();
    }
  } finally {
    await removeInitScript(cdp, clock);
    holds.clear();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

/** An edit makes the plan stale until Compile, which lists an error's diagnostic and gives no plan. */
export async function editCompileScenario(cdp) {
  await evaluate(
    cdp,
    `const input=document.querySelector('#source-code'); input.value='say missing'; input.dispatchEvent(new Event('input', {bubbles:true}))`,
  );
  assertEqual(
    await value(
      cdp,
      `document.querySelector('#source-revision').textContent.endsWith('plan is stale or uncompiled.') && document.querySelector('#instruction-plan').textContent === 'null'`,
    ),
    true,
    "An edit left the earlier plan current",
  );
  await click(cdp, "#compile");
  await waitFor(
    cdp,
    `document.querySelector('#diagnostics .diagnostic-button')?.textContent.startsWith('TSV002 main.tease (1:5)') === true`,
    8_000,
    "Compile did not list the edited source's diagnostic",
  );
  assertEqual(
    await value(cdp, `document.querySelector('#instruction-plan').textContent`),
    "null",
    "A source with an error gave a plan",
  );
}

/** Chooses an example other than the initial one and waits until its plan is current. */
async function selectExample(cdp) {
  await waitFor(
    cdp,
    `document.querySelector('#example-select option[value="functions"]') !== null`,
  );
  const previousRevision = await value(
    cdp,
    `document.querySelector('#source-revision')?.textContent`,
  );
  await evaluate(
    cdp,
    `const select=document.querySelector('#example-select'); select.value='functions'; select.dispatchEvent(new Event('change', {bubbles:true}))`,
  );
  await waitFor(
    cdp,
    `document.querySelector('#loaded-example-name')?.textContent === 'Functions and serializable call frames' && document.querySelector('#source-revision')?.textContent !== ${JSON.stringify(previousRevision)} && document.querySelector('#source-revision').textContent.endsWith('is current.')`,
  );
}
