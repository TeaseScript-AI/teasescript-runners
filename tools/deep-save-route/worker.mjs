// The module Worker `run.mjs` bundles and starts in each browser: it runs the built cases with the page's depth and
// probe limit and posts their report.
import { runDeepRoute } from "../../dist/tests/runtime/save/deep-route-cases.js";

const search = new URL(globalThis.location.href).searchParams;
globalThis.postMessage(runDeepRoute(Number(search.get("depth")), Number(search.get("probeLimit"))));
