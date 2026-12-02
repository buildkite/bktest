# test-collector-javascript

One npm package with reporters for Jest, Jasmine, Mocha, Cypress, Playwright, and Vitest. `util/` holds the shared upload and CI detection code, `util/otel/` holds the shared OpenTelemetry code, and each framework has its own directory. The `e2e/` tests run the `examples/<framework>` npm workspaces as real projects.

## Build and test

Run these from this directory. CI uses the Node version in `.node-version`. In an orb, `.agents/setup` has already done the first step.

- Install dependencies and browsers with `npm ci && npx playwright install chromium && npm exec --workspace examples/cypress -- cypress install`.
- Install the Jest OpenTelemetry test tools with `node .buildkite/install-jest-otel-tools.js` (about 10 seconds); orb setup skips this. Without them, the jsdom, happy-dom, and `tsc` cases in `e2e/jest-otel.test.js` skip with a warning. Set `EXPECTED_JEST_VERSION=29.7.0`, as CI does, to make them fail instead.
- Iterate on one file or test, such as `npx jest util/uploadTestResults.test.js` or `npx jest e2e/vitest.test.js -t "<test name>"`.
- Run the full suite with `npm test -- --runInBand` once setup has finished (about 10 minutes). Jest prints a file's results only when the file finishes, so long silences are normal.
- CI doesn't lint.

## Rules

- Record bug fixes in `CHANGELOG.md`. Change the user guide only when users must do something differently, and keep implementation internals out of it.
- In user docs, state what's supported; don't describe it as "tested", "verified", or "checked".
