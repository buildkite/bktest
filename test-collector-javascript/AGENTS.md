# test-collector-javascript

One npm package with reporters for Jest, Jasmine, Mocha, Cypress, Playwright and Vitest. `util/` holds the shared upload and CI-detection code, `util/otel/` the shared OpenTelemetry code, and each framework has its own directory. `examples/<framework>` are npm workspaces that the `e2e/` tests run as real projects.

## Setup and test

Run from this directory with Node 22.15.0, the version in `.node-version` that CI uses. `.agents/setup` does the first three steps in an orb.

- `npm ci`, then `npx playwright install chromium`, then `npm exec --workspace examples/cypress -- cypress install`.
- `node .buildkite/install-jest-otel-tools.js` installs the Jest OTel test tools (about 10 s). Orb setup skips it. Without it, the jsdom, happy-dom and `tsc` cases in `e2e/jest-otel.test.js` skip with a warning; set `EXPECTED_JEST_VERSION=29.7.0`, as CI does, to make them fail instead.
- Run a file or test while iterating: `npx jest util/uploadTestResults.test.js` or `npx jest e2e/vitest.test.js -t "<name>"`.
- The full suite is `npm test -- --runInBand` and takes about 10 minutes; Jest prints each file's results only when that file finishes, so long silences are normal. Run it after the setup steps above, not alongside them.
- There is no lint step in CI.

## Changes

- Put bug fixes in `CHANGELOG.md`. Change the user guide only when users must do something differently.
- State supported behavior in user docs; don't describe it as "tested", "verified" or "checked".
- Keep implementation internals out of the user guide.
