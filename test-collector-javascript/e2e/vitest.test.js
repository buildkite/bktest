// Does an end-to-end test of the vitest example, using the debug output from the
// reporter, and verifying the JSON
require('dotenv').config();
const { exec } = require('child_process');
const path = require('path');
const http = require('http');
const { existsSync } = require('fs');
const { promisify } = require('util');
const vitestMajor = Number(require('vitest/package.json').version.split('.')[0]);
const supportsTaskLocation = vitestMajor >= 2;

describe('examples/vitest', () => {
	const cwd = path.join(__dirname, "../examples/vitest")
	const env = {
		...process.env,
		BUILDKITE_ANALYTICS_TOKEN: "xyz",
		BUILDKITE_ANALYTICS_VITEST_TOKEN: "abc",
		BUILDKITE_ANALYTICS_DEBUG_ENABLED: "true"
	}
	let server;
	let uploads;

	beforeAll((done) => {
		server = http.createServer((request, response) => {
			let body = '';
			request.on('data', (chunk) => { body += chunk; });
			request.on('end', () => {
				// Delay acknowledgement to check that Vitest waits for the upload.
				setTimeout(() => {
					uploads.push({ headers: request.headers, body: JSON.parse(body) });
					response.writeHead(200, { 'Content-Type': 'application/json' });
					response.end(JSON.stringify({ authorization: request.headers.authorization }));
				}, 50);
			});
		});
		server.listen(0, '127.0.0.1', () => {
			env.BUILDKITE_ANALYTICS_BASE_URL = `http://127.0.0.1:${server.address().port}`;
			done();
		});
	});

	beforeEach(() => { uploads = []; });
	afterAll((done) => { server.close(done); });

	test('omits the suite token from upload debug output', async () => {
		const token = 'dummy-suite-token-for-debug-test';
		const { stdout } = await promisify(exec)('npm test -- passed.test.js', {
			cwd, env: { ...env, BUILDKITE_ANALYTICS_TOKEN: token },
		});

		expect(stdout).toContain('Test Engine Sending:');
		expect(stdout).not.toContain(token);
		expect(uploads).toHaveLength(1);
		expect(uploads[0].headers.authorization).toBe(`Token token="${token}"`);
	}, 10000);

	test('it uploads once before exiting, without writing a JSON report', async () => {
		const { stdout } = await promisify(exec)('npm test -- passed.test.js', { cwd, env });

		expect(stdout).toContain('Test Engine success response');
		expect(uploads).toHaveLength(1);
		expect(uploads[0].headers.authorization).toBe('Token token="xyz"');
		expect(uploads[0].body.data).toEqual([
			expect.objectContaining({ name: 'is true', scope: 'passed', result: 'passed' }),
			expect.objectContaining({ name: 'is skipped', scope: 'passed nested', result: 'skipped' }),
			expect.objectContaining({ name: 'is pending', scope: 'passed nested', result: 'pending' }),
			expect.objectContaining({ name: 'is skipped at runtime', scope: 'passed nested', result: 'skipped' }),
		]);
		expect(uploads[0].body.data[1].history.duration).toBeNull();
		expect(uploads[0].body.data[2].history.duration).toBeNull();
		// Modern public diagnostics and Vitest 1–2 JSON results omit runtime-skip timing.
		expect(uploads[0].body.data[3].history.duration).toBeNull();
		expect(existsSync(path.join(cwd, '.vitest/json/output.json'))).toBe(false);
	}, 10000);

	test('it reports todo tests beneath a failed suite hook', async () => {
		const result = await promisify(exec)("npm test -- example.test.js -t 'hook fails'", { cwd, env })
			.catch(error => error);

		expect(result.code).toBe(1);
		expect(result.stderr).toContain('intentional hook failure');
		expect(result.stdout).toContain('Test Engine success response');
		expect(uploads).toHaveLength(1);
		const tests = uploads[0].body.data.filter(test => test.scope === 'hook fails');
		expect(tests).toEqual([
			// Vitest 1 leaves unexecuted tasks pending; later versions mark them skipped.
			expect.objectContaining({ name: 'never runs', result: vitestMajor === 1 ? 'pending' : 'skipped' }),
			// Public options preserve todo; the Vitest 2 legacy task is rewritten to skip.
			expect.objectContaining({ name: 'todo under failed hook', result: vitestMajor === 2 ? 'skipped' : 'pending' }),
		]);
	}, 10000);

	test('it preserves missing timings when no tests in a module execute', async () => {
		await promisify(exec)("npm test -- passed.test.js -t 'is skipped$|is pending$'", { cwd, env });

		expect(uploads).toHaveLength(1);
		// Vitest 3+ omits the tests the name pattern filtered out.
		expect(uploads[0].body.data).toHaveLength(vitestMajor >= 3 ? 2 : 4);
		for (const test of uploads[0].body.data) {
			expect(test.history).toEqual({ section: 'top', start_at: 0, end_at: 0, duration: null });
		}
	}, 10000);

	const runRetriesExample = async () => {
		const result = await promisify(exec)('npm test -- --config retries.config.js', { cwd, env })
			.catch(error => error);

		expect(result.code).toBe(1);
		expect(uploads).toHaveLength(1);
		return (name) => uploads[0].body.data.filter(test => test.name === name);
	};

	(vitestMajor >= 3 ? test : test.skip)('it uploads every attempt of a retried test', async () => {
		const executions = await runRetriesExample();

		expect(executions('passes on retry').map(test => test.result)).toEqual(['failed', 'passed']);
		expect(executions('fails every attempt').map(test => test.result)).toEqual(['failed', 'failed']);
		const [failedAttempt, finalAttempt] = executions('passes on retry');
		expect(failedAttempt.failure_reason).toContain('expected 1 to be 2');
		expect(failedAttempt.history.duration).toBeNull();
		expect(finalAttempt.history.duration).toBeGreaterThan(0);
		expect(new Set(uploads[0].body.data.map(test => test.id)).size).toBe(4);
	}, 10000);

	(vitestMajor < 3 ? test : test.skip)('it uploads only the final result of a retried test on Vitest 1–2', async () => {
		const executions = await runRetriesExample();

		expect(executions('passes on retry').map(test => test.result)).toEqual(['passed']);
		expect(executions('fails every attempt').map(test => test.result)).toEqual(['failed']);
	}, 10000);

	test('it omits the tests --testNamePattern filtered out', async () => {
		// Anchor the nested name with the version's suite separator, so a reporter
		// joining names differently from Vitest drops the test that ran.
		const separator = vitestMajor >= 5 ? ' > ' : ' ';
		await promisify(exec)(`npm test -- example.test.js -t '^sum${separator}40 \\+ 1 equal 42$'`, { cwd, env }).catch(error => error);

		expect(uploads).toHaveLength(1);
		const tests = uploads[0].body.data.map(test => [test.scope, test.name, test.result]);
		// The Vitest 1–2 reporter still reports them as skipped.
		if (vitestMajor >= 3) expect(tests).toEqual([['sum', '40 + 1 equal 42', 'failed']]);
		else expect(tests).toContainEqual(['', '1 + 2 to equal 3', 'skipped']);
	}, 10000);

	test('it keeps every test a global --testNamePattern matched', async () => {
		await promisify(exec)('vitest run --config global-pattern.config.js example.test.js', { cwd, env }).catch(error => error);

		expect(uploads).toHaveLength(1);
		const names = uploads[0].body.data.map(test => test.name);
		expect(names).toEqual(expect.arrayContaining(['1 + 2 to equal 3', '40 + 1 equal 42']));
		if (vitestMajor >= 3) expect(names).toHaveLength(2);
	}, 10000);

	describe('when token is defined through reporter options', () => {
		test('it uses the correct token', (done) => {
			exec('vitest run --config token.config.js', { cwd, env: { ...env, BUILDKITE_ANALYTICS_TOKEN: undefined } }, () => {
				expect(uploads[0]?.headers.authorization).toBe('Token token="abc"');
				done()
			})
		}, 10000) // 10s timeout
	})

	describe('when token is defined through BUILDKITE_ANALYTICS_TOKEN', () => {
		test('it uses the correct token', (done) => {
			exec('npm test', { cwd, env }, () => {
				expect(uploads[0]?.headers.authorization).toBe('Token token="xyz"');
				done()
			})
		}, 10000) // 10s timeout
	})

	test('it posts the correct JSON', async () => {
		const { stdout, stderr } = await promisify(exec)('npm test', {
			cwd, env: { ...env, BUILDKITE_PROGRAM_STATUS: 'true' },
		}).catch(error => error)
		expect(stderr.match(/\x1b\]7501;/g)).toHaveLength(1)
		expect(stderr).toMatch(/sum (?:> )?40 \+ 1 equal 42 \(example\.test\.js\)\x1b\]7501;/)
		expect(stdout).toMatch(/.*Test Engine Sending: ({.*})/m);

		const jsonMatch = stdout.match(/.*Test Engine Sending: ({.*})/m)
		const json = JSON.parse(jsonMatch[1])["data"]

		// Uncomment to view the JSON
		// console.log(json)

		expect(json).toHaveProperty("format", "json")

		expect(json).toHaveProperty("run_env.ci")
		expect(json).toHaveProperty("run_env.debug", 'true')
		expect(json).toHaveProperty("run_env.key")
		expect(json).toHaveProperty("run_env.version")
		expect(json).toHaveProperty("run_env.collector", "js-buildkite-test-collector")
		expect(json).toHaveProperty("run_env.test_runner", "vitest")

		expect(json).toHaveProperty("tags", { "hello": "vitest" }) // examples/vitest/vitest.config.js

		expect(json).toHaveProperty("data[0].scope", '')
		expect(json).toHaveProperty("data[0].name", '1 + 2 to equal 3')
		expect(json).toHaveProperty("data[0].location", supportsTaskLocation ? "example.test.js:4" : null)
		expect(json).toHaveProperty("data[0].file_name", "example.test.js")
		expect(json).toHaveProperty("data[0].result", 'passed')

		expect(json).toHaveProperty("data[1].scope", "sum")
		expect(json).toHaveProperty("data[1].name", "40 + 1 equal 42")
		// Vitest 1 reports the failing assertion's location, not the test declaration.
		expect(json).toHaveProperty("data[1].location", supportsTaskLocation ? "example.test.js:10" : "example.test.js:11")
		expect(json).toHaveProperty("data[1].file_name", "example.test.js")
		expect(json).toHaveProperty("data[1].result", "failed")
		expect(json).toHaveProperty("data[1].failure_reason")
		if (supportsTaskLocation) {
			expect(json.data[1].failure_reason).toEqual('AssertionError: expected 41 to be 42 // Object.is equality')
			expect(json.data[1].failure_expanded).toEqual(expect.arrayContaining([
				expect.objectContaining({
					expanded: expect.arrayContaining([expect.stringContaining("vitest/example.test.js\:11\:20")])
				})
			]))
		} else {
			// Vitest 1's JSON reporter supplies only the error message, not its stack.
			expect(json.data[1].failure_reason).toEqual('expected 41 to be 42 // Object.is equality')
			expect(json.data[1].failure_expanded).toEqual([{ expanded: [] }])
		}

		expect(json).toHaveProperty("data[0].history")

		const firstHistory = json.data[0].history
		expect(firstHistory).toHaveProperty("section", "top")
		expect(firstHistory).toHaveProperty("start_at", expect.any(Number))
		expect(firstHistory.start_at).toBeGreaterThanOrEqual(0)
		expect(firstHistory).toHaveProperty("end_at", expect.any(Number))
		expect(firstHistory.end_at).toBeGreaterThanOrEqual(firstHistory.start_at)
		expect(firstHistory).toHaveProperty("duration", expect.any(Number))
		expect(firstHistory.duration).toBeGreaterThanOrEqual(0)

		const secondHistory = json.data[1].history
		expect(secondHistory).toHaveProperty("section", "top")
		expect(secondHistory).toHaveProperty("start_at", expect.any(Number))
		expect(secondHistory.start_at).toBeGreaterThanOrEqual(0)
		expect(secondHistory).toHaveProperty("end_at", expect.any(Number))
		expect(secondHistory.end_at).toBeGreaterThanOrEqual(secondHistory.start_at)
		expect(secondHistory).toHaveProperty("duration", expect.any(Number))
		expect(secondHistory.duration).toBeGreaterThanOrEqual(0)
	}, 10000) // 10s timeout

	test('it supports test location prefixes for monorepos', (done) => {
		exec('npm test', { cwd, env: { ...env, BUILDKITE_ANALYTICS_LOCATION_PREFIX: "some-sub-dir/" } }, (error, stdout, stderr) => {
			expect(stdout).toMatch(/.*Test Engine Sending: ({.*})/m);

			const jsonMatch = stdout.match(/.*Test Engine Sending: ({.*})/m)
			const json = JSON.parse(jsonMatch[1])["data"]

			// Uncomment to view the JSON
			// console.log(json)

			expect(json).toHaveProperty("run_env.location_prefix", "some-sub-dir/")

			expect(json).toHaveProperty("data[0].location", supportsTaskLocation ? "some-sub-dir/example.test.js:4" : null)
			expect(json).toHaveProperty("data[1].location", supportsTaskLocation ? "some-sub-dir/example.test.js:10" : "some-sub-dir/example.test.js:11")
			expect(json).toHaveProperty("data[0].file_name", "some-sub-dir/example.test.js")

			done()
		})
	}, 10000) // 10s timeout

	test('it handles no location being present', (done) => {
		exec('npm test -- passed.test.js --config no-location.config.js', { cwd, env }, (error, stdout, stderr) => {
			expect(stdout).toMatch(/.*Test Engine Sending: ({.*})/m);

			const jsonMatch = stdout.match(/.*Test Engine Sending: ({.*})/m)
			const json = JSON.parse(jsonMatch[1])["data"]

			// Uncomment to view the JSON
			// console.log(json)

			expect(json).toHaveProperty("data[0].location", null)
			expect(json).toHaveProperty("data[1].location", null)

			done()
		})
	}, 10000) // 10s timeout

	describe('when test is pass but upload fails', () => {
		beforeAll(() => {
			// This will cause the upload to fail
			env.BUILDKITE_ANALYTICS_BASE_URL = "http://"
		})

		test('it should not throw an error', (done) => {
			exec('npm test passed.test.js', { cwd, env }, (error, stdout, stderr) => {
				//console.log(stdout)
				expect(error).toBeNull()

				done()
			})
		})
	})
})
