const path = require('path')
const { createRequire } = require('module')
const { describeError } = require('../util/otel/warn')

// Prefer the running jest-runner's dependencies, including under Plug'n'Play.
const { BaseRuntime, load } = (() => {
  const candidates = [module.parent?.filename, path.join(process.cwd(), 'package.json'), __filename].filter(Boolean)
  for (const from of candidates) {
    try {
      const load = createRequire(from)
      const mod = load('jest-runtime')
      return { BaseRuntime: mod.default || mod, load }
    } catch {
      // try the next location
    }
  }
  throw new Error("buildkite-test-collector/jest/runtime requires 'jest-runtime' to be installed")
})()

// Only the runtime can reach Jest's sandbox module registry.
const extend = (Base) => class BuildkiteTestEngineRuntime extends Base {
  constructor(config, environment, ...rest) {
    super(config, environment, ...rest)
    const [, , , , testPath, globalConfig] = rest
    if (process.env.BUILDKITE_TEST_ENGINE_RECORD_DEPENDENCIES === '1' && !this._buildkiteRecord) {
      try {
        this._buildkiteRecord = require('./dependencyRecorder')(this, config, testPath, globalConfig, load('jest-runtime/package.json').version)
      } catch (error) {
        process.emitWarning(`Jest dependency recorder: ${describeError(error)}`)
      }
    }
    if (environment?._buildkite) return
    require('./otelEnvironment').attach(environment, { globalConfig, projectConfig: config }, { testPath })
    this._buildkiteChildren = environment?._buildkite?.children
    if (!this._buildkiteChildren) return
    this._buildkiteChildren.attachRuntime(this)
    // API 1.10 has a separate native ESM singleton.
    const esm = this.esmLoader || this
    if (typeof esm.loadEsmModule === 'function' && typeof esm.linkAndEvaluateModule === 'function') {
      const apis = new Set()
      const load = esm.loadEsmModule.bind(esm), evaluate = esm.linkAndEvaluateModule.bind(esm)
      esm.loadEsmModule = async (modulePath, ...args) => {
        const module = await load(modulePath, ...args)
        if (/[\\/]@opentelemetry[\\/]api[\\/]/.test(modulePath)) apis.add(module)
        return module
      }
      const bindApis = () => {
        // Changes to Jest internals must not fail the test file.
        try {
          // The sync loader bypasses loadEsmModule for static dependencies.
          for (const [modulePath, api] of esm.registries?.getActiveEsmRegistry() || []) {
            if (/[\\/]@opentelemetry[\\/]api[\\/]/.test(modulePath)) apis.add(api)
          }
          for (const api of apis) {
            if (api.status === 'evaluated' && typeof api.namespace.ProxyTracerProvider === 'function') this._buildkiteChildren.loadedApi(api.namespace)
          }
        } catch (error) {
          this._buildkiteChildren.warnOnce('esm-api', `OpenTelemetry could not find @opentelemetry/api imported by native ES modules in this Jest version (${describeError(error)}); their child spans may be missing; test.execution export remains enabled.`)
        }
      }
      esm.linkAndEvaluateModule = async (...args) => {
        const module = await evaluate(...args)
        bindApis()
        return module
      }
      // require(esm) completes its graph without either async loader method.
      if (typeof esm.requireEsmModule === 'function') {
        const requireEsm = esm.requireEsmModule.bind(esm)
        esm.requireEsmModule = (...args) => {
          const exports = requireEsm(...args)
          bindApis()
          return exports
        }
      }
    }
    if (!this._buildkiteChildren.packages.names.size) return
    // Newer Jest 30 releases moved the CJS loader off the runtime.
    const loader = this.cjsLoader || this
    const method = this.cjsLoader ? 'loadModule' : '_loadModule'
    if (typeof loader[method] !== 'function') {
      this._buildkiteChildren.warnOnce('loader', 'OpenTelemetry package instrumentation skipped: this Jest version has no supported module loader; test.execution export remains enabled.')
      return
    }
    const original = loader[method].bind(loader)
    loader[method] = (...args) => {
      const [localModule, , , modulePath, options] = args
      let originalExports
      const load = () => {
        original(...args)
        return originalExports = localModule.exports
      }
      if (options?.isInternalModule) return load()
      // Preserve unchanged exports: getter-only modules can return a fresh
      // object each time and cannot accept an assignment.
      const patchedExports = this._buildkiteChildren.load(modulePath, load)
      if (patchedExports !== originalExports) localModule.exports = patchedExports
    }
  }

  teardown() {
    try {
      return super.teardown()
    } finally {
      // Nested runtime extensions share one recorder for this test file.
      const record = this._buildkiteRecord
      this._buildkiteRecord = undefined
      record?.()
    }
  }

  // resetModules creates API copies; ESM imports arrive as resolved paths.
  requireModuleOrMock(from, moduleName) {
    const exports = super.requireModuleOrMock(from, moduleName)
    if (/^@opentelemetry\/api$|[\\/]@opentelemetry[\\/]api[\\/]/.test(moduleName)) this._buildkiteChildren?.loadedApi(exports)
    return exports
  }
}

module.exports = extend(BaseRuntime)
module.exports.extend = extend
