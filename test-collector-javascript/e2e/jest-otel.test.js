const { exec, execFile, spawn } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const stripAnsi = require('strip-ansi')
const semver = require('semver')
const { startOtlpServer } = require('./support/otlpServer')

// examples/jest/otel.config.js runs: example.test.js (2), passed.test.js (1),
// otel/outcomes.js (9) and otel/retries.js (2 tests, 2 attempts each).
const EXPECTED_SPANS = 16
const EXPECTED_JSON_RESULTS = 14
const jestVersion = require(require.resolve('jest/package.json', { paths: [path.join(__dirname, '../examples/jest')] })).version
const jestMajor = Number(jestVersion.split('.')[0])

const run = (command, env) => new Promise((resolve) => {
  const cwd = path.join(__dirname, '../examples/jest')
  const jestBin = require.resolve('jest/bin/jest', { paths: [cwd] })
  const selectedJest = command.replace(/^jest\b/, `"${process.execPath}" "${jestBin}"`)
  exec(selectedJest, { cwd, env: { ...process.env, ...env } }, (error, stdout, stderr) => {
    resolve({ code: error ? error.code : 0, stdout, stderr })
  })
})

const jsonUpload = (stdout) => {
  const match = stdout.match(/Test Engine Sending: ({.*})/m)
  return match ? JSON.parse(match[1]).data.data : null
}

const identity = ({ scope, name, location, file_name }) => JSON.stringify([scope, name, location, file_name])

const spanRecord = (span) => {
  const a = span.attributes
  const line = a['code.line.number']
  return {
    scope: a['buildkite.test.scope'],
    name: a['buildkite.test.name'],
    location: line === undefined ? null : `${a['code.file.path']}:${line}`,
    file_name: a['code.file.path'],
    result: a['test.case.result.status'],
    failure_reason: span.status.message,
  }
}

const sortedBy = (records, key) => [...records].sort((a, b) => key(a).localeCompare(key(b)))

let server
const baseEnv = {
  BUILDKITE_ANALYTICS_TOKEN: undefined,
  BUILDKITE_ANALYTICS_DEBUG_ENABLED: 'true',
  BUILDKITE_ANALYTICS_KEY: 'otel-e2e-run',
  BUILDKITE_AGENT_ID: 'agent-e2e',
  TRACEPARENT: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01',
}

afterEach(async () => {
  if (server) await server.close()
  server = null
})

// The CI matrix sets the version it installed into examples/jest.
test('runs the selected Jest version', () => {
  expect(jestVersion).toBe(process.env.EXPECTED_JEST_VERSION || jestVersion)
})

// OpenTelemetry submission needs Jest 29 or newer; there is no JSON fallback.
const otelSupported = jestMajor >= 29

let tools
if (otelSupported) {
  try {
    tools = require('../.buildkite/install-jest-otel-tools')
    for (const name of ['jest-environment-jsdom', 'jest-jasmine2', '@happy-dom/jest-environment', 'typescript']) tools.resolve(name)
  } catch (error) {
    tools = null
    const message = 'Install OTel e2e tools: node .buildkite/install-jest-otel-tools.js'
    if (process.env.EXPECTED_JEST_VERSION || process.env.CI || process.env.BUILDKITE) throw new Error(message, { cause: error })
    console.warn(`${message} (skipping jsdom, happy-dom and tsc locally)`)
  }
}

// Runs with the example's Jest, not the outer test runner's. Keeping this in
// the OTel e2e suite also runs it in the newest-SDK soft-fail leg.
;(otelSupported ? test : test.skip)('Jest and OpenTelemetry internals still satisfy the child-span contract', async () => {
  const canary = async () => {
    const assert = require('node:assert/strict')
    const { createRequire } = require('node:module')
    const load = createRequire(require.resolve('jest'))
    const Runtime = load('jest-runtime').default
    const { projectConfig, globalConfig } = await load('jest-config').readConfig({}, process.cwd())
    const Environment = require('jest-environment-node').TestEnvironment
    const environment = new Environment({ projectConfig, globalConfig }, { console, testPath: __filename })
    const { resolver } = await Runtime.createContext(projectConfig, { maxWorkers: 1, watchman: false })
    const transformer = await load('@jest/transform').createScriptTransformer(projectConfig)
    const runtime = new Runtime(projectConfig, environment, resolver, transformer, new Map(), {}, __filename, globalConfig)
    try {
      const loader = runtime.cjsLoader || runtime
      const method = runtime.cjsLoader ? 'loadModule' : '_loadModule'
      assert.equal(typeof loader[method], 'function', `Jest ${method}`)
      assert.equal(loader[method].length, 6, `Jest ${method} arguments`)
      const resolution = runtime._resolution || runtime
      const resolve = runtime._resolution ? 'resolveCjs' : '_resolveCjsModule'
      assert.equal(typeof resolution[resolve], 'function', `Jest ${resolve}`)
      assert.equal(resolution[resolve](require.resolve('express/package.json'), 'express'), require.resolve('express'))

      const api = require('@opentelemetry/api')
      const proxy = api.trace.getTracerProvider()
      assert.equal(typeof proxy.getDelegate, 'function')
      assert.equal(typeof proxy.setDelegate, 'function')
      assert.equal(proxy.getDelegate(), new api.ProxyTracerProvider().getDelegate())
      const tracer = proxy.getTracer('canary')
      const provider = { getTracer: () => ({ startSpan: () => 'delegated' }) }
      proxy.setDelegate(provider)
      assert.equal(tracer.startSpan('early tracer'), 'delegated')
      assert.equal(api.trace.setGlobalTracerProvider(provider), true, 'delegation must not register a provider')
      api.trace.disable()

      assert.equal(typeof api.context._getContextManager, 'function')
      const fallback = api.context._getContextManager()
      assert.equal(fallback.constructor.name, 'NoopContextManager')
      const { AsyncLocalStorageContextManager } = require('@opentelemetry/context-async-hooks')
      const manager = new AsyncLocalStorageContextManager().enable()
      for (const method of ['active', 'with', 'bind']) fallback[method] = manager[method].bind(manager)
      const key = api.createContextKey('canary')
      const context = api.ROOT_CONTEXT.setValue(key, true)
      assert.equal(api.context.with(context, () => api.context.active().getValue(key)), true, 'noop methods must be writable and used by the API')
      assert.equal(api.context.bind(context, () => api.context.active().getValue(key))(), true)
      assert.equal(api.context.setGlobalContextManager(manager), true, 'fallback must not block suite registration')
      api.context.disable()

      const { HttpInstrumentation } = require('@opentelemetry/instrumentation-http')
      const http = new HttpInstrumentation({ enabled: false })
      assert.ok(Array.isArray(http._modules), 'live instrumentation definitions')
      assert.deepEqual(http._modules.map((definition) => definition.name).sort(), ['http', 'https'])
      assert.equal(typeof http._wrap, 'function')
      for (const definition of http._modules) {
        assert.equal(typeof definition.patch, 'function')
        assert.equal(typeof definition.unpatch, 'function')
        const exports = { request() {}, get() {}, Server: { prototype: { emit() {} } } }
        definition.moduleExports = exports
        assert.equal(definition.moduleExports, exports, 'live exports slot must be writable')
        definition.patch(exports)
        const wrapped = exports.request
        assert.equal(typeof wrapped.__original, 'function', '_wrap must install a wrapper')
        definition.unpatch() // Must reset the guard without unwrapping replacements.
        assert.equal(exports.request, wrapped)
        definition.patch(exports)
        assert.notEqual(exports.request, wrapped, 'unpatch() must allow a fresh patch')
        definition.unpatch(exports)
      }
      const target = { call: () => 7 }
      const wrapped = http._wrap(target, 'call', (original) => new Proxy(original, {}))
      assert.equal(target.call, wrapped, '_wrap must return the installed Proxy')
      assert.equal(wrapped(), 7)

      // Real SDK spans must survive the worker JSON boundary byte for byte,
      // including shared resources, parents, links and dropped counts.
      const fs = require('node:fs')
      const path = require('node:path')
      const { loadSdk } = require('buildkite-test-collector/util/otel/sdk')
      const { commitFile, parseFile, restoreSpans } = require('buildkite-test-collector/util/otel/spool')
      const sdk = loadSdk()
      const exporterLoad = createRequire(require.resolve('@opentelemetry/exporter-trace-otlp-proto'))
      const { ProtobufTraceSerializer: serializer } = exporterLoad('@opentelemetry/otlp-transformer')
      const numbers = [NaN, Infinity, -Infinity]
      const spanProvider = new sdk.trace.TracerProvider({
        resource: sdk.resources.resourceFromAttributes({ service: 'canary', flags: [true, false], count: 7, numbers }, { schemaUrl: 'https://resource.schema' }),
        spanLimits: { attributeCountLimit: 2, eventCountLimit: 1, linkCountLimit: 1 },
      })
      const parent = { traceId: '0123456789abcdef0123456789abcdef', spanId: '0123456789abcdef', traceFlags: 1,
        isRemote: true, traceState: sdk.api.createTraceState('vendor=value') }
      const spans = [0, 1].map((index) => {
        const span = spanProvider.getTracer('roundtrip', '1.2.3', { schemaUrl: 'https://scope.schema' }).startSpan(`span-${index}`, {
          kind: sdk.api.SpanKind.CLIENT, startTime: [123, 456],
          attributes: { string: 'héllo', numbers, dropped: true },
          links: [{ context: parent, attributes: { numbers } }, { context: parent, attributes: { link: 'value' } }],
        }, sdk.api.trace.setSpanContext(sdk.api.ROOT_CONTEXT, parent))
        span.addEvent('dropped')
        span.addEvent('first', { values: ['a', 'b'], numbers }, [123, 789])
        span.setStatus({ code: sdk.api.SpanStatusCode.ERROR, message: 'failure' })
        span.end([124, 987])
        return span
      })
      const directory = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'otel-roundtrip-'))
      try {
        commitFile(directory, 'canary.js', { test: spans, child: [] })
        const file = parseFile(fs.readFileSync(path.join(directory, fs.readdirSync(directory)[0])))
        const restored = restoreSpans(file.streams, sdk).test
        assert.deepEqual(serializer.serializeRequest(restored), serializer.serializeRequest(spans), 'spool must preserve protobuf exactly')
      } finally {
        fs.rmSync(directory, { recursive: true, force: true })
        await spanProvider.shutdown()
      }
    } finally {
      runtime.teardown()
      await environment.teardown()
    }
  }
  await new Promise((resolve, reject) => {
    execFile(process.execPath, ['-e', `(${canary})().catch(error => { console.error(error); process.exitCode = 1 })`],
      { cwd: path.join(__dirname, '../examples/jest') }, (error, stdout, stderr) => error ? reject(new Error(stderr)) : resolve())
  })
}, 60000)

;(otelSupported ? test.skip : test)('warns and uploads nothing on Jest 28 and older', async () => {
  server = await startOtlpServer()
  const result = await run('jest --config otel-children.config.js', {
    ...baseEnv, BUILDKITE_ANALYTICS_TOKEN: 'xyz', BUILDKITE_TESTS_OTLP_TOKEN: 'relay-token', BUILDKITE_ANALYTICS_OTLP_ENDPOINT: server.url,
  })
  expect(result.stderr.split('\n').filter((line) => line.includes('[buildkite-test-collector]'))).toEqual(expect.arrayContaining([
    `[buildkite-test-collector] otelEnabled is set, but OpenTelemetry submission needs Jest 29 or newer, not ${jestVersion}; results were not uploaded; fix the OpenTelemetry configuration and rerun (no JSON fallback)`,
    expect.stringMatching(/TEST RESULTS MISSING: \d+ file\(s\), \d+ test\(s\) were not uploaded/),
  ]))
  expect(jsonUpload(result.stdout)).toBeNull()
  expect(server.requests).toHaveLength(0)
}, 60000)

// Exercise the actual reporter/runtime in child Jest, with the same decoding
// receiver as the instrumentation tests. All fixture state is per run.
const spoolRun = async ({ files = 1, body, args = [], env = {}, config: overrides = {} } = {}) => {
  const cwd = path.join(__dirname, '../examples/jest')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'otel-spool-e2e-'))
  fs.symlinkSync(path.join(__dirname, '../node_modules'), path.join(dir, 'node_modules'), 'dir')
  const events = path.join(dir, 'events.jsonl')
  const reporter = path.join(dir, 'reporter.cjs')
  const runtime = path.join(dir, 'runtime.cjs')
  const log = `require('fs').appendFileSync(${JSON.stringify(events)}, JSON.stringify(event) + String.fromCharCode(10))`
  fs.writeFileSync(reporter, `
    const Base = require(${JSON.stringify(require.resolve('../jest/reporter'))})
    module.exports = class extends Base {
      onTestFileResult(...args) {
        super.onTestFileResult(...args)
        const event = { type: 'result', at: Date.now(), spool: this._spool, projectId: args[0].context.config.id, runtime: args[0].context.config.runtime }; ${log}
        if (++this.files === Number(process.env.OTEL_SIGNAL_AFTER)) process.kill(process.pid, 'SIGTERM')
      }
      files = 0
      async onTestFileStart(...args) {
        await super.onTestFileStart(...args)
        const event = { type: 'dispatch' }; ${log}
      }
      onRunComplete(...args) {
        const event = { type: 'complete', at: Date.now() }; ${log}
        if (process.env.OTEL_SIGNAL_DURING_DRAIN) {
          const pid = process.pid
          if (process.env.OTEL_PID1) Object.defineProperty(process, 'pid', { value: 1 })
          if (process.env.OTEL_OTHER_LISTENER || process.env.OTEL_OTHER_ONCE_LISTENER) process[process.env.OTEL_OTHER_ONCE_LISTENER ? 'once' : 'on']('SIGTERM', () => {
            const event = { type: 'other-sigterm' }; ${log}
            setTimeout(() => {
              const event = { type: 'other-cleanup-finished' }; ${log}
              process.exit(143)
            }, 6200)
          })
          setTimeout(() => process.kill(pid, 'SIGTERM'), 200)
        }
        if (process.env.OTEL_DRAIN_BUDGET) return this._finish(Number(process.env.OTEL_DRAIN_BUDGET))
        return super.onRunComplete(...args)
      }
    }
  `)
  fs.writeFileSync(runtime, `
    const Base = require('module').createRequire(${JSON.stringify(require.resolve('jest', { paths: [cwd] }))})(${JSON.stringify(require.resolve('../jest/runtime'))})
    module.exports = class extends Base {
      constructor(...args) {
        super(...args)
        const environment = args[1], setup = environment.setup.bind(environment)
        environment.setup = async () => {
          await setup()
          const teardown = environment.teardown.bind(environment)
          environment.teardown = async () => {
            const start = Date.now(); await teardown()
            const event = { type: 'teardown', ms: Date.now() - start }; ${log}
          }
        }
      }
    }
  `)
  const defaultBody = `test('work', async () => {
    const api = require(${JSON.stringify(require.resolve('@opentelemetry/api'))})
    const child = api.trace.getTracer('fixture', '1.2.3').startSpan('child', {
      kind: api.SpanKind.CLIENT, attributes: { 'child.value': 7 },
      links: [{ context: { traceId: '0af7651916cd43dd8448eb211c80319c', spanId: 'b7ad6b7169203331', traceFlags: 1,
        traceState: api.createTraceState('vendor=value') }, attributes: { link: 'saved' } }],
    })
    child.addEvent('event', { 'event.value': 'saved' })
    child.setStatus({ code: api.SpanStatusCode.ERROR, message: 'child status' })
    child.end()
    const event = { type: 'body' }; ${log}
    if (process.env.OTEL_FAIL) throw new Error('failure')
    await new Promise(resolve => setTimeout(resolve, Number(process.env.OTEL_TEST_MS || 0)))
  })`
  for (let i = 0; i < files; i++) fs.writeFileSync(path.join(dir, `${i}.test.js`), body || defaultBody)
  const config = {
    rootDir: cwd, roots: [dir], testMatch: ['**/*.test.js'], runtime,
    reporters: ['default', [reporter, { otelEnabled: true, token: 'xyz' }]],
    testEnvironment: 'node', ...overrides,
  }
  if (typeof overrides === 'function') Object.assign(config, overrides({ dir, runtime }))
  if (env.OTEL_BREAK === 'environment') {
    const environment = path.join(dir, 'environment.cjs')
    fs.writeFileSync(environment, `module.exports = class { constructor() { throw new Error('environment construction fixture') } }`)
    config.testEnvironment = environment
  }
  const preload = path.join(dir, 'preload.cjs')
  if (env.OTEL_BREAK) {
    fs.writeFileSync(preload, `
      if (process.env.OTEL_BREAK === 'connect') {
        const net = require('net'), connect = net.Socket.prototype.connect
        const endpoint = new URL(process.env.BUILDKITE_ANALYTICS_OTLP_ENDPOINT)
        net.Socket.prototype.connect = function(...args) {
          const options = Array.isArray(args[0]) ? args[0][0] : args[0]
          if (options.host !== endpoint.hostname || String(options.port) !== endpoint.port) return connect.apply(this, args)
          // A connecting socket never emits connect/error, as with silently
          // dropped SYNs. Only closing it releases the simulated OS wait.
          this.connecting = true
          const pending = setTimeout(() => {}, 60000)
          this.once('close', () => {
            clearTimeout(pending)
            const event = { type: 'connect-closed' }; ${log}
          })
          const event = { type: 'connecting' }; ${log}
          return this
        }
      }
      const Module = require('module'), original = Module._load
      Module._load = function(name, ...args) {
        if (process.env.OTEL_BREAK === 'missing' && name === '@opentelemetry/sdk-trace') throw new Error('missing SDK fixture')
        if (process.env.OTEL_BREAK === 'old-sdk' && /sdk-trace[/\\\\]package.json$/.test(name)) return { name: '@opentelemetry/sdk-trace', version: '2.8.0' }
        const result = original.call(this, name, ...args)
        if (process.env.OTEL_BREAK === 'worker' && name.endsWith('/util/otel/session')) return { ...result, sessionFor() { throw new Error('worker setup fixture') } }
        if (process.env.OTEL_BREAK === 'temp' && name === 'fs') result.mkdtempSync = () => { throw new Error('unwritable temporary directory fixture') }
        if (process.env.OTEL_BREAK === 'read' && name === 'fs' && !result.readdirSync.fixture) {
          const readdir = result.readdirSync
          result.readdirSync = (directory, ...args) => {
            if (String(directory).includes('buildkite-otel-')) throw new Error('unreadable spool fixture')
            return readdir(directory, ...args)
          }
          result.readdirSync.fixture = true
        }
        return result
      }
    `)
  }
  let child
  try {
    const result = await new Promise((resolve, reject) => {
      child = spawn(process.execPath, [require.resolve('jest/bin/jest', { paths: [cwd] }), '--config', JSON.stringify(config), ...(args.includes('--runInBand') ? [] : ['--maxWorkers=2']), ...args], {
        cwd, detached: true, env: { ...process.env, ...baseEnv, BUILDKITE_ANALYTICS_OTLP_ENDPOINT: server.url,
          ...(env.OTEL_BREAK ? { NODE_OPTIONS: `--require ${preload}` } : {}), ...env },
      })
      let stdout = '', stderr = ''
      child.stdout.on('data', (data) => { stdout += data })
      child.stderr.on('data', (data) => { stderr += data })
      child.on('error', reject)
      child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }))
    })
    const recorded = fs.existsSync(events) ? fs.readFileSync(events, 'utf8').trim().split('\n').map(JSON.parse) : []
    const spools = [...new Set(recorded.map((event) => event.spool).filter(Boolean))]
      .map((directory) => ({ exists: fs.existsSync(directory), files: fs.existsSync(directory) ? fs.readdirSync(directory) : [] }))
    return { ...result, events: recorded, spools }
  } finally {
    if (child?.pid) { try { process.kill(-child.pid, 'SIGKILL') } catch {} }
    if (fs.existsSync(events)) {
      for (const line of fs.readFileSync(events, 'utf8').trim().split('\n').filter(Boolean)) {
        const event = JSON.parse(line)
        if (event.spool) fs.rmSync(event.spool, { recursive: true, force: true })
      }
    }
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

;(otelSupported ? describe : describe.skip)('file-backed parent export', () => {
  test('records dependencies alongside OpenTelemetry spans without listing installed packages', async () => {
    server = await startOtlpServer()
    const output = fs.mkdtempSync(path.join(os.tmpdir(), 'jest-otel-inputs-'))
    try {
      const result = await spoolRun({
        files: 2, args: ['--runInBand'],
        env: { BUILDKITE_TEST_ENGINE_UPLOAD_DEPENDENCIES: '1', BUILDKITE_TEST_ENGINE_DEPENDENCY_RECORD_DIR: output },
        body: `test('work', () => {
          if (__filename.endsWith('1.test.js')) require('@opentelemetry/api').trace.getTracer('fixture').startSpan('child').end()
        })`,
      })
      expect(result.code).toBe(0)
      expect(server.spans().map(span => span.name).sort()).toEqual(['child', 'test.execution', 'test.execution'])
      const records = fs.readdirSync(output).map(file => JSON.parse(fs.readFileSync(path.join(output, file))))
      expect(records).toHaveLength(2)
      for (const record of records) {
        expect(record.files).toContain(record.test_file)
        expect(record.files).not.toContainEqual(expect.stringContaining('node_modules/@opentelemetry/'))
      }
    } finally {
      fs.rmSync(output, { recursive: true, force: true })
    }
  }, 30000)

  test('keeps test and child uploads enabled for an inherited-property sampler name', async () => {
    server = await startOtlpServer()
    const result = await spoolRun({ args: ['--runInBand'], env: { OTEL_TRACES_SAMPLER: '__proto__' } })
    expect(result.code).toBe(0)
    expect(result.stderr).not.toContain('[buildkite-test-collector]')
    const [root] = server.spans().filter(span => span.name === 'test.execution')
    expect(root).toMatchObject({ attributes: { 'test.case.result.status': 'pass' } })
    expect(server.spans().filter(span => span.name === 'child')).toEqual([
      expect.objectContaining({ traceId: root.traceId, parentSpanId: root.spanId }),
    ])
  }, 30000)

  ;(semver.gte(require('../util/otel/sdk').packageVersion('@opentelemetry/api'), '1.10.0') ? test : test.skip)('honors attached contexts and disposal in both sandbox API builds', async () => {
    server = await startOtlpServer()
    const result = await spoolRun({ args: ['--runInBand'], env: { NODE_OPTIONS: '--experimental-vm-modules' }, body: `
      test('attached contexts', async () => {
        for (const [kind, api] of [['cjs', require('@opentelemetry/api')], ['esm', await import('@opentelemetry/api')]]) {
          const tracer = api.trace.getTracer('attach')
          const parent = tracer.startSpan(kind + '-parent')
          const token = api.context.attach(api.trace.setSpan(api.context.active(), parent))
          try { tracer.startSpan(kind + '-nested').end() }
          finally { token.dispose(); parent.end() }
          tracer.startSpan(kind + '-sibling').end()
        }
      })
    ` })
    expect(result.code).toBe(0)
    expect(result.stderr).not.toContain('[buildkite-test-collector]')
    const spans = server.spans()
    expect(spans).toHaveLength(7)
    const root = spans.find(span => span.name === 'test.execution')
    for (const kind of ['cjs', 'esm']) {
      const parent = spans.find(span => span.name === `${kind}-parent`)
      expect(parent).toMatchObject({ traceId: root.traceId, parentSpanId: root.spanId })
      expect(spans.find(span => span.name === `${kind}-nested`)).toMatchObject({ traceId: root.traceId, parentSpanId: parent.spanId })
      expect(spans.find(span => span.name === `${kind}-sibling`)).toMatchObject({ traceId: root.traceId, parentSpanId: root.spanId })
    }
  }, 30000)

  ;(semver.gte(require('../util/otel/sdk').packageVersion('@opentelemetry/api'), '1.10.0') ? test : test.skip)('preserves SDK 3 structured attributes through worker spool and OTLP upload', async () => {
    server = await startOtlpServer()
    const result = await spoolRun({ args: ['--runInBand'], body: `
      test('structured attributes', () => {
        const { trace } = require('@opentelemetry/api')
        // SDK 3 rejects nested plain objects from Jest's VM realm.
        const attributes = { bytes: new Uint8Array([1, 127, 255]), nested: Object.assign(Object.create(null), { answer: 42, missing: null }), mixed: ['two', 3, false, null] }
        const span = trace.getTracer('structured').startSpan('structured child', { attributes })
        span.addEvent('event', { simple: 'saved' })
        span.end()
      })
    ` })
    expect([result.code, jsonUpload(result.stdout)]).toEqual([0, null])
    const [root] = server.spans().filter(span => span.name === 'test.execution')
    expect(root.attributes['test.case.result.status']).toBe('pass')
    const [child] = server.spans().filter(span => span.name === 'structured child')
    expect(child).toMatchObject({ traceId: root.traceId, parentSpanId: root.spanId,
      attributeTypes: { bytes: 'bytes', nested: 'kvlist', mixed: 'array' },
      attributes: { bytes: Buffer.from([1, 127, 255]), nested: { answer: { type: 'int', value: 42n }, missing: { type: 'empty', value: undefined } },
        mixed: [{ type: 'string', value: 'two' }, { type: 'int', value: 3n }, { type: 'bool', value: false }, { type: 'empty', value: undefined }] },
    })
    expect(child.events).toEqual([{ name: 'event', attributes: { simple: 'saved' } }])
    expect(result.stderr).not.toContain('[buildkite-test-collector]')
  }, 30000)

  test('file teardown never waits for a network round trip', async () => {
    server = await startOtlpServer({ respond: () => ({ delay: 1200 }) })
    const result = await spoolRun({ files: 8 })
    expect([result.code, jsonUpload(result.stdout)]).toEqual([0, null])
    expect(result.events.filter((e) => e.type === 'teardown')).toHaveLength(8)
    expect(Math.max(...result.events.filter((e) => e.type === 'teardown').map((e) => e.ms))).toBeLessThan(600)
    expect(server.spans().filter((s) => s.name === 'test.execution')).toHaveLength(8)
    expect(server.spans().filter((s) => s.name === 'child')).toHaveLength(8)
    const child = server.spans().find((s) => s.name === 'child')
    expect(child).toMatchObject({ kind: 3, attributes: { 'child.value': 7n },
      events: [{ name: 'event', attributes: { 'event.value': 'saved' } }],
      links: [{ traceId: '0af7651916cd43dd8448eb211c80319c', spanId: 'b7ad6b7169203331', traceState: 'vendor=value' }],
      status: { code: 2, message: 'child status' }, droppedAttributesCount: 0,
    })
    expect(server.spans().find((s) => s.spanId === child.parentSpanId)).toMatchObject({ traceId: child.traceId, name: 'test.execution' })
    expect(result.stderr).not.toContain('TEST RESULTS MISSING')
    expect(result.spools).toEqual([{ exists: false, files: [] }])
  }, 30000)

  test('normal completion retains a slow export beyond the former five-second drain', async () => {
    server = await startOtlpServer({ respond: () => ({ delay: 6200 }) })
    const result = await spoolRun({ args: ['--runInBand'] })
    expect(result.code).toBe(0)
    expect(server.spans()).toHaveLength(2)
    expect(result.stderr).not.toContain('TEST RESULTS MISSING')
    expect(result.spools).toEqual([{ exists: false, files: [] }])
  }, 20000)

  test('normal completion stops waiting after ten seconds when the endpoint hangs', async () => {
    server = await startOtlpServer({ respond: () => ({ hang: true }) })
    const result = await spoolRun({ args: ['--runInBand'] })
    expect(result.code).toBe(0)
    expect(result.stderr).toContain('TEST RESULTS MISSING: 1 test.execution span(s), 1 child span(s)')
    const complete = result.events.find((event) => event.type === 'complete')
    expect(Date.now() - complete.at).toBeGreaterThanOrEqual(9500)
    expect(Date.now() - complete.at).toBeLessThan(12000)
  }, 20000)

  test.each(['accepted', 'http-connect', 'https-connect', 'http-connect-timeout', 'https-connect-timeout'])('bounds hanging exports during the run and at drain completion (%s)', async (state) => {
    server = await startOtlpServer({ respond: () => ({ hang: true }) })
    const start = Date.now()
    const connectionTimeout = state.endsWith('-timeout')
    const result = await spoolRun({ args: ['--runInBand'], env: { OTEL_DRAIN_BUDGET: connectionTimeout ? '12000' : '200',
      ...(state === 'accepted' ? {} : { OTEL_BREAK: 'connect', BUILDKITE_ANALYTICS_OTLP_ENDPOINT:
        server.url.replace('http:', state.startsWith('https') ? 'https:' : 'http:') }),
    } })
    expect(result.code).toBe(0)
    expect(server.requests).toHaveLength(state === 'accepted' ? 2 : 0)
    if (state !== 'accepted') {
      // The first ten-second connect timeout frees both lane slots to retry
      // before the drain aborts the second pair of connecting sockets.
      expect(result.events.filter((event) => event.type === 'connecting')).toHaveLength(connectionTimeout ? 4 : 2)
      expect(result.events.filter((event) => event.type === 'connect-closed')).toHaveLength(connectionTimeout ? 4 : 2)
    }
    expect(result.stderr).toContain(`TEST RESULTS MISSING: 1 test.execution span(s), 1 child span(s) were not acknowledged (${connectionTimeout ? 'timeout' : 'drain deadline'})`)
    expect(Date.now() - start).toBeLessThan(connectionTimeout ? 17000 : 4000)
  }, 20000)

  test('a refused connection exits within the drain plus one stock retry backoff', async () => {
    server = await startOtlpServer()
    await server.close()
    const result = await spoolRun({ args: ['--runInBand'], env: { OTEL_DRAIN_BUDGET: '200' } })
    expect(result.code).toBe(0)
    expect(result.stderr).toContain('ECONNREFUSED')
    expect(result.stderr).toContain('TEST RESULTS MISSING: 1 test.execution span(s), 1 child span(s)')
    const complete = result.events.find((event) => event.type === 'complete')
    expect(Date.now() - complete.at).toBeLessThan(6200)
  }, 15000)

  test('a scheduled Retry-After may outlive the drain but cannot reopen sockets', async () => {
    server = await startOtlpServer({ respond: () => ({ status: 503, headers: { 'Retry-After': '9' } }) })
    const result = await spoolRun({ args: ['--runInBand'], env: { OTEL_DRAIN_BUDGET: '200' } })
    expect(result.code).toBe(0)
    expect(server.requests).toHaveLength(2)
    expect(result.stderr).toContain('HTTP 503')
    const complete = result.events.find((event) => event.type === 'complete')
    expect(Date.now() - complete.at).toBeLessThan(11200)
  }, 15000)

  test('reuses the worker session across two in-band runCLI runs in one process', async () => {
    server = await startOtlpServer()
    const result = await new Promise((resolve, reject) => {
      const script = `(async () => {
        const { runCLI } = require('jest')
        for (let i = 0; i < 2; i++) await runCLI({ config: require.resolve('./otel.config'), runInBand: true }, [process.cwd()])
      })().catch(error => { console.error(error); process.exitCode = 1 })`
      execFile(process.execPath, ['-e', script], { cwd: path.join(__dirname, '../examples/jest'),
        env: { ...process.env, ...baseEnv, BUILDKITE_TESTS_OTLP_TOKEN: 'relay-token', BUILDKITE_ANALYTICS_OTLP_ENDPOINT: server.url },
      }, (error, stdout, stderr) => error ? reject(new Error(stderr)) : resolve({ stdout, stderr }))
    })
    expect(server.spans().filter((span) => span.name === 'test.execution')).toHaveLength(EXPECTED_SPANS * 2)
    expect(result.stderr).not.toContain('[buildkite-test-collector]')
    expect(jsonUpload(result.stdout)).toBeNull()
  }, 30000)

  test('bail dispatches no more files while the one final snapshot drains', async () => {
    server = await startOtlpServer({ respond: () => ({ delay: 1000 }) })
    const result = await spoolRun({ files: 12, args: ['--bail'], env: { OTEL_FAIL: '1' } })
    expect(result.code).toBe(1)
    // Jest can already have dispatched a replacement before delivering the
    // first failure callback. The drain must not dispatch any further files.
    expect(result.events.filter((e) => e.type === 'body').length).toBeLessThanOrEqual(3)
    const complete = result.events.findIndex((e) => e.type === 'complete')
    expect(result.events.slice(complete).filter((e) => e.type === 'dispatch')).toEqual([])
    // Re-entrant Jest completions must share one drain (one request per lane).
    expect(server.requests).toHaveLength(2)
    expect(new Set(server.spans().map((s) => s.spanId)).size).toBe(server.spans().length)
    expect(server.spans().filter((s) => s.name === 'test.execution').length).toBeGreaterThan(0)
    expect(jsonUpload(result.stdout)).toBeNull()
    expect(result.spools).toEqual([{ exists: false, files: [] }])
  }, 30000)

  test.each([false, true])('SIGTERM drains committed results and exits with the signal (outage=%s)', async (outage) => {
    server = await startOtlpServer({ respond: () => outage ? { status: 503, headers: { 'Retry-After': '0' } } : { delay: 200 } })
    const start = Date.now()
    const result = await spoolRun({ files: outage ? 2 : 12, env: {
      ...(outage ? { OTEL_SIGNAL_DURING_DRAIN: '1' } : { OTEL_SIGNAL_AFTER: '2' }), OTEL_TEST_MS: '250',
    } })
    expect(result.signal).toBe('SIGTERM')
    expect(Date.now() - start).toBeLessThan(12000)
    // Two completed files plus at most two already-dispatched workers.
    expect(result.events.filter((e) => e.type === 'body').length).toBeLessThanOrEqual(4)
    expect(server.requests.length).toBeGreaterThan(0)
    if (outage) {
      expect(result.stderr).toMatch(/TEST RESULTS MISSING: \d+ test.execution span\(s\), \d+ child span\(s\) were not acknowledged/)
      expect(result.spools[0].files.some((name) => name.endsWith('.spool'))).toBe(true)
    }
    else expect(server.spans().filter((s) => s.name === 'test.execution')).toHaveLength(2)
    expect(jsonUpload(result.stdout)).toBeNull()
  }, 30000)

  test.each(['OTEL_PID1', 'OTEL_OTHER_LISTENER', 'OTEL_OTHER_ONCE_LISTENER'])('SIGTERM respects %s while a normal drain is in progress', async (flag) => {
    server = await startOtlpServer({ respond: () => ({ delay: 10000 }) })
    const start = Date.now()
    const result = await spoolRun({ args: ['--runInBand'], env: { OTEL_SIGNAL_DURING_DRAIN: '1', [flag]: '1' } })
    expect(result.code).toBe(143)
    expect(Date.now() - start).toBeLessThan(12000)
    expect(result.stderr).toContain('TEST RESULTS MISSING: 1 test.execution span(s), 1 child span(s)')
    if (flag !== 'OTEL_PID1') {
      expect(result.events.filter((e) => e.type === 'other-sigterm')).toHaveLength(1)
      expect(result.events.filter((e) => e.type === 'other-cleanup-finished')).toHaveLength(1)
    }
  }, 20000)

  test('an empty commit cannot hide missing results from another project running the same file', async () => {
    server = await startOtlpServer()
    const result = await spoolRun({ args: ['--runInBand'],
      body: `if (broken) throw new Error('project load failed'); test.each([1,2,3,4,5,6,7])('work %s', () => {})`,
      config: ({ dir, runtime }) => ({ runtime: undefined, projects: [
        { rootDir: dir, runtime, globals: { broken: true } },
        { rootDir: dir, globals: { broken: false } },
      ] }),
    })
    expect(result.code).toBe(1)
    expect(stripAnsi(result.stderr)).toContain('7 passed, 7 total')
    expect(new Set(result.events.filter((event) => event.type === 'result').map((event) => event.projectId)).size).toBe(2)
    expect(result.stderr).toContain('TEST RESULTS MISSING: 1 file(s), 7 test(s) have no readable spool commit (no runtime: 1 file(s), 7 test(s)')
    expect(server.requests).toHaveLength(0)
    expect(jsonUpload(result.stdout)).toBeNull()
  }, 20000)

  test.each(['healthy', '403', 'first413', 'oversized', '503'])('bounds resident children while retaining excess on disk (outage=%s)', async (outage) => {
    let childRequests = 0
    server = await startOtlpServer({ respond: (_, headers) => {
      if (headers['buildkite-tests-span-stream'] !== 'child') return 200
      childRequests++
      if (outage === 'first413' && childRequests === 1) return 413
      if (outage === '403') return 403
      if (outage === '503') return { status: 503, headers: { 'Retry-After': '1' } }
      return 200
    } })
    const files = ['first413', 'oversized', '503'].includes(outage) ? 2 : 9
    const children = files === 2 ? 16384 : 2048
    const result = await spoolRun({ files, args: ['--runInBand'], env: {
      BUILDKITE_TESTS_OTEL_CHILD_SPAN_QUEUE_SIZE: String(children),
      ...(outage === '503' ? { OTEL_DRAIN_BUDGET: '2000', BUILDKITE_TESTS_OTEL_CHILD_SPAN_BATCH_SIZE: '4096' } : {}),
    }, body: `test('children', () => {
      const api = require(${JSON.stringify(require.resolve('@opentelemetry/api'))})
      for (let i = 0; i < ${children}; i++) api.trace.getTracer('cap').startSpan('child', {
        attributes: { body: 'x'.repeat(${outage === 'oversized' ? 'i === 0 ? 800 * 1024 : 10' : '10'}) },
      }).end()
    })` })
    expect(result.code).toBe(0)
    expect(server.spans().filter((span) => span.name === 'test.execution')).toHaveLength(files)
    const sentChildren = server.requests.filter((request) => request.headers['buildkite-tests-span-stream'] === 'child')
      .flatMap((request) => request.decoded.resourceSpans.flatMap((resource) => resource.scopeSpans.flatMap((scope) => scope.spans)))
    const rejected = outage === 'first413' ? 512 : outage === 'oversized' ? files : outage === 'healthy' ? 0 : files * children
    expect(server.spans().filter((span) => span.name === 'child')).toHaveLength(files * children - rejected)
    const uniqueSent = new Set(sentChildren.map((span) => span.spanId)).size
    if (outage === '403') expect(uniqueSent).toBeLessThanOrEqual(4 * 512)
    else expect(uniqueSent).toBe(outage === '503' ? 16384 : files * children - (outage === 'oversized' ? rejected : 0))
    if (rejected) {
      expect(result.stderr).toContain(`OpenTelemetry dropped ${rejected} child span(s) in total`)
      expect(result.stderr).toContain('test.execution results are unaffected')
    } else expect(result.stderr).not.toContain('OpenTelemetry dropped')
    expect(result.stderr).not.toContain('TEST RESULTS MISSING')
    expect(result.spools).toEqual([{ exists: false, files: [] }])
  }, 30000)

  test('retries both lanes through an outage, honoring Retry-After, without losing committed files', async () => {
    const attempts = { test: 0, child: 0 }
    server = await startOtlpServer({ respond: (_, headers) => ++attempts[headers['buildkite-tests-span-stream']] <= 2
      ? { status: 429, headers: { 'Retry-After': '1' } } : 200 })
    const result = await spoolRun({ files: 4, env: { OTEL_TEST_MS: '700' } })
    expect(result.code).toBe(0)
    expect(server.spans()).toHaveLength(8)
    for (const stream of ['test', 'child']) {
      const requests = server.requests.filter((r) => r.headers['buildkite-tests-span-stream'] === stream)
      expect(requests.length).toBeGreaterThanOrEqual(3)
      expect(requests[2].receivedAt - requests[0].receivedAt).toBeGreaterThanOrEqual(900)
    }
    expect(result.stderr).not.toContain('TEST RESULTS MISSING')
  }, 30000)

  test('requeues failed batches after the stock exporter exhausts its retries', async () => {
    const attempts = { test: 0, child: 0 }
    server = await startOtlpServer({ respond: (_, headers) => ++attempts[headers['buildkite-tests-span-stream']] <= 6
      ? { status: 503, headers: { 'Retry-After': '0' } } : 200 })
    const result = await spoolRun({ args: ['--runInBand'] })
    expect(result.code).toBe(0)
    expect(server.spans()).toHaveLength(2)
    expect(attempts).toEqual({ test: 7, child: 7 })
    expect(result.stderr).not.toContain('TEST RESULTS MISSING')
    expect(result.spools).toEqual([{ exists: false, files: [] }])
  }, 20000)

  test('sends 1,000 small test spans in one request', async () => {
    server = await startOtlpServer()
    const result = await spoolRun({ args: ['--runInBand'], body: `for (let i = 0; i < 1000; i++) test(String(i), () => {})` })
    expect(result.code).toBe(0)
    expect(server.requests).toHaveLength(1)
    expect(server.spans()).toHaveLength(1000)
    expect(server.requests[0].bytes).toBeLessThanOrEqual(750 * 1024)
    expect(result.stderr).not.toContain('TEST RESULTS MISSING')
  }, 20000)

  test('splits protobuf below 750 KiB before the 1,000-span count cap, preserving every failure', async () => {
    server = await startOtlpServer({ respond: () => ({ delay: 600 }) })
    const body = `for (let i = 0; i < 160; i++) test('failure-' + i, () => { throw new Error(${JSON.stringify('failure\n' + 'x'.repeat(10000))}) })`
    const result = await spoolRun({ body, args: ['--runInBand'] })
    expect(result.code).toBe(1)
    expect(server.spans()).toHaveLength(160)
    expect(server.requests.length).toBeGreaterThan(2)
    expect(server.requests[1].receivedAt - server.requests[0].receivedAt).toBeLessThan(500)
    for (const request of server.requests) {
      expect(request.decodeError).toBeNull()
      expect(request.bytes).toBeLessThanOrEqual(750 * 1024)
      expect(request.compressedBytes).toBeLessThan(900 * 1024)
      expect(request.decoded.resourceSpans.flatMap((rs) => rs.scopeSpans.flatMap((ss) => ss.spans)).length).toBeLessThan(160)
    }
    expect(server.spans().every((s) => s.attributes['test.case.result.status'] === 'fail')).toBe(true)
  }, 30000)

  test('reports a single oversized child without losing test results or attempting an oversized upload', async () => {
    server = await startOtlpServer()
    const result = await spoolRun({ args: ['--runInBand'], body: `test('oversized child', () => {
      const api = require(${JSON.stringify(require.resolve('@opentelemetry/api'))})
      api.trace.getTracer('oversize').startSpan('too large', { attributes: { body: 'x'.repeat(800 * 1024) } }).end()
    })` })
    expect(result.code).toBe(0)
    expect(server.spans().map((span) => span.name)).toEqual(['test.execution'])
    expect(server.requests).toHaveLength(1)
    expect(result.stderr).toContain('a span exceeds 750 KiB')
    expect(result.stderr).toContain('OpenTelemetry dropped 1 child span(s) in total (span over 750 KiB)')
    expect(result.stderr).not.toContain('drain deadline')
    expect(result.stderr).not.toContain('TEST RESULTS MISSING')
  }, 20000)

  test.each(['missing', 'old-sdk', 'temp', 'worker'])('never uploads JSON after a %s setup failure', async (failure) => {
    server = await startOtlpServer()
    const result = await spoolRun({ files: 10, env: { OTEL_BREAK: failure } })
    expect(result.stderr).toMatch(/results.*(were not uploaded|not uploaded)|TEST RESULTS MISSING/)
    expect(result.stderr).toContain('no JSON fallback')
    if (failure === 'worker') expect(result.stderr.match(/could not be set up in this test worker/g)).toHaveLength(1)
    expect(result.stderr.split('\n').filter((line) => line.includes('[buildkite-test-collector]')).length).toBeLessThanOrEqual(3)
    expect(result.stderr).toMatch(/10 file\(s\), 10 test\(s\)/)
    expect(result.stderr).toContain(failure === 'worker' ? 'setup failed: 10 file(s), 10 test(s)' : 'settings unusable')
    expect(result.stderr).not.toContain('drain deadline')
    expect(jsonUpload(result.stdout)).toBeNull()
    expect(server.requests).toHaveLength(0)
  }, 30000)

  test.each(['environment', 'load'])('does not warn about a suite with no test results after a %s failure', async (failure) => {
    server = await startOtlpServer()
    const result = await spoolRun({ files: 3, env: { OTEL_BREAK: failure },
      ...(failure === 'load' ? { body: `throw new Error('suite load fixture')` } : {}),
    })
    expect(result.code).toBe(1)
    expect(result.stderr).not.toContain('[buildkite-test-collector]')
    expect(jsonUpload(result.stdout)).toBeNull()
    expect(server.requests).toHaveLength(0)
  }, 30000)

  test('warns once and keeps Jest passing when the spool directory cannot be read', async () => {
    server = await startOtlpServer()
    const result = await spoolRun({ files: 3, env: { OTEL_BREAK: 'read', OTEL_TEST_MS: '400' } })
    expect(result.code).toBe(0)
    expect(result.stderr.match(/could not read the OpenTelemetry spool/g)).toHaveLength(1)
    expect(result.stderr).toMatch(/TEST RESULTS MISSING:.*Check temporary directory permissions/)
    expect(result.stderr).toContain('spool unreadable: 3 file(s), 3 test(s)')
    expect(result.stderr).toContain('recording status is unknown')
    expect(result.stderr).not.toContain('setup failed')
    expect(result.stderr).not.toContain('drain deadline')
    expect(jsonUpload(result.stdout)).toBeNull()
    expect(server.requests).toHaveLength(0)
  }, 30000)

  test('never uploads JSON after an invalid endpoint', async () => {
    server = await startOtlpServer()
    const result = await spoolRun({ files: 10, env: { BUILDKITE_ANALYTICS_OTLP_ENDPOINT: 'not-a-url' } })
    expect(result.code).toBe(0)
    expect(result.stderr).toMatch(/endpoint.*is invalid/)
    expect(result.stderr.split('\n').filter((line) => line.includes('[buildkite-test-collector]'))).toHaveLength(2)
    expect(result.stderr).toContain('10 file(s), 10 test(s)')
    expect(result.stderr).toContain('settings unusable')
    expect(result.stderr).not.toContain('drain deadline')
    expect(jsonUpload(result.stdout)).toBeNull()
    expect(server.requests).toHaveLength(0)
  }, 30000)

  ;(tools ? test : test.skip)('never uploads JSON with jest-jasmine2', async () => {
    server = await startOtlpServer()
    const result = await spoolRun({ files: 10, config: { testRunner: tools.resolve('jest-jasmine2') } })
    expect(result.code).toBe(0)
    expect(result.stderr).toMatch(/use the jest-circus test runner/)
    expect(result.stderr.split('\n').filter((line) => line.includes('[buildkite-test-collector]'))).toHaveLength(2)
    expect(result.stderr).toContain('10 file(s), 10 test(s)')
    expect(result.stderr).toContain('jasmine: 10 file(s), 10 test(s)')
    expect(result.stderr).not.toContain('drain deadline')
    expect(jsonUpload(result.stdout)).toBeNull()
    expect(server.requests).toHaveLength(0)
  }, 30000)

  test('does not trace parent uploads overlapping in-band tests', async () => {
    server = await startOtlpServer()
    const result = await spoolRun({ files: 3, args: ['--runInBand'], env: { OTEL_TEST_MS: '1200' } })
    expect(result.code).toBe(0)
    expect(server.spans().filter((s) => s.name === 'test.execution')).toHaveLength(3)
    expect(server.spans().filter((s) => s.name === 'child')).toHaveLength(3)
    expect(server.spans().filter((s) => s.name.startsWith('POST'))).toEqual([])
    const lastResult = result.events.filter((e) => e.type === 'result').at(-1).at
    expect(server.requests.some((r) => r.receivedAt < lastResult)).toBe(true)
  }, 30000)
})

;(otelSupported ? describe : describe.skip)('examples/jest in OTel mode', () => {
  for (const [kind, environment] of [
    ['node', 'node'],
    ['jsdom', tools?.resolve('jest-environment-jsdom')],
    ['happy-dom', tools?.resolve('@happy-dom/jest-environment')],
    ['custom', path.join(__dirname, '../examples/jest/otel-native/custom-environment.js')],
  ]) {
    ;(environment ? test : test.skip)(`records results and parented children with the unchanged ${kind} environment`, async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'otel-native-'))
      try {
        server = await startOtlpServer()
        const rootDir = path.join(__dirname, '../examples/jest')
        const config = {
          rootDir, testMatch: [path.join(rootDir, 'otel-native/attempts.js')],
          reporters: ['default', [require.resolve('../jest/reporter'), { otelEnabled: true }]],
          testEnvironment: environment, runtime: require.resolve('../jest/runtime'),
          testEnvironmentOptions: { report: path.join(dir, 'environment.json') }, globals: { nativeEnvironment: kind },
          setupFilesAfterEnv: kind === 'node' ? [path.join(rootDir, 'otel-native/diag.setup.js')] : [],
        }
        const result = await run(`jest --config ${JSON.stringify(JSON.stringify(config))} --runInBand`, {
          ...baseEnv, BUILDKITE_TESTS_OTLP_TOKEN: 'relay-token', BUILDKITE_ANALYTICS_OTLP_ENDPOINT: server.url,
          OTEL_NODE_ENABLED_INSTRUMENTATIONS: 'http,undici', OTEL_NODE_DISABLED_INSTRUMENTATIONS: '', OTEL_LOG_LEVEL: 'DEBUG',
        })
        expect(result.code).toBe(1)
        expect(result.stderr).toContain('native beforeAll failure')
        expect(result.stderr).not.toContain('[buildkite-test-collector]')
        expect(result.stdout.match(/OpenTelemetry instrumentations selected in this worker:/g)).toHaveLength(1)
        expect(result.stdout + result.stderr).not.toContain('instrumentations selected for this file:')
        expect(jsonUpload(result.stdout)).toBeNull()
        const roots = server.spans().filter((span) => span.name === 'test.execution')
        expect(roots.map((span) => [span.attributes['buildkite.test.name'], span.attributes['test.case.result.status']]).sort()).toEqual([
          ['ordinary', 'pass'], ['slow', 'pass'], ['fast', 'pass'], ['retried', 'fail'], ['retried', 'pass'], ['one', 'fail'], ['two', 'fail'],
        ].sort())
        expect(new Set(roots.map((span) => span.traceId)).size).toBe(7)
        const children = server.spans().filter((span) => span.name !== 'test.execution')
        expect(children.map((span) => span.name).sort()).toEqual(['ordinary child', 'slow child', 'fast child', 'retry child 1', 'retry child 2'].sort())
        for (const child of children) {
          const root = roots.find((span) => span.spanId === child.parentSpanId)
          const name = child.name.startsWith('retry') ? 'retried' : child.name.split(' ')[0]
          expect([root?.traceId, root?.attributes['buildkite.test.name']]).toEqual([child.traceId, name])
          if (name === 'retried') expect(root.attributes['test.case.result.status']).toBe(child.name.endsWith('1') ? 'fail' : 'pass')
        }
        if (kind === 'custom') {
          const report = JSON.parse(fs.readFileSync(path.join(dir, 'environment.json')))
          expect(report.setup).toBe(true)
          expect(report.events.filter((name) => name === 'test_start')).toHaveLength(7)
          expect(report.events).toContain('run_finish')
        }
      } finally { fs.rmSync(dir, { recursive: true, force: true }) }
    }, 60000)
  }

  ;(tools ? test : test.skip)('type-checks reporter options strictly against the selected Jest types', async () => {
    const dir = fs.mkdtempSync(path.join(__dirname, '../examples/jest/otel-types-'))
    try {
      fs.writeFileSync(path.join(dir, 'config.ts'), `
        import type { Config } from 'jest'
        import type { Options } from 'buildkite-test-collector/jest/reporter'
        const options = { otelEnabled: true, token: 'token', tags: { count: 2, enabled: false }, url: 'https://example.test' } satisfies Options
        // @ts-expect-error The collector option is otelEnabled, not otelEnable.
        const misspelled = { otelEnable: true } satisfies Options
        export default { reporters: [['buildkite-test-collector/jest/reporter', options]], runtime: 'buildkite-test-collector/jest/runtime' } satisfies Config
      `)
      const jestPackage = require.resolve('jest/package.json', { paths: [path.dirname(dir)] })
      fs.writeFileSync(path.join(dir, 'tsconfig.json'), JSON.stringify({
        compilerOptions: { strict: true, noEmit: true, target: 'ES2022', module: 'CommonJS', esModuleInterop: true, types: [],
          paths: { jest: [path.join(path.dirname(jestPackage), require(jestPackage).types)] } }, files: ['config.ts'],
      }))
      await new Promise((resolve, reject) => {
        execFile(process.execPath, [tools.resolve('typescript/bin/tsc'), '-p', path.join(dir, 'tsconfig.json')],
          (error, stdout, stderr) => error ? reject(new Error(stdout + stderr)) : resolve())
      })
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  }, 30000)

  test('keeps beta.2 module-load stacks with only HTTP and undici', async () => {
    const root = fs.mkdtempSync(path.join(__dirname, '../examples/jest/otel-stack-'))
    try {
      fs.writeFileSync(path.join(root, 'helper.js'), "module.exports = new Error('helper error')")
      fs.writeFileSync(path.join(root, 'stack.js'), `
        const error = new Error('module-load error')
        const helper = require('./helper')
        test('module-load stack', () => {
          expect(error.stack).toContain('module-load error')
          expect(error.stack).not.toMatch(/buildkite-test-collector|test-collector-javascript[\\\\/]jest[\\\\/]/)
          expect(helper.stack).toContain('requireModuleOrMock')
          expect(helper.stack).not.toMatch(/JestOtelPackages|JestOtelContext|loader\\.<computed>/)
        })
      `)
      server = await startOtlpServer()
      const config = {
        rootDir: path.dirname(root), roots: [root], testMatch: [path.join(root, 'stack.js')],
        reporters: ['default', [require.resolve('../jest/reporter'), { otelEnabled: true }]],
        runtime: require.resolve('../jest/runtime'),
      }
      const result = await run(`jest --config ${JSON.stringify(JSON.stringify(config))} --runInBand --no-cache`, {
        ...baseEnv, OTEL_NODE_ENABLED_INSTRUMENTATIONS: 'http,undici', OTEL_NODE_DISABLED_INSTRUMENTATIONS: '',
        BUILDKITE_TESTS_OTLP_TOKEN: 'relay-token', BUILDKITE_ANALYTICS_OTLP_ENDPOINT: server.url,
      })
      if (result.code) throw new Error(result.stderr)
      expect(server.spans().filter((span) => span.name === 'test.execution')).toHaveLength(1)
    } finally { fs.rmSync(root, { recursive: true, force: true }) }
  }, 60000)

  // 24 tests across the child fixtures; again.js retries one test once.
  const CHILD_FIXTURE_ROOTS = 25
  const CLIENT = 3
  const SERVER = 2
  const SUITE_PROVIDER_WARNING = /OpenTelemetry child spans are not exported because the suite registers its own tracer provider; to get them, let the collector provide the provider under Jest\./
  const LATE_WARNING = /OpenTelemetry dropped 1 child span\(s\) \(still open when the worker exited: 1\); test\.execution results are unaffected\./

  // Runs the child span fixtures against a fresh receiver and indexes what
  // arrived. `ownRequests` are spans of the collector's own OTLP requests,
  // which must never be recorded, whoever's instrumentation sees them.
  const runChildren = async (mode, { args = '--runInBand', env = {}, respond, config = 'otel-children.config.js' } = {}) => {
    server = await startOtlpServer({ respond })
    const port = new URL(server.url).port
    const result = await run(`jest --config ${JSON.stringify(config)} ${args}`, {
      ...baseEnv,
      OTEL_CHILD_CASE: mode,
      BUILDKITE_TESTS_OTLP_TOKEN: 'relay-token',
      BUILDKITE_ANALYTICS_OTLP_ENDPOINT: server.url,
      ...env,
    })
    const spans = server.spans()
    const roots = spans.filter((s) => s.name === 'test.execution')
    const children = spans.filter((s) => s.name !== 'test.execution')
    const byId = new Map(spans.map((s) => [s.spanId, s]))
    const rootsNamed = (name) => roots.filter((s) => s.attributes['buildkite.test.name'] === name)
    const isOwnRequest = (span) => span.name.startsWith('POST') ||
      Object.values(span.attributes).some((value) => String(value) === port || String(value).includes(`:${port}/`))
    // The test span a child descends from, following parent links.
    const rootOf = (span) => {
      const visited = new Set()
      let current = span
      while (current && current.parentSpanId) {
        if (visited.has(current.spanId)) return null
        visited.add(current.spanId)
        current = byId.get(current.parentSpanId)
      }
      return current && current.name === 'test.execution' && current.traceId === span.traceId ? current : null
    }
    const childrenOf = (root, predicate = () => true) => children.filter((s) => rootOf(s) === root && predicate(s))
    const warnings = result.stderr.split('\n').filter((line) => line.includes('[buildkite-test-collector]'))
    return { result, port, roots, children, rootsNamed, childrenOf, rootOf, isOwnRequest, warnings }
  }

  const named = (name) => (span) => span.name === name
  const clientGet = (span) => span.name === 'GET' && span.kind === CLIENT

  ;(tools ? test : test.skip).each(['jest-environment-jsdom', '@happy-dom/jest-environment'])('keeps results and warns about unavailable contrib children under %s', async (environment) => {
    const config = { ...require('../examples/jest/otel-children.config'),
      rootDir: path.join(__dirname, '../examples/jest'), testEnvironment: tools.resolve(environment),
    }
    const outcome = await runChildren('managed', { args: 'packages.js --runInBand', config: JSON.stringify(config) })
    expect([outcome.result.code, outcome.roots.length]).toEqual([0, 2])
    const limited = jestMajor === 29 &&
      semver.gte(require('../util/otel/sdk').packageVersion('@opentelemetry/instrumentation-http'), '0.300.0')
    if (limited) {
      expect(outcome.warnings).toHaveLength(2)
      for (const name of ['express', 'graphql']) expect(outcome.warnings).toEqual(expect.arrayContaining([
        expect.stringMatching(new RegExp(`instrumentation ${name} could not patch .*Jest 29 \\+ jsdom/happy-dom; use Jest 30`)),
      ]))
    } else expect(outcome.warnings).toEqual([])
    const root = outcome.rootsNamed('express route I/O')[0]
    expect(outcome.childrenOf(root, clientGet)).toHaveLength(1)
    expect(outcome.childrenOf(root, span => span.attributes['express.type'] === 'request_handler')).toHaveLength(limited ? 0 : 1)
    const graphql = outcome.rootsNamed('graphql resolver I/O')[0]
    expect(outcome.childrenOf(graphql, named('graphql.resolve message'))).toHaveLength(limited ? 0 : 1)
    expect(outcome.result.stderr).not.toContain('TEST RESULTS MISSING')
  }, 60000)

  test('exports each test once when the collector runtime is extended again', async () => {
    const dir = fs.mkdtempSync(path.join(__dirname, '../examples/jest/otel-extended-'))
    try {
      const jestRuntime = require.resolve('jest-runtime', { paths: [require.resolve('jest', { paths: [path.dirname(dir)] })] })
      fs.mkdirSync(path.join(dir, 'node_modules'))
      fs.symlinkSync(path.dirname(path.dirname(jestRuntime)), path.join(dir, 'node_modules/jest-runtime'), 'dir')
      fs.writeFileSync(path.join(dir, 'runtime.js'), `const runtime = require(${JSON.stringify(require.resolve('../jest/runtime'))}); module.exports = runtime.extend(runtime)`)
      fs.writeFileSync(path.join(dir, 'cases.js'), "test('one', () => {}); test('two', () => {})")
      const config = {
        rootDir: path.dirname(dir), roots: [dir], testMatch: [path.join(dir, 'cases.js')],
        runtime: path.join(dir, 'runtime.js'),
        reporters: ['default', [require.resolve('../jest/reporter'), { otelEnabled: true }]],
      }
      const output = path.join(dir, 'records')
      const outcome = await runChildren('extended', {
        config: JSON.stringify(config),
        env: { BUILDKITE_TEST_ENGINE_UPLOAD_DEPENDENCIES: '1', BUILDKITE_TEST_ENGINE_DEPENDENCY_RECORD_DIR: output },
      })
      if (outcome.result.code) throw new Error(outcome.result.stderr)
      expect(outcome.result.code).toBe(0)
      expect(outcome.warnings).toEqual([])
      expect(outcome.roots.map((span) => span.attributes['buildkite.test.name']).sort()).toEqual(['one', 'two'])
      expect(fs.readdirSync(output)).toHaveLength(1)
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  }, 60000)

  test('does not call the suite\'s automocked API functions', async () => {
    const config = {
      ...require('../examples/jest/otel-children.config'),
      rootDir: path.join(__dirname, '../examples/jest'), setupFilesAfterEnv: [],
      testMatch: [path.join(__dirname, '../examples/jest/otel-children/automock/*.js')],
    }
    const outcome = await runChildren('automock', { config: JSON.stringify(config) })
    if (outcome.result.code) throw new Error(outcome.result.stderr)
    expect(outcome.roots.map(spanRecord)).toEqual([expect.objectContaining({ name: 'leaves API mocks alone', result: 'pass' })])
  }, 60000)

  test.each([
    ['all declared', {}, true],
    ['enabled list', { OTEL_NODE_ENABLED_INSTRUMENTATIONS: 'pg' }, true],
    ['disabled wins', { OTEL_NODE_ENABLED_INSTRUMENTATIONS: 'pg', OTEL_NODE_DISABLED_INSTRUMENTATIONS: 'pg' }, false],
  ])('discovers pg instrumentation with %s selection', async (_, env, enabled) => {
    const outcome = await runChildren('pg', { args: '--runInBand', env })
    expect([outcome.result.code, outcome.warnings, outcome.roots.length]).toEqual([0, [], 1])
    const root = outcome.rootsNamed('pg connect and query')[0]
    const spans = outcome.childrenOf(root, (span) => span.name.startsWith('pg.'))
    expect(spans.map((span) => span.name).sort()).toEqual(enabled ? ['pg.connect', 'pg.query:SELECT fixture'] : [])
    for (const span of spans) expect(span.parentSpanId).toBe(root.spanId)
  }, 60000)

  test('recovers HTTP and HTTPS instrumentation after interceptors restore built-ins', async () => {
    const outcome = await runChildren('interceptors')
    if (outcome.result.code) throw new Error(outcome.result.stderr)
    expect([outcome.warnings, outcome.roots.length]).toEqual([[], 2 * IO_ROOTS + 4])
    for (const name of ['requests before restoring nock', 'requests after restoring nock',
      'requests without restoring nock', 'requests with an earlier nock still active']) {
      const root = outcome.rootsNamed(name)[0]
      expect([name, outcome.childrenOf(root, clientGet).length]).toEqual([name, 3])
      expect(outcome.childrenOf(root, (span) => span.kind === SERVER)).toHaveLength(1)
    }
    for (const name of ['http I/O', 'undici I/O']) for (const root of outcome.rootsNamed(name)) {
      expect([name, outcome.childrenOf(root, clientGet).length]).toEqual([name, 1])
    }
    for (const child of outcome.children) expect(outcome.rootOf(child)).not.toBeNull()
  }, 60000)

  test('leaves Express unpatched when its instrumentation sees a mocked API', async () => {
    const outcome = await runChildren('mocked-api')
    if (outcome.result.code) throw new Error(outcome.result.stderr)
    expect(outcome.roots.map((root) => root.attributes['test.case.result.status'])).toEqual(['pass', 'pass'])
    expect(outcome.warnings).toEqual([
      expect.stringMatching(/OpenTelemetry package instrumentation skipped.*mocked.*test.execution export remains enabled/),
      expect.stringMatching(/OpenTelemetry package instrumentation skipped.*mocked.*test.execution export remains enabled/),
    ])
    expect(outcome.children.filter((span) => span.attributes['express.type'])).toEqual([])
  }, 60000)

  test('runs failing test bodies with a mapped API and resetMocks', async () => {
    const outcome = await runChildren('mapped-api')
    expect(outcome.result.code).toBe(1)
    expect(stripAnsi(outcome.result.stderr)).toContain('Expected: "failure"')
    expect(outcome.roots.map(spanRecord)).toEqual([expect.objectContaining({
      name: 'still fails with a mapped API and resetMocks', result: 'fail',
      failure_reason: expect.stringContaining('expect(received).toBe(expected)'),
    })])
    expect(outcome.roots[0].status.code).toBe(2)
    expect(outcome.result.stdout).not.toContain('Test Engine Sending:')
  }, 60000)

  test('does not expose the mutable test span to app code', async () => {
    const outcome = await runChildren('active-span')
    expect(outcome.result.code).toBe(0)
    expect(outcome.warnings).toEqual([])
    expect(outcome.roots).toHaveLength(1)
    const [root] = outcome.roots
    expect(root).toMatchObject({ name: 'test.execution', status: { code: 0 } })
    expect(root.attributes['test.case.result.status']).toBe('pass')
    expect(root.attributes['user.id']).toBeUndefined()
    expect(outcome.childrenOf(root, named('manual child'))).toEqual([
      expect.objectContaining({ traceId: root.traceId, parentSpanId: root.spanId }),
    ])
  }, 60000)

  test('preserves getter-only module exports', async () => {
    const outcome = await runChildren('getters')
    if (outcome.result.code) throw new Error(outcome.result.stderr)
    expect([outcome.warnings, outcome.roots.length]).toEqual([[], 1])
    const root = outcome.rootsNamed('requires getter-only exports')[0]
    expect(root.attributes['test.case.result.status']).toBe('pass')
    expect(outcome.childrenOf(root).map((span) => span.name)).toEqual(['getter work'])
  }, 60000)

  test('exports already-started children after teardown and counts children started too late', async () => {
    const outcome = await runChildren('late', { args: '--runInBand' })
    expect([outcome.result.code, outcome.roots.length]).toEqual([0, 2])
    expect(outcome.warnings.at(-1)).toMatch(/OpenTelemetry dropped 3 child span\(s\).*started after file teardown: 2.*still open when the worker exited: 1.*test\.execution results are unaffected\./)
    const first = outcome.rootsNamed('starts children for later')[0]
    const second = outcome.rootsNamed('ends the previous file child')[0]
    expect(outcome.childrenOf(first, named('ends-in-next-file'))).toEqual([
      expect.objectContaining({ parentSpanId: first.spanId, traceId: first.traceId }),
    ])
    expect(outcome.childrenOf(second, named('next-file-child'))).toHaveLength(1)
    expect(outcome.children.filter(named('never-ends'))).toEqual([])
    expect(outcome.children.filter((span) => ['before-next-file-activation', 'started-in-next-file'].includes(span.name))).toEqual([])
  }, 60000)

  test('instruments Jest aliases by resolved path, but not mapped package mocks', async () => {
    const outcome = await runChildren('aliases', { args: 'web.js --runInBand' })
    expect([outcome.result.code, outcome.warnings, outcome.roots.length]).toEqual([0, [], 1])
    const root = outcome.rootsNamed('mapped Express route')[0]
    const [client] = outcome.childrenOf(root, clientGet)
    const [serverSpan] = outcome.childrenOf(root, (s) => s.kind === SERVER && s.parentSpanId === client?.spanId)
    expect(outcome.childrenOf(root, (s) => s.attributes['express.type'] === 'request_handler'))
      .toEqual([expect.objectContaining({ name: 'request handler - /alias', parentSpanId: serverSpan.spanId })])
    expect(outcome.childrenOf(root, (s) => s.attributes['express.type'] === 'middleware')).toHaveLength(2)
    await server.close()
    server = null
    const mocked = await runChildren('aliases', { args: 'mock.js --runInBand', env: { OTEL_MAPPED_MOCK: '1' } })
    expect([mocked.result.code, mocked.warnings, mocked.roots.length, mocked.children]).toEqual([0, [], 1, []])
  }, 60000)

  // io.js alone has 7 tests, which pass.
  const IO_ROOTS = 7
  const expectAllResults = ({ result, roots }, count = CHILD_FIXTURE_ROOTS) => {
    expect(result.code).toBe(count === IO_ROOTS ? 0 : 1) // intentional failures in empty.js
    expect(result.stdout).not.toMatch(/Test Engine Sending:/)
    expect(result.stderr).not.toMatch(/TEST RESULTS MISSING/)
    expect(roots).toHaveLength(count)
    for (const root of roots) expect(root.parentSpanId).toBe('')
  }

  const expectStreams = () => {
    for (const request of server.requests) {
      expect(request.decodeError).toBeNull()
      expect(request.headers.authorization).toBe('Token token="relay-token"')
      for (const span of request.decoded.resourceSpans.flatMap((r) => r.scopeSpans.flatMap((s) => s.spans))) {
        expect(request.headers['buildkite-tests-span-stream']).toBe(span.name === 'test.execution' ? 'test' : 'child')
      }
    }
  }

  const childResources = () => server.requests
    .filter((r) => r.headers['buildkite-tests-span-stream'] === 'child')
    .flatMap((r) => r.decoded.resourceSpans.map((rs) => rs.resource))

  // Spans the preloaded provider wrote to OTEL_SUITE_SPANS_FILE.
  const readSpansFile = (file) => (fs.existsSync(file)
    ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
    : [])
  const spansFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'otel-suite-')), 'spans.jsonl')
  const ownClientRequests = (recorded, port) => recorded.filter((s) => s.kind === 2 /* SDK CLIENT */ &&
    Object.values(s.attributes).some((value) => String(value) === port || String(value).includes(`:${port}/`)))

  // Manual children each test is expected to have under its own test span.
  const expectManualChildren = ({ rootsNamed, childrenOf, children }, { instrumented = true } = {}) => {
    for (const [test, child] of [
      ['concurrent slow', 'concurrent-slow'], ['concurrent fast', 'concurrent-fast'],
      ['concurrent plain slow', 'concurrent-plain-slow-start'], ['concurrent plain slow', 'concurrent-plain-slow'],
      ['concurrent plain fast', 'concurrent-plain-fast'],
      ['callback body', 'callback-child'], ['fake timers', 'fake-timer-child'],
      ['generator body', 'generator-child'], ['failing body', 'failing-child'],
      ['after jest.resetModules', 'reset-modules-child'], ['in jest.isolateModules', 'isolated-modules-child'],
    ]) {
      expect([test, childrenOf(rootsNamed(test)[0], named(child))]).toEqual([test, [expect.anything()]])
    }
    // The file's own hooks and those of a setupFilesAfterEnv file, also in a
    // file that resets its modules before the collector sets up (again.js).
    for (const test of ['http I/O', 'undici I/O', 'callback body', 'http again']) {
      const hooks = test === 'http again' ? ['setup-file-before', 'setup-file-after'] : ['setup-child', 'teardown-child', 'setup-file-before', 'setup-file-after']
      for (const hook of hooks) {
        expect([test, hook, childrenOf(rootsNamed(test)[0], named(hook)).length]).toEqual([test, hook, 1])
      }
    }
    // One test span per attempt, each with the children of its own attempt.
    const attempts = rootsNamed('retried I/O')
    expect(attempts.map((root) => root.attributes['test.case.result.status']).sort()).toEqual(['fail', 'pass'])
    for (const root of attempts) {
      const attempt = root.attributes['test.case.result.status'] === 'fail' ? 1 : 2
      expect(childrenOf(root, (s) => s.name.startsWith('attempt-')).map((s) => s.name)).toEqual([`attempt-${attempt}`])
      expect(childrenOf(root, clientGet)).toHaveLength(instrumented ? 1 : 0)
    }
    // beforeAll spans start traces of their own.
    expect(children.filter(named('outside-test'))).toHaveLength(0)
  }

  // A request to the fixture app nests client GET > server GET > the
  // handler's manual span under the test that made it.
  const expectRequest = ({ rootsNamed, childrenOf }, test) => {
    const root = rootsNamed(test)[0]
    const clients = childrenOf(root, clientGet)
    const servers = childrenOf(root, (s) => s.kind === SERVER && s.parentSpanId === clients[0]?.spanId)
    const handlers = childrenOf(root, (s) => s.name === 'handle-request' && s.parentSpanId === servers[0]?.spanId)
    expect([test, clients.length, servers.length, handlers.length]).toEqual([test, 1, 1, 1])
  }

  test.each([
    ['in one process', '--runInBand'],
    ['in worker processes', '--maxWorkers=2 --no-cache'],
  ])('exports children under the test that ran them %s', async (_, args) => {
    // Batches of one export each span as it ends, so the collector's own
    // requests start inside running tests, with their instrumentation active.
    const outcome = await runChildren('managed', {
      args, env: { BUILDKITE_TESTS_OTEL_CHILD_SPAN_BATCH_SIZE: '1', BUILDKITE_TESTS_OTEL_TEST_SPAN_BATCH_SIZE: '1' },
    })
    const { roots, children, rootsNamed, childrenOf, rootOf, isOwnRequest, warnings } = outcome
    expectAllResults(outcome)
    expectStreams()
    // owner.js registers its own provider; again.js leaves a child open.
    expect(warnings.sort()).toEqual([expect.stringMatching(SUITE_PROVIDER_WARNING), expect.stringMatching(LATE_WARNING)])
    // Each patch is undone exactly once: shimmer complains about a second unwrap.
    expect(outcome.result.stderr).not.toMatch(/already been unwrapped/)

    for (const child of children) expect([child.name, rootOf(child) && roots.includes(rootOf(child))]).toEqual([child.name, true])
    expect(children.filter(isOwnRequest)).toEqual([])
    expectManualChildren(outcome)

    // Built-in modules stay patched across files: exactly one client span
    // per request, and the in-process server continues the test's trace.
    for (const test of ['http I/O', 'undici I/O', 'http again']) expectRequest(outcome, test)
    const [manual] = childrenOf(rootsNamed('http I/O')[0], named('manual-parent'))
    expect(childrenOf(rootsNamed('http I/O')[0], clientGet)[0].parentSpanId).toBe(manual.spanId)

    const expressRoot = rootsNamed('express route I/O')[0]
    const [expressServer] = childrenOf(expressRoot, (s) => s.kind === SERVER)
    expect(childrenOf(expressRoot, (s) => s.attributes['express.type'] === 'request_handler'))
      .toEqual([expect.objectContaining({ name: 'request handler - /route', parentSpanId: expressServer.spanId })])
    expect(childrenOf(rootsNamed('graphql resolver I/O')[0], named('graphql.resolve message'))).toHaveLength(1)
    for (const test of ['redis loaded with the file', 'redis loaded inside the test']) {
      expect([test, childrenOf(rootsNamed(test)[0], (s) => s.name.startsWith('redis-')).map((s) => s.name).sort()])
        .toEqual([test, ['redis-GET', 'redis-SET', 'redis-connect']])
    }

    // A file that owns its provider gets no forwarding and no instrumentation.
    expect(childrenOf(rootsNamed('own provider')[0])).toEqual([])
    expect(children.filter(named('owner-child'))).toEqual([])
    expect(children.filter(named('late-child'))).toEqual([])

    // Children carry the collector's resource, as test spans do.
    const testResource = server.requests.find((r) => r.headers['buildkite-tests-span-stream'] === 'test').decoded.resourceSpans[0].resource
    for (const resource of childResources()) expect(resource).toEqual(testResource)
  }, 60000)

  // Files that register, and reset, their own OpenTelemetry per test
  // (examples/jest/otel-children/suite). Batches of one export while tests
  // run, after the suite's resets.
  test('never blocks or replaces what a suite registers, and fills in what it resets', async () => {
    const outcome = await runChildren('suite', { env: { BUILDKITE_TESTS_OTEL_CHILD_SPAN_BATCH_SIZE: '1' } })
    const { result, roots, children, rootsNamed, childrenOf, isOwnRequest, warnings } = outcome
    if (result.code) throw new Error(result.stderr)
    // From the first test the suite's provider records.
    expect(warnings).toEqual([expect.stringMatching(SUITE_PROVIDER_WARNING)])
    expect(children.filter((s) => s.name.startsWith('own-'))).toEqual([])
    for (const test of ['reset first', 'reset second']) {
      const root = rootsNamed(test)[0]
      const [manual] = childrenOf(root, named(test.replace(' ', '-')))
      const [client] = childrenOf(root, (s) => clientGet(s) && s.parentSpanId === manual?.spanId)
      const [server] = childrenOf(root, (s) => s.kind === SERVER && s.parentSpanId === client?.spanId)
      expect([test, childrenOf(root, (s) => s.name === 'handle-request' && s.parentSpanId === server?.spanId).length]).toEqual([test, 1])
    }
    for (const child of ['reset-second-app', 'reset-second-manual', 'setup-file-before']) {
      expect([child, childrenOf(rootsNamed('reset second')[0], named(child)).length]).toEqual([child, 1])
    }
    expect(children.filter(isOwnRequest)).toEqual([])
    expect(roots.map((root) => root.attributes['test.case.result.status'])).toEqual(['pass', 'pass', 'pass', 'pass'])
  }, 60000)

  test('exports children from a tracer an ES module obtained before a reset in beforeAll', async () => {
    const outcome = await runChildren('esm', { env: { NODE_OPTIONS: '--experimental-vm-modules' } })
    expect([outcome.result.code, outcome.warnings, outcome.roots.length]).toEqual([0, [], 1])
    const root = outcome.rootsNamed('esm after reset')[0]
    expect(outcome.childrenOf(root, named('esm-child'))).toHaveLength(1)
    expect(outcome.childrenOf(root, clientGet)).toEqual([
      expect.objectContaining({ parentSpanId: root.spanId, traceId: root.traceId }),
      expect.objectContaining({ parentSpanId: root.spanId, traceId: root.traceId }),
    ])
  }, 60000)

  ;(semver.gte(jestVersion, '30.5.0') && semver.gte(process.versions.node, '24.9.0') ? test : test.skip)('exports children from synchronously required ES modules across resets and isolation', async () => {
    server = await startOtlpServer()
    const result = await spoolRun({ args: ['--runInBand'], env: { NODE_OPTIONS: '--experimental-vm-modules' },
      config: ({ dir }) => {
        fs.writeFileSync(path.join(dir, 'work.mjs'), `
          import { trace } from '@opentelemetry/api'
          const tracer = trace.getTracer('required-esm')
          export const work = name => tracer.startSpan(name).end()
        `)
        return { transform: {} }
      },
      body: `
        const early = require('./work.mjs')
        beforeAll(() => jest.resetModules())
        test('synchronous ESM children', () => {
          early.work('early-required-child')
          require('./work.mjs').work('reset-required-child')
          jest.isolateModules(() => require('./work.mjs').work('isolated-required-child'))
        })
      `,
    })
    expect(result.code).toBe(0)
    expect(result.stderr).not.toContain('[buildkite-test-collector]')
    const spans = server.spans()
    const [root] = spans.filter(span => span.name === 'test.execution')
    expect(root).toMatchObject({ attributes: { 'test.case.result.status': 'pass' } })
    expect(spans.filter(span => span.name !== 'test.execution').map(({ name, traceId, parentSpanId }) => ({ name, traceId, parentSpanId })))
      .toEqual(['early-required-child', 'reset-required-child', 'isolated-required-child'].map(name => ({ name, traceId: root.traceId, parentSpanId: root.spanId })))
  }, 30000)

  // A later project without the runtime sends no trace headers through the worker-wide
  // wrappers, including when a disabled instrumentation preloaded http.
  test('gates built-ins in a later project without the collector runtime', async () => {
    const prime = path.join(__dirname, '../examples/jest/otel-children/support/prime.js')
    const outcome = await runChildren('optout', {
      env: { BUILDKITE_ANALYTICS_TOKEN: 'xyz', NODE_OPTIONS: `--require ${JSON.stringify(prime)}` },
    })
    const { result, roots, children, rootsNamed, childrenOf } = outcome
    expect([result.code, result.stderr]).toEqual([0, expect.not.stringMatching(/opted-out request carries no trace headers|already been unwrapped/)])
    expect(roots.map((root) => root.attributes['buildkite.test.name'])).not.toContain('opted-out request carries no trace headers')
    expect(jsonUpload(result.stdout)).toBeNull()
    expect(result.stderr).toMatch(/TEST RESULTS MISSING:.*were not uploaded; set runtime/)
    expect(childrenOf(rootsNamed('http I/O')[0], clientGet)).toHaveLength(1)
    for (const child of children) expect(roots).toContain(outcome.rootOf(child))
  }, 60000)

  test('leaves OpenTelemetry configured outside the test sandbox alone, with one warning', async () => {
    const file = spansFile()
    const preload = path.join(__dirname, '../examples/jest/otel-children/support/preload.js')
    const outcome = await runChildren('preload', {
      args: '--maxWorkers=2 --no-cache',
      env: { OTEL_SUITE_SPANS_FILE: file, NODE_OPTIONS: `--require ${JSON.stringify(preload)}` },
    })
    expectAllResults(outcome)
    expect(outcome.warnings).toEqual([expect.stringMatching(SUITE_PROVIDER_WARNING)])
    expect(outcome.children).toEqual([])
    const recorded = readSpansFile(file)
    expect(recorded.some((s) => s.name === 'GET')).toBe(true)
    // The preloaded instrumentation never records the collector's requests.
    expect(ownClientRequests(recorded, outcome.port)).toEqual([])
  }, 60000)

  // As @opentelemetry/auto-instrumentations-node reads them: short names, the
  // enabled list first, then the disabled list.
  test.each([
    ['OTEL_NODE_ENABLED_INSTRUMENTATIONS', { OTEL_NODE_ENABLED_INSTRUMENTATIONS: 'undici' }, { 'http I/O': 0, 'undici I/O': 1 }],
    ['both variables', { OTEL_NODE_ENABLED_INSTRUMENTATIONS: ' http , undici', OTEL_NODE_DISABLED_INSTRUMENTATIONS: 'undici' }, { 'http I/O': 1, 'undici I/O': 0 }],
  ])('narrows the instrumentation with %s', async (_, env, clients) => {
    const outcome = await runChildren('managed', { args: 'io.js --runInBand', env })
    expectAllResults(outcome, IO_ROOTS)
    expect(outcome.warnings).toEqual([])
    for (const [test, count] of Object.entries(clients)) {
      expect([test, outcome.childrenOf(outcome.rootsNamed(test)[0], clientGet).length]).toEqual([test, count])
    }
    expect(outcome.childrenOf(outcome.rootsNamed('callback body')[0], named('callback-child'))).toHaveLength(1)
  }, 60000)

  // A project that can load the instrumentation only through
  // @opentelemetry/auto-instrumentations-node, as under pnpm, which keeps a
  // package's dependencies beside it rather than in the project's node_modules.
  const projectWithAutoInstrumentations = (packages) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'otel-auto-'))
    const auto = path.join(root, 'node_modules/@opentelemetry/auto-instrumentations-node')
    fs.mkdirSync(path.join(auto, 'node_modules/@opentelemetry'), { recursive: true })
    fs.writeFileSync(path.join(auto, 'package.json'), JSON.stringify({
      name: '@opentelemetry/auto-instrumentations-node', version: '0.0.0', main: 'index.js',
      dependencies: Object.fromEntries(Object.keys(packages).map((name) => [name, '*'])),
    }))
    fs.writeFileSync(path.join(auto, 'index.js'), '')
    for (const [name, source] of Object.entries(packages)) {
      const target = path.join(auto, 'node_modules', name)
      if (typeof source === 'string') {
        fs.symlinkSync(source, target)
      } else {
        // A stand-in for an instrumentation release from another SDK line.
        fs.mkdirSync(target)
        fs.writeFileSync(path.join(target, 'package.json'), JSON.stringify({ name, version: source.version, exports: './index.js' }))
        fs.writeFileSync(path.join(target, 'index.js'), `exports.${source.className} = class { constructor() { this.instrumentationVersion = '${source.version}' } }`)
      }
    }
    return root
  }
  // SDK 3-line packages export only their entry point, not package.json.
  const installed = (name) => {
    let directory = path.dirname(require.resolve(name, { paths: [path.join(__dirname, '../examples/jest')] }))
    while (!fs.existsSync(path.join(directory, 'package.json')) || JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8')).name !== name) directory = path.dirname(directory)
    return directory
  }

  test('enables later projects instrumentation once on the shared worker', async () => {
    const packages = {
      '@opentelemetry/instrumentation-http': installed('@opentelemetry/instrumentation-http'),
      '@opentelemetry/instrumentation-undici': installed('@opentelemetry/instrumentation-undici'),
    }
    const selections = [{}, packages, {},
      { '@opentelemetry/instrumentation-http': packages['@opentelemetry/instrumentation-http'] },
      { '@opentelemetry/instrumentation-undici': packages['@opentelemetry/instrumentation-undici'] },
      packages]
    const roots = selections.map(projectWithAutoInstrumentations)
    try {
      // Hoisted transitive packages do not opt either project into tracing,
      // before or after a project that explicitly selects instrumentation.
      for (const index of [0, 2]) for (const [name, source] of Object.entries(packages)) {
        fs.symlinkSync(source, path.join(roots[index], 'node_modules', name))
      }
      const fixtures = path.join(__dirname, '../examples/jest/otel-children')
      const config = path.join(roots[0], 'jest.config.json')
      fs.writeFileSync(config, JSON.stringify({
        reporters: ['default', [require.resolve('../jest/reporter'), { otelEnabled: true }]],
        testSequencer: path.join(fixtures, 'support/sequencer.js'),
        projects: roots.map((root, index) => ({
          rootDir: root, displayName: String(index), roots: [fixtures], testMatch: [path.join(fixtures, 'io.js')],
          runtime: require.resolve('../jest/runtime'),
          globals: { expectRequestTracing: {
            http: Boolean(selections[index]['@opentelemetry/instrumentation-http']),
            undici: Boolean(selections[index]['@opentelemetry/instrumentation-undici']),
          } },
        })),
      }))
      const outcome = await runChildren('projects', { config })
      if (outcome.result.code) throw new Error(outcome.result.stderr)
      expect([outcome.warnings, outcome.roots.length]).toEqual([[], 6 * IO_ROOTS])
      expect(outcome.result.stdout.split('\n').filter((line) => line.startsWith('OpenTelemetry instrumentations selected in this worker:'))).toEqual([
        'OpenTelemetry instrumentations selected in this worker: @opentelemetry/instrumentation-http, @opentelemetry/instrumentation-undici',
      ])
      for (const name of ['http I/O', 'undici I/O']) {
        expect(outcome.rootsNamed(name).map((root) => outcome.childrenOf(root, clientGet).length).sort()).toEqual([0, 0, 0, 1, 1, 1])
        // A fetch server can continue the test only when both undici (the
        // trace header) and http (the server span) are selected.
        const servers = name === 'http I/O' ? [0, 0, 0, 1, 1, 1] : [0, 0, 0, 0, 1, 1]
        expect(outcome.rootsNamed(name).map((root) => outcome.childrenOf(root, (span) => span.kind === SERVER).length).sort()).toEqual(servers)
      }
      for (const child of outcome.children) expect(outcome.rootOf(child)).not.toBeNull()
    } finally {
      for (const root of roots) fs.rmSync(root, { recursive: true, force: true })
    }
  }, 60000)

  test.each(['bundle', 'ancestor', 'undeclared'])('selects package instrumentation from %s dependencies', async (layout) => {
    const root = projectWithAutoInstrumentations({ '@opentelemetry/instrumentation-pg': installed('@opentelemetry/instrumentation-pg') })
    try {
      const project = path.join(root, 'tests')
      fs.mkdirSync(project)
      if (layout !== 'bundle') {
        fs.rmSync(path.join(root, 'node_modules/@opentelemetry/auto-instrumentations-node'), { recursive: true })
        fs.symlinkSync(installed('@opentelemetry/instrumentation-pg'), path.join(root, 'node_modules/@opentelemetry/instrumentation-pg'))
        fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({
          devDependencies: layout === 'ancestor' ? { '@opentelemetry/instrumentation-pg': '*' } : {},
        }))
      }
      const outcome = await runChildren('pg', { args: '--runInBand', env: { OTEL_PROJECT_ROOT: project } })
      expect([outcome.result.code, outcome.warnings, outcome.roots.length]).toEqual([0, [], 1])
      const testRoot = outcome.rootsNamed('pg connect and query')[0]
      expect(outcome.childrenOf(testRoot, (span) => span.name.startsWith('pg.')).map((span) => span.name).sort())
        .toEqual(layout === 'undeclared' ? [] : ['pg.connect', 'pg.query:SELECT fixture'])
    } finally { fs.rmSync(root, { recursive: true, force: true }) }
  }, 60000)

  test.each([
    ['records http and fetch with the installed SDK line', {
      '@opentelemetry/instrumentation-http': installed('@opentelemetry/instrumentation-http'),
      '@opentelemetry/instrumentation-undici': installed('@opentelemetry/instrumentation-undici'),
    }],
    ['skips another SDK line with one warning', {
      '@opentelemetry/instrumentation-http': { version: '0.57.0', className: 'HttpInstrumentation' },
      '@opentelemetry/instrumentation-undici': { version: '0.10.0', className: 'UndiciInstrumentation' },
      '@opentelemetry/instrumentation-express': { version: '0.47.0', className: 'ExpressInstrumentation' },
      '@opentelemetry/instrumentation': { version: '0.57.0' },
    }],
  ])('with only @opentelemetry/auto-instrumentations-node installed, %s', async (_, packages) => {
    const root = projectWithAutoInstrumentations(packages)
    try {
      const outcome = await runChildren('managed', { args: 'io.js --maxWorkers=2 --no-cache', env: { OTEL_PROJECT_ROOT: root } })
      expectAllResults(outcome, IO_ROOTS)
      expect(outcome.childrenOf(outcome.rootsNamed('callback body')[0], named('callback-child'))).toHaveLength(1)
      if (typeof packages['@opentelemetry/instrumentation-http'] === 'string') {
        expect(outcome.warnings).toEqual([])
        for (const test of ['http I/O', 'undici I/O']) expectRequest(outcome, test)
      } else {
        expect(outcome.warnings).toEqual([expect.stringMatching(
          /OpenTelemetry instrumentation skipped: @opentelemetry\/instrumentation-http .*0\.57\.0.*@opentelemetry\/instrumentation-undici .*0\.10\.0.*@opentelemetry\/instrumentation-express \(Error: unsupported SDK line \(0\.57\.0\)\).*SDK 2\.x or 3\.x line.*test\.execution export remains enabled\./,
        )])
        expect(outcome.children.filter((s) => s.name === 'GET')).toEqual([])
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  }, 60000)

  test('warns before constructing SDK 3 instrumentation against API 1.9, retaining test and manual spans', async () => {
    const root = projectWithAutoInstrumentations({
      '@opentelemetry/instrumentation-http': { version: '0.301.0', className: 'HttpInstrumentation' },
      '@opentelemetry/instrumentation': { version: '0.301.0' },
      '@opentelemetry/api': { version: '1.9.0' },
    })
    try {
      const outcome = await runChildren('managed', { args: 'io.js --runInBand', env: { OTEL_PROJECT_ROOT: root } })
      expectAllResults(outcome, IO_ROOTS)
      expect(outcome.warnings).toEqual([expect.stringMatching(/SDK 3 line.*needs @opentelemetry\/api 1\.10\+, not 1\.9\.0.*test.execution export remains enabled/)])
      expect(outcome.childrenOf(outcome.rootsNamed('callback body')[0], named('callback-child'))).toHaveLength(1)
      expect(outcome.children.filter(clientGet)).toHaveLength(0)
    } finally { fs.rmSync(root, { recursive: true, force: true }) }
  }, 60000)

  test('overflows the bounded child queue without displacing test results or tracing its own exports', async () => {
    server = await startOtlpServer()
    const port = new URL(server.url).port
    // io.js and again.js each overflow the queue with 100 children.
    const result = await run('jest --config otel-children.config.js io.js again.js --runInBand', {
      ...baseEnv, OTEL_CHILD_CASE: 'flood',
      // Batches of one export from inside the tests that end the spans.
      BUILDKITE_TESTS_OTEL_CHILD_SPAN_QUEUE_SIZE: '2', BUILDKITE_TESTS_OTEL_CHILD_SPAN_BATCH_SIZE: '1',
      BUILDKITE_TESTS_OTEL_TEST_SPAN_BATCH_SIZE: '1',
      BUILDKITE_TESTS_OTLP_TOKEN: 'relay-token', BUILDKITE_ANALYTICS_OTLP_ENDPOINT: server.url,
    })
    expect(result.code).toBe(0)
    expect(result.stdout).not.toMatch(/Test Engine Sending:/)
    const spans = server.spans()
    expect(spans.filter((s) => s.name === 'test.execution')).toHaveLength(16) // io.js and again.js
    // Cap drops across files are folded into one parent run total.
    const warnings = result.stderr.split('\n').filter((line) => line.includes('[buildkite-test-collector]'))
    const capped = warnings.filter((warning) => warning.includes('per-file cap 2'))
    expect(capped).toHaveLength(1)
    expect(capped[0]).toContain('in total')
    const drops = Number(capped[0].match(/dropped (\d+)/)[1])
    expect(drops).toBeGreaterThanOrEqual(196)
    expect(spans.filter((s) => s.name !== 'test.execution').length).toBeLessThanOrEqual(4)
    const own = spans.filter((s) => s.name.startsWith('POST') || Object.values(s.attributes).some((value) => String(value) === port))
    expect(own).toEqual([])
  }, 60000)

  test('stops child uploads after HTTP 403 while test results keep flowing', async () => {
    const outcome = await runChildren('managed', {
      env: { BUILDKITE_TESTS_OTEL_CHILD_SPAN_BATCH_SIZE: '1' },
      respond: (index, headers) => (headers['buildkite-tests-span-stream'] === 'child' ? 403 : 200),
    })
    expect(outcome.result.code).toBe(1)
    expect(outcome.roots).toHaveLength(CHILD_FIXTURE_ROOTS)
    expect(jsonUpload(outcome.result.stdout)).toBeNull()
    const childRequests = server.requests.filter((r) => r.headers['buildkite-tests-span-stream'] === 'child')
    expect(childRequests.length).toBeGreaterThan(0)
    expect(childRequests.length).toBeLessThanOrEqual(4)
    expect(childRequests.every((r) => r.status === 403)).toBe(true)
    expect(outcome.warnings.filter((warning) => warning.includes('HTTP 403'))).toEqual([
      expect.stringMatching(/OpenTelemetry dropped \d+ child span\(s\) in total \(HTTP 403; child uploads stopped for this run\)/),
    ])
    expect(outcome.warnings.some((warning) => warning.includes('TEST RESULTS MISSING'))).toBe(false)
  }, 60000)

  describe('with a relay token and a receiver that fails the first request', () => {
    let flakyServer
    let result
    beforeAll(async () => {
      flakyServer = await startOtlpServer({ respond: (index) => (index === 0 ? 503 : 200) })
      result = await run('jest --config otel.config.js', {
        ...baseEnv,
        BUILDKITE_PROGRAM_STATUS: 'true',
        BUILDKITE_TESTS_OTLP_TOKEN: 'relay-token',
        BUILDKITE_ANALYTICS_OTLP_ENDPOINT: flakyServer.url,
      })
    }, 30000)
    afterAll(() => flakyServer.close())

    test('marks each failed attempt once, including tests that pass on retry', () => {
      const failures = result.stderr.split('\n').filter(line => line.includes('\x1b]7501;'))
      expect(failures).toHaveLength(7)
      expect(failures.filter(line => line.includes('passes on the second'))).toHaveLength(2)
    })

    test('exports every test as a root test.execution span and uploads no JSON', () => {
      expect(result.code).toBe(1)
      expect(result.stdout).not.toMatch(/Test Engine Sending:/)
      expect(result.stderr).not.toMatch(/\[buildkite-test-collector\]/)

      const spans = flakyServer.spans()
      const unique = new Map(spans.map((span) => [span.spanId, span]))
      expect(unique.size).toBe(EXPECTED_SPANS)

      for (const span of unique.values()) {
        expect(span.name).toBe('test.execution')
        expect(span.parentSpanId).toBe('')
        expect(span.attributes).not.toHaveProperty(['buildkite.execution.via'])
        expect(span.attributes['buildkite.test.name']).not.toBe('')
        expect(span.attributes['buildkite.run_key']).toBe('otel-e2e-run')
        expect(['pass', 'fail', 'skipped']).toContain(span.attributes['test.case.result.status'])
        expect(span.startTimeUnixNano > 0n).toBe(true)
        expect(span.endTimeUnixNano >= span.startTimeUnixNano).toBe(true)
        expect(span.attributes['buildkite.tag.hello']).toBe('jest')
        expect(span.attributes['buildkite.tag.ci.worker.id']).toBe('agent-e2e')
        expect(span.attributes['buildkite.test.framework.name']).toBe('jest')
        expect(span.links).toEqual([expect.objectContaining({ traceId: '0af7651916cd43dd8448eb211c80319c' })])
      }
      const withLine = [...unique.values()].filter((span) => span.attributeTypes['code.line.number'] === 'int')
      expect(withLine).toHaveLength(EXPECTED_SPANS - 1)
      const [withoutLine] = [...unique.values()].filter((span) => !('code.line.number' in span.attributes))
      expect(withoutLine.attributes['buildkite.test.name']).toBe('throws a non-error value')
    })

    test('labels every request, including the retried one, with the run key and stream', () => {
      expect(flakyServer.requests.length).toBeGreaterThanOrEqual(2)
      expect(flakyServer.requests[0].status).toBe(503)
      for (const request of flakyServer.requests) {
        expect(request.headers).toMatchObject({
          authorization: 'Token token="relay-token"',
          'buildkite-tests-run-key': 'otel-e2e-run',
          'buildkite-tests-span-stream': 'test',
          'content-type': 'application/x-protobuf',
          'content-encoding': 'gzip',
        })
        expect(request.decodeError).toBeNull()
      }
    })

    test('derives the same identity and results as the JSON path', async () => {
      const json = await run('jest --config otel-off.config.js', { ...baseEnv, BUILDKITE_ANALYTICS_TOKEN: 'xyz' })
      const jsonRecords = jsonUpload(json.stdout)
      expect(jsonRecords).toHaveLength(EXPECTED_JSON_RESULTS)
      expect(json.code).toBe(result.code)

      const spanRecords = [...new Map(flakyServer.spans().map((span) => [span.spanId, span])).values()].map(spanRecord)
      expect(new Set(spanRecords.map(identity))).toEqual(new Set(jsonRecords.map(identity)))

      const RESULTS = { passed: 'pass', failed: 'fail', pending: 'skipped', skipped: 'skipped' }
      const retriedNames = ['passes on the second attempt', 'passes on the second describe attempt']
      for (const name of retriedNames) {
        expect(spanRecords.filter((record) => record.name === name).map((record) => record.result).sort()).toEqual(['fail', 'pass'])
      }
      const finalAttempts = spanRecords.filter((record) => !(retriedNames.includes(record.name) && record.result === 'fail'))
      expect(sortedBy(finalAttempts, identity)).toEqual(sortedBy(jsonRecords.map((record) => ({
        scope: record.scope,
        name: record.name,
        location: record.location,
        file_name: record.file_name,
        result: RESULTS[record.result],
        failure_reason: record.failure_reason,
      })), identity))
    }, 30000)
  })

  test.each([
    ['workers', '--maxWorkers=2'],
    ['workers with forceExit', '--maxWorkers=2 --forceExit'],
    ['in band', '--runInBand'],
    ['in band with forceExit', '--runInBand --forceExit'],
  ])('matches the final JSON result for a late rejection %s without extending its duration', async (_, flags) => {
    server = await startOtlpServer()
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jest-late-errors-'))
    const outputFile = path.join(dir, 'results.json')
    const selection = `--testMatch '**/otel-late-errors/*.test.js' '**/passed.test.js' --no-cache --cacheDirectory ${dir} --json --outputFile ${outputFile} ${flags}`
    const env = { ...baseEnv, BUILDKITE_ANALYTICS_TOKEN: 'xyz', BUILDKITE_ANALYTICS_BASE_URL: 'http://127.0.0.1:1', BUILDKITE_ANALYTICS_OTLP_ENDPOINT: server.url }
    try {
      const json = await run(`jest --config otel-off.config.js ${selection}`, env)
      const jsonRecords = jsonUpload(json.stdout)
      const jsonResult = JSON.parse(fs.readFileSync(outputFile, 'utf8'))
      const otel = await run(`jest --config otel.config.js ${selection}`, env)
      const otelResult = JSON.parse(fs.readFileSync(outputFile, 'utf8'))
      expect(json.code).toBe(1)
      expect(otel.code).toBe(json.code)
      expect(jsonRecords).toHaveLength(2)
      expect(otel.stdout).not.toMatch(/Test Engine Sending:/)
      expect(otel.stderr).not.toMatch(/\[buildkite-test-collector\]/)
      expect(otelResult.numTotalTests).toBe(2)
      expect(otelResult.numFailedTests).toBe(semver.gte(jestVersion, '30.5.0') ? 1 : 0)
      const assertions = (result) => sortedBy(result.testResults.flatMap((file) => file.assertionResults).map(({ title, status, failureMessages }) => ({ title, status, failureMessages })), (test) => test.title)
      expect(assertions(otelResult)).toEqual(assertions(jsonResult))

      const spans = server.spans()
      expect(spans).toHaveLength(2)
      const late = spans.filter((span) => span.attributes['buildkite.test.name'] === 'rejects after test_done during afterAll')
      expect(late).toHaveLength(1)
      const [span] = late
      const record = jsonRecords.find((record) => record.name === 'rejects after test_done during afterAll')
      expect(record.result).toBe(semver.gte(jestVersion, '30.5.0') ? 'failed' : 'passed')
      expect(spanRecord(span)).toEqual({
        scope: record.scope, name: record.name, location: record.location, file_name: record.file_name,
        result: record.result === 'failed' ? 'fail' : 'pass', failure_reason: record.failure_reason,
      })
      expect(span.status.code).toBe(record.result === 'failed' ? 2 : 0)
      expect(span.events).toEqual(record.result === 'failed' ? [{
        name: 'exception', attributes: { 'exception.message': record.failure_expanded[0].expanded.join('\n') },
      }] : [])
      const afterAllStarted = Number(otel.stdout.match(/afterAll started at (\d+)/)[1])
      expect(span.endTimeUnixNano <= BigInt(afterAllStarted) * 1000000n).toBe(true)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }, 30000)

  test('ignores OTEL_* exporter, sampler and span-limit configuration', async () => {
    server = await startOtlpServer()
    const result = await run('jest --config otel.config.js', {
      ...baseEnv,
      BUILDKITE_TESTS_OTLP_TOKEN: 'relay-token',
      BUILDKITE_ANALYTICS_OTLP_ENDPOINT: server.url,
      OTEL_EXPORTER_OTLP_HEADERS: 'authorization=garbage,x-env-only=1',
      OTEL_EXPORTER_OTLP_TRACES_HEADERS: 'authorization=garbage2,x-env-traces=1',
      OTEL_EXPORTER_OTLP_TRACES_PROTOCOL: 'http/json',
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:9/v1/traces',
      OTEL_TRACES_SAMPLER: 'always_off',
      OTEL_SPAN_ATTRIBUTE_COUNT_LIMIT: '2',
      OTEL_SPAN_LINK_COUNT_LIMIT: '0',
    })

    expect(result.code).toBe(1)
    expect(server.spans()).toHaveLength(EXPECTED_SPANS)
    for (const request of server.requests) {
      expect(request.headers.authorization).toBe('Token token="relay-token"')
      expect(request.headers['content-type']).toBe('application/x-protobuf')
      expect(request.headers).not.toHaveProperty('x-env-only')
      expect(request.headers).not.toHaveProperty('x-env-traces')
    }
    for (const span of server.spans()) {
      expect(span.droppedAttributesCount).toBe(0)
      expect(span.attributes['buildkite.tag.hello']).toBe('jest')
      expect(span.links).toEqual([expect.objectContaining({ traceId: '0af7651916cd43dd8448eb211c80319c' })])
    }
  }, 30000)

  test('warns and uploads nothing when otelEnabled is set but no token is available', async () => {
    server = await startOtlpServer()
    const result = await run('jest --config otel.config.js', { ...baseEnv, BUILDKITE_ANALYTICS_OTLP_ENDPOINT: server.url })

    expect(result.code).toBe(1)
    expect(result.stderr).toMatch(/results were not uploaded: set BUILDKITE_TESTS_OTLP_TOKEN/)
    expect(result.stderr.split('\n').filter((line) => line.includes('[buildkite-test-collector]'))).toHaveLength(1)
    expect(jsonUpload(result.stdout)).toBeNull()
    expect(server.requests).toHaveLength(0)
  }, 30000)

  test('warns and uploads nothing when the run key is invalid', async () => {
    server = await startOtlpServer()
    const result = await run('jest --config otel.config.js', {
      ...baseEnv,
      BUILDKITE_ANALYTICS_TOKEN: 'xyz',
      BUILDKITE_ANALYTICS_KEY: 'has a space',
      BUILDKITE_ANALYTICS_OTLP_ENDPOINT: server.url,
    })

    expect(result.code).toBe(1)
    expect(result.stderr).toMatch(/OpenTelemetry span export disabled: run key 'has a space' is invalid/)
    expect(result.stderr).toMatch(/results were not uploaded/)
    expect(jsonUpload(result.stdout)).toBeNull()
    expect(server.requests).toHaveLength(0)
  }, 30000)

  test('warns and uploads nothing for files without the collector runtime', async () => {
    server = await startOtlpServer()
    const config = { ...require('../examples/jest/otel.config'), rootDir: path.join(__dirname, '../examples/jest'), runtime: undefined }
    const result = await run(`jest --config ${JSON.stringify(JSON.stringify(config))}`, {
      ...baseEnv,
      BUILDKITE_TESTS_OTLP_TOKEN: 'relay-token',
      BUILDKITE_ANALYTICS_TOKEN: 'xyz',
      BUILDKITE_ANALYTICS_OTLP_ENDPOINT: server.url,
    })

    expect(result.code).toBe(1)
    expect(result.stderr).toMatch(/TEST RESULTS MISSING:.*set runtime to 'buildkite-test-collector\/jest\/runtime'.*no JSON fallback/)
    expect(result.stderr).toContain('no runtime: 4 file(s), 14 test(s)')
    expect(result.stderr).not.toContain('drain deadline')
    expect(jsonUpload(result.stdout)).toBeNull()
    expect(server.requests).toHaveLength(0)
  }, 30000)

  test('says results will not be uploaded when the fallback has no JSON token', async () => {
    server = await startOtlpServer()
    const config = { ...require('../examples/jest/otel.config'), rootDir: path.join(__dirname, '../examples/jest'), runtime: undefined }
    const result = await run(`jest --config ${JSON.stringify(JSON.stringify(config))}`, {
      ...baseEnv,
      BUILDKITE_TESTS_OTLP_TOKEN: 'relay-token',
      BUILDKITE_ANALYTICS_OTLP_ENDPOINT: server.url,
    })

    expect(result.code).toBe(1)
    expect(result.stderr).toMatch(/were not uploaded; set runtime.*no JSON fallback/)
    expect(result.stderr).not.toMatch(/as JSON/)
    expect(jsonUpload(result.stdout)).toBeNull()
    expect(server.requests).toHaveLength(0)
  }, 30000)

  describe('with files that choose their environment through @jest-environment', () => {
    for (const name of ['jest-environment-jsdom', '@happy-dom/jest-environment']) {
      ;(tools ? test : test.skip)(`keeps tracing a node docblock overriding ${name} with the runtime`, async () => {
        server = await startOtlpServer()
        const config = { ...require('../examples/jest/otel-docblock.config'), rootDir: path.join(__dirname, '../examples/jest'),
          runtime: require.resolve('../jest/runtime'), testEnvironment: tools.resolve(name) }
        const result = await run(`jest --config ${JSON.stringify(JSON.stringify(config))} --runInBand`, {
          ...baseEnv, BUILDKITE_TESTS_OTLP_TOKEN: 'relay-token', BUILDKITE_ANALYTICS_OTLP_ENDPOINT: server.url,
        })
        expect([result.code, jsonUpload(result.stdout)]).toEqual([0, null])
        expect(result.stderr).not.toContain('[buildkite-test-collector]')
        const roots = server.spans().filter((span) => span.name === 'test.execution')
        expect(roots).toHaveLength(2)
        const root = roots.find((span) => span.attributes['buildkite.test.name'] === 'runs under the node environment')
        const children = server.spans().filter((span) => span.name !== 'test.execution')
        expect(children.map((span) => [span.name, span.traceId, span.parentSpanId])).toEqual([['docblock child', root.traceId, root.spanId]])
      }, 30000)
    }
  })

  test('warns TEST RESULTS MISSING and keeps a passing exit code when the endpoint is unreachable', async () => {
    const closed = await startOtlpServer()
    await closed.close()
    const result = await run('jest --config otel.config.js passed.test.js', {
      ...baseEnv,
      BUILDKITE_TESTS_OTLP_TOKEN: 'relay-token',
      BUILDKITE_ANALYTICS_TOKEN: 'xyz',
      BUILDKITE_ANALYTICS_OTLP_ENDPOINT: closed.url,
    })

    expect(result.code).toBe(0)
    expect(result.stdout).not.toMatch(/Test Engine Sending:/)
    expect(result.stderr).toMatch(/TEST RESULTS MISSING: 1 test\.execution span\(s\), 0 child span\(s\) were not acknowledged \(ECONNREFUSED\)/)
  }, 90000)

  test('sends no spans for the tests --testNamePattern filtered out', async () => {
    server = await startOtlpServer()
    const result = await run('jest --config otel.config.js example.test.js --testNamePattern "equal 42"', {
      ...baseEnv,
      BUILDKITE_TESTS_OTLP_TOKEN: 'relay-token',
      BUILDKITE_ANALYTICS_TOKEN: 'xyz',
      BUILDKITE_ANALYTICS_OTLP_ENDPOINT: server.url,
    })

    expect(result.code).toBe(1)
    expect(server.spans().map(spanRecord).map(({ scope, name, result }) => [scope, name, result])).toEqual([['sum', '40 + 1 equal 42', 'fail']])
    expect(result.stderr).not.toMatch(/TEST RESULTS MISSING/)
  }, 30000)

  test('accounts for every span when the endpoint refuses connections for longer than the flush budget', async () => {
    const closed = await startOtlpServer()
    await closed.close()
    const cacheDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'jest-cache-'))
    // Workers finish all files locally; the parent must account for the full
    // run when its one 10 s drain budget expires. A scheduled stock retry can
    // keep Node alive for up to a further 10 s (Retry-After may exceed 5 s).
    const result = await run(`jest --config otel-many-files.config.js --maxWorkers=2 --cacheDirectory ${cacheDirectory}`, {
      ...baseEnv,
      BUILDKITE_TESTS_OTLP_TOKEN: 'relay-token',
      BUILDKITE_ANALYTICS_TOKEN: 'xyz',
      BUILDKITE_ANALYTICS_OTLP_ENDPOINT: closed.url,
    })
    fs.rmSync(cacheDirectory, { recursive: true, force: true })

    const total = (pattern) => [...result.stderr.matchAll(pattern)].reduce((sum, match) => sum + Number(match[1]), 0)
    const dropped = total(/TEST RESULTS MISSING: (\d+) test\.execution span\(s\), 0 child span\(s\) were not acknowledged/g)
    expect(result.code).toBe(0)
    expect(result.stdout).not.toMatch(/Test Engine Sending:/)
    expect(dropped).toBe(30)
  }, 90000)

  test('does not load the OpenTelemetry SDK when otelEnabled is off', async () => {
    const script = [
      'const Reporter = require("buildkite-test-collector/jest/reporter")',
      'new Reporter({ rootDir: process.cwd() }, { tags: {} })',
      'console.log(JSON.stringify(Object.keys(require.cache).filter((key) => key.includes("@opentelemetry"))))',
    ].join('; ')
    const stdout = await new Promise((resolve, reject) => {
      const cwd = path.join(__dirname, '../examples/jest')
      execFile(process.execPath, ['-e', script], { cwd, env: { ...process.env, ...baseEnv, BUILDKITE_ANALYTICS_TOKEN: 'xyz' } }, (error, out) => (error ? reject(error) : resolve(out)))
    })

    expect(JSON.parse(stdout.trim())).toEqual([])
  })
})
