# test-collector-javascript

One npm package with reporters for Jest, Jasmine, Mocha, Cypress, Playwright, and Vitest. `util/` holds the shared upload and CI detection code, `util/otel/` holds the shared OpenTelemetry code, and each framework has its own directory. Vitest 1 and 2 load `vitest/legacy-reporter.js`, which CI still tests. The `e2e/` tests run the `examples/<framework>` npm workspaces as real projects.

## Build and test

Run these from this directory. CI uses the Node version in `.node-version`.

- Orbs preinstall dependencies and browsers. After dependency changes, run `../.agents/setup-collector javascript` here. Outside orbs, run `npm ci && npx playwright install chromium && npm exec --workspace examples/cypress -- cypress install`.
- Install the Jest OpenTelemetry test tools with `node .buildkite/install-jest-otel-tools.js` (about 10 seconds); orb setup skips this. Without them, the jsdom, happy-dom, and `tsc` cases in `e2e/jest-otel.test.js` skip with a warning. Set `EXPECTED_JEST_VERSION=29.7.0`, as CI does, to make them fail instead.
- Iterate on one file or test, such as `npx jest util/uploadTestResults.test.js` or `npx jest e2e/vitest.test.js -t "<test name>"`.
- To test another framework version, run that version's compatibility step from `.buildkite/pipeline.yml`, then restore the `package.json` and `package-lock.json` files it changed.
- Set `BUILDKITE_ANALYTICS_DEBUG_ENABLED=true` to print each upload's payload.
- Run the full suite with `npm test -- --runInBand` once setup has finished (about 10 minutes). Jest prints a file's results only when the file finishes, so long silences are normal.
- CI doesn't lint.

## Rules

- Change the user guide only when users must do something differently, and keep implementation internals out of it.
- In user docs, state what's supported; don't describe it as "tested", "verified", or "checked".
