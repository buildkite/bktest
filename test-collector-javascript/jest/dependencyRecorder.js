const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { performance } = require('node:perf_hooks')
const { fileURLToPath } = require('node:url')
const { promisify } = require('node:util')

const { mkdirSync, writeFileSync } = fs
let warned = false

function warnOnce(error) {
  if (warned) {
    return
  }
  warned = true
  process.emitWarning(`Jest dependency recorder: ${error?.message ?? 'recording failed'}`)
}

function pathArgument(value) {
  if (typeof value === 'string') {
    return value
  }
  if (Buffer.isBuffer(value)) {
    return value.toString()
  }
  if (value?.protocol === 'file:') {
    return fileURLToPath(value.href)
  }
}

function instrument(original, observe) {
  const { wrapped } = {
    wrapped(...args) {
      observe(...args)
      return Reflect.apply(original, this, args)
    },
  }
  const descriptors = Object.getOwnPropertyDescriptors(original)
  const custom = descriptors[promisify.custom]
  if (typeof custom?.value === 'function') {
    custom.value = custom.value === original ? wrapped : instrument(custom.value, observe)
  }
  if (typeof descriptors.native?.value === 'function') {
    descriptors.native.value = instrument(descriptors.native.value, observe)
  }
  return Object.defineProperties(wrapped, descriptors)
}

function facade(original, methods, properties = {}) {
  const descriptors = Object.getOwnPropertyDescriptors(original)
  for (const [name, observe] of Object.entries(methods)) {
    if (typeof descriptors[name]?.value === 'function') {
      descriptors[name].value = instrument(descriptors[name].value, observe)
    }
  }
  return Object.defineProperties({}, { ...descriptors, ...properties })
}

// Jest shares its resolver across files. Give this suite its own module IDs so
// even a cached jest.mock factory goes through resolution before replacing a module.
function trackResolution(runtime, record, recordMock) {
  const owner = runtime._resolution || runtime
  const key = runtime._resolution ? 'resolver' : '_resolver'
  const original = owner[key]
  const resolver = Object.create(original)
  resolver._moduleIDCache = new Map()
  for (const method of ['getMockModule', 'getMockModuleAsync']) {
    resolver[method] = instrument(original[method], recordMock)
  }
  // Mapped factories can stop at resolveStubModuleName without calling resolveModule.
  for (const method of ['resolveStubModuleName', 'resolveModuleFromDirIfExists']) {
    const mapped = method === 'resolveStubModuleName'
    const capture = (from, name, result) => {
      // null means no mapper matched; undefined means the mapped lookup threw.
      if (!mapped || result !== null) record(from, name, result, mapped)
    }
    resolver[method] = (from, name, options) => {
      let result
      try { return result = original[method](from, name, options) }
      finally { capture(from, name, result) }
    }
    const asyncMethod = `${method}Async`
    if (original[asyncMethod]) {
      resolver[asyncMethod] = async (from, name, options) => {
        let result
        try { return result = await original[asyncMethod](from, name, options) }
        finally { capture(from, name, result) }
      }
    }
  }
  owner[key] = resolver
}

// Keep earlier search locations, but let one glob cover all extensions,
// including a file without an extension that would win over a directory.
function candidates(directory, name, resolved, { rootDir, directories, read, addGlob }) {
  const probe = (base) => {
    // The resolved file already gets a sibling glob at teardown.
    if (resolved === base || (resolved && resolved === base + path.extname(resolved))) return true
    addGlob(base, '{,.*,/package.json,/index,/index.*}')
    if (!resolved?.startsWith(base + path.sep)) return false
    read(path.join(base, 'package.json'))
    return resolved === path.join(base, 'index' + path.extname(resolved))
  }
  if (name.startsWith('.') || path.isAbsolute(name)) {
    return probe(path.resolve(directory, name))
  }
  for (const dir of directories(directory)) {
    if (path.basename(dir) === 'node_modules') {
      const prefix = path.isAbsolute(dir) ? dir : `${path.sep}node_modules`
      if (resolved?.includes(prefix + path.sep)) return true
      continue
    }
    let parent = directory
    while (true) {
      if (probe(path.resolve(parent, dir, name))) return true
      if (path.isAbsolute(dir) || parent === rootDir || parent === path.dirname(parent)) break
      parent = path.dirname(parent)
    }
  }
}

module.exports = (runtime, config, testPath, globalConfig, jestVersion) => {
  const { rootDir } = config
  let recorderMs = performance.now()
  let incompleteReason = null
  const recordingError = error => {
    incompleteReason = 'recorder_error'
    warnOnce(error)
  }
  const output = path.resolve(
    rootDir,
    process.env.BUILDKITE_TEST_ENGINE_DEPENDENCY_RECORD_DIR ?? 'tmp/jest-depmap/records',
  )
  const files = new Set()
  const globs = new Set()
  const dirs = new Set()
  const generated = new Set()
  const generatedDirs = [output]
  const isInput = file => path.isAbsolute(file) && !generatedDirs.some(dir => file === dir || file.startsWith(dir + path.sep))
  const installed = file => file.split(path.sep).includes('node_modules')
  for (const file of [
    config.runtime, config.testRunner,
    config.testEnvironment, config.resolver, config.snapshotResolver,
    config.globalSetup, config.globalTeardown,
    globalConfig?.globalSetup, globalConfig?.globalTeardown,
    ...(config.transform ?? []).map(([, file]) => file),
  ]) {
    if (file && isInput(file) && !installed(file)) files.add(file)
  }
  const add = (file, target) => {
    if (!isInput(file)) return
    // Keep explicit lookups for missing package files, but not installed contents.
    if (installed(file) && (target !== files || fs.existsSync(file))) return
    target.add(file)
  }
  // Escape literal names like [slug] before appending bktest glob syntax.
  const literal = name => name.split(path.sep).join('/').replace(/[\\*?\[\]{}~]/g, '\\$&')
  const addGlob = (base, suffix) => {
    // An explicit relative import can probe inside node_modules.
    if (!isInput(base)) return
    globs.add(literal(base) + suffix)
  }
  const observe =
    (fn) =>
    (...args) => {
      if (runtime._buildkiteChildren?.loadingCollector) return
      const start = performance.now()
      try {
        fn(...args)
      } catch (error) {
        recordingError(error)
      } finally {
        recorderMs += performance.now() - start
      }
    }
  const fromArgument = (value, action) => {
    const input = pathArgument(value)
    if (input !== undefined) {
      action(path.resolve(input))
    }
  }
  const read = value => fromArgument(value, name => {
    if (!generated.has(name)) add(name, files)
  })
  // A write can fail or append to an existing input. Only exclude new outputs.
  const write = value => fromArgument(value, name => {
    if (!fs.existsSync(name)) generated.add(name)
  })
  // Only the returned path belongs to this test, not the caller's prefix.
  const createdDir = observe(value => fromArgument(value, name => generatedDirs.push(name)))
  const open = (value, flags) => {
    const writing =
      typeof flags === 'number'
        ? flags & (fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_APPEND)
        : typeof flags === 'string' && /[wa]/.test(flags)
    if (writing) {
      write(value)
    } else {
      read(value)
    }
  }
  const list = (value, options) => {
    fromArgument(value, (name) => add(name, dirs))
    if (options?.recursive) {
      incompleteReason ??= 'recursive_directory_read'
    }
  }
  const glob = (patterns, options) => {
    const cwd = pathArgument(options?.cwd) ?? process.cwd()
    for (const pattern of [patterns].flat()) {
      if (typeof pattern !== 'string') {
        continue
      }
      const parts = pattern.split('/')
      const firstPattern = parts.findIndex((part) => /[*?[\]{}()!+@]/.test(part))
      const baseEnd = firstPattern === -1 ? parts.length - 1 : firstPattern
      const base = path.resolve(cwd, parts.slice(0, baseEnd).join('/') || (pattern.startsWith('/') ? '/' : '.'))
      addGlob(base, '/' + parts.slice(baseEnd).join('/'))
      add(base, dirs)
      // Node does not expose the directories traversed by a recursive glob.
      if (parts.length - baseEnd > 1 || parts.includes('**')) {
        incompleteReason ??= 'recursive_glob'
      }
    }
  }
  const markWorker = observe(() => {
    incompleteReason ??= 'worker_thread'
  })
  const copy = (source, destination) => {
    read(source)
    write(destination)
  }
  const byName = (methods, observePath, ...names) => {
    const wrapped = observe(observePath)
    for (const name of names) {
      methods[name] = methods[`${name}Sync`] = wrapped
    }
  }
  const fsMethods = {}
  byName(fsMethods, read, 'access', 'exists', 'lstat', 'readFile', 'readlink', 'realpath', 'stat', 'statfs', 'createReadStream')
  byName(fsMethods, write, 'appendFile', 'createWriteStream', 'mkdir', 'writeFile')
  byName(fsMethods, copy, 'copyFile', 'cp')
  byName(fsMethods, open, 'open')
  byName(fsMethods, list, 'opendir', 'readdir')
  byName(fsMethods, glob, 'glob')
  const childMethods = {}
  byName(childMethods, () => { incompleteReason ??= 'child_process' }, 'exec', 'execFile', 'fork', 'spawn')

  const builtins = new Map()
  const core = runtime.coreModule || runtime
  const method = runtime.coreModule ? 'require' : '_requireCoreModule'
  const requireCore = core[method].bind(core)
  core[method] = (specifier, ...args) => {
    const name = specifier.startsWith('node:') ? specifier.slice(5) : specifier
    if (name === 'worker_threads') markWorker()
    if (name !== 'fs' && name !== 'fs/promises' && name !== 'child_process') {
      return requireCore(specifier, ...args)
    }
    if (!builtins.has(name)) {
      const original = requireCore(specifier, ...args)
      const start = performance.now()
      try {
        if (name === 'child_process') {
          builtins.set(name, facade(original, childMethods))
        } else {
          const promises = builtins.get('fs/promises') ?? facade(original.promises ?? original, fsMethods)
          builtins.set('fs/promises', promises)
          if (name === 'fs') {
            const descriptor = Object.getOwnPropertyDescriptor(original, 'promises')
            const sandbox = facade(original, fsMethods, { promises: { ...descriptor, get: () => promises } })
            sandbox.mkdtempSync = (...args) => {
              const dir = original.mkdtempSync(...args)
              createdDir(dir)
              return dir
            }
            builtins.set(name, sandbox)
          }
        }
      } catch (error) {
        recordingError(error)
        builtins.set(name, original)
      } finally {
        recorderMs += performance.now() - start
      }
    }
    return builtins.get(name)
  }

  const sources = new Set()
  const source = observe((file) => sources.add(file))
  // Jest 30 can serve a suite import from the collector's earlier resolution.
  const cjs = runtime._resolution?.cjsCache
  if (cjs) {
    const get = cjs.get.bind(cjs)
    cjs.get = key => {
      const file = get(key)
      if (file) source(file)
      return file
    }
  }
  // Observe sources before resetModules or teardown can clear either cache.
  for (const cache of [
    runtime.fileCache?.buffers ?? runtime._cacheFSBuffer,
    runtime.fileCache?.strings ?? runtime._cacheFS,
  ]) {
    const set = cache.set.bind(cache)
    cache.set = (file, value) => {
      source(file)
      return set(file, value)
    }
  }
  const directories = [...config.moduleDirectories, ...(config.modulePaths || [])]
  const search = {
    rootDir,
    read,
    addGlob,
    // Jest 29 tries every module directory at each ancestor before moving up.
    directories: jestVersion.startsWith('29.')
      ? from => runtime._resolver.getModulePaths(from).concat(config.modulePaths || [])
      : () => directories,
  }
  const mappers = config.moduleNameMapper.map(([pattern, targets]) => [new RegExp(pattern), [targets].flat()])
  const lookups = new Set()
  trackResolution(
    runtime,
    observe((from, name, resolved, mapped) => {
      if (resolved) sources.add(resolved)
      if (from.includes(`${path.sep}node_modules${path.sep}`)) return
      const directory = mapped ? path.dirname(from) : from
      const key = `${directory}\0${name}\0${resolved}`
      if (lookups.has(key)) return
      lookups.add(key)
      if (!mapped) return candidates(directory, name, resolved, search)
      for (const [pattern, targets] of mappers) {
        const match = name.match(pattern)
        if (!match) continue
        for (const target of targets) {
          const request = target.replace(/\$(\d+)/g, (_, i) => match[i] || '')
          if (candidates(directory, request, resolved, search)) break
        }
        break
      }
    }),
    observe((from, name) => {
      if (!name || name.startsWith('.') || path.isAbsolute(name)) return
      // Jest indexes named mocks under any root by name or name/index.
      const mock = literal(name.replace(/^node:/, ''))
      for (const root of config.roots) addGlob(root, `/**/__mocks__/${mock}{.*,/index.*}`)
    }),
  )

  recorderMs = performance.now() - recorderMs
  return observe(() => {
    const start = performance.now()
    // Jest reads snapshots outside the sandbox fs hooks, even on filtered runs.
    const snapshot = runtime._environment.global[Symbol.for('$$jest-matchers-object')]?.state.snapshotState
    const snapshotPath = snapshot?.snapshotPath ?? snapshot?._snapshotPath
    if (snapshotPath) read(snapshotPath)
    else incompleteReason ??= 'recorder_error'
    for (const file of sources) {
      if (!isInput(file) || installed(file)) continue
      files.add(file)
      const { dir, name } = path.parse(file)
      addGlob(path.join(dir, name), '{,.*}')
      addGlob(path.join(dir, '__mocks__', name), '{,.*}')
    }
    mkdirSync(output, { recursive: true })
    const filename = path.join(output, `${process.pid}-${randomUUID()}.json`)
    const record = {
      version: 1,
      test_runner: 'jest',
      test_runner_version: jestVersion,
      runtime_version: process.versions.node,
      recorder_version: '3',
      test_file: testPath,
      partial_run: Boolean(globalConfig?.testNamePattern),
      globs: [...globs].sort(),
      files: [...files].sort(),
      dirs: [...dirs].sort(),
      incomplete_reason: incompleteReason,
      recorder_ms: recorderMs + performance.now() - start,
    }
    writeFileSync(filename, JSON.stringify(record))
  })
}
