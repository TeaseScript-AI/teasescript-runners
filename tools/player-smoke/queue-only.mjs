// The browser smoke does not run on the LXC, where no queue job runs. Imported first by `tools/player-browser-smoke.mjs`, and run
// before `pnpm run test:player:browser` builds, this ends any other run there with exit 2, naming the queue command.
import { smokeRefusal } from "../test-runner/focused-run-route.mjs";

const refusal = smokeRefusal();
if (refusal !== undefined) {
  process.stderr.write(`${refusal}\n`);
  process.exit(2);
}
