const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const { isBuiltin } = require('node:module')
const net = require('node:net')
const path = require('node:path')
const { performance } = require('node:perf_hooks')
const { fileURLToPath } = require('node:url')
const { promisify } = require('node:util')

const { mkdirSync, writeFileSync } = fs
const inside = (file, dir) => file === dir || file.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep)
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
      Reflect.apply(observe, this, args)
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

function openFlags(flags = 'r') {
  if (typeof flags !== 'string') {
    const { O_CREAT, O_EXCL, O_TRUNC, O_WRONLY } = fs.constants
    return { creates: flags & O_CREAT, exclusive: flags & O_EXCL, truncates: flags & O_TRUNC, reads: !(flags & O_WRONLY) }
  }
  return { creates: /[wa]/.test(flags), exclusive: /x/.test(flags), truncates: /w/.test(flags), reads: /[r+]/.test(flags) }
}

const realPath = name => {
  try { return fs.realpathSync.native(name) } catch { return undefined }
}
const isDirectory = name => Boolean(fs.statSync(name, { throwIfNoEntry: false })?.isDirectory())
const isFile = name => {
  try { return fs.statSync(name).isFile() } catch { return false } // Any option's string can get here.
}

const strings = value => {
  if (typeof value === 'string') return [value]
  return value && typeof value === 'object' ? Object.values(value).flatMap(strings) : []
}

// Jest gives every test file in a process the same net module and the same
// pooled connections, so watch the sockets themselves.
const network = { sockets: new Set(), servers: new Set() }
const shared = { watched: false, onForeignConnection: undefined, onStream: undefined }

function isOwnServer(server, { host, path, port }) {
  if (!server.listening) return false
  const address = server.address()
  if (path) return address === path
  return address.port === Number(port) && (typeof host !== 'string' || /^(localhost$|127\.|::1?$|0\.0\.0\.0$)/.test(host))
}

function watchNetwork(onForeignConnection, onStream) {
  if (!shared.watched) {
    shared.watched = true
    // A test can compare fs.ReadStream with a stream's constructor, so don't replace the class.
    const { prototype } = fs.ReadStream
    prototype._construct = instrument(prototype._construct, function () { shared.onStream?.(this.path) })
    net.Server.prototype.listen = instrument(net.Server.prototype.listen, function () {
      network.servers.add(this)
    })
    net.Socket.prototype.connect = instrument(net.Socket.prototype.connect, function (target, host) {
      const options = Array.isArray(target) ? target[0]
        : typeof target === 'object' ? target
        : Number.isNaN(Number(target)) ? { path: target } : { port: target, host }
      if (options?.buildkiteTestCollector) return
      network.sockets.add(this)
      try {
        if ([...network.servers].some(server => isOwnServer(server, options))) return
      } catch {} // A test can replace address().
      shared.onForeignConnection?.()
    })
  }
  network.servers.clear()
  Object.assign(shared, { onForeignConnection, onStream })
  for (const socket of network.sockets) if (socket.destroyed) network.sockets.delete(socket)
  const reused = [...network.sockets].map(socket => [socket, socket.bytesWritten])
  return () => {
    shared.onForeignConnection = shared.onStream = undefined
    if (reused.some(([socket, bytesWritten]) => socket.bytesWritten !== bytesWritten)) onForeignConnection()
  }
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
  const missing = new Set()
  const modules = new Set()
  const generated = new Set()
  const generatedDirs = [output]
  const isInput = file => path.isAbsolute(file) && !generatedDirs.some(dir => inside(file, dir))
  // A lockfile covers the packages installed for this project, but not a
  // node_modules folder checked in below it, such as a fixture's.
  const installed = file => {
    // Generators such as Prisma write their output beside the packages.
    if (/[\\/]node_modules[\\/]\.(?!pnpm|yarn|store|bun)/.test(file)) return false
    const parts = file.split(path.sep)
    if (parts.includes('.pnpm') || parts.includes('.yarn')) return true
    const index = parts.indexOf('node_modules')
    return index !== -1 && inside(rootDir, parts.slice(0, index).join(path.sep))
  }
  const add = (file, target) => {
    if (!isInput(file)) return
    if (installed(file)) {
      if (!fs.existsSync(file)) {
        // Keep explicit lookups for missing package files.
        if (target !== files) return
      } else {
        // Workspace packages are links to source directories.
        file = fs.realpathSync(file)
        if (installed(file)) return
      }
    }
    if (target.has(file)) return
    if (generated.has(file) || !fs.existsSync(file)) missing.add(file)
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
    if (input === undefined) return
    // Below a link, ".." leads to the parent of its target, unlike in path.resolve.
    if (/[^.\\/].*[\\/]\.\.([\\/]|$)/.test(input)) {
      const parent = input.replace(/([\\/]\.\.)[\\/][^\\/]*$/, '$1')
      if (realPath(parent) !== realPath(path.resolve(parent))) incompleteReason ??= 'unreadable_dependency'
    }
    action(path.resolve(input))
  }
  const isGenerated = name => generated.has(name) && fs.existsSync(name)
  const read = value => fromArgument(value, name => {
    if (!isGenerated(name)) add(name, files)
  })
  // A write can fail or append to an existing input. Only exclude new outputs.
  const write = (value, appends) => fromArgument(value, name => {
    if (inside(path.dirname(name), rootDir)) read(path.dirname(name))
    if (!appends && !fs.existsSync(name)) generated.add(name)
  })
  const mkdir = (value, options) => {
    if (!options?.recursive) {
      read(value)
      write(value)
      return
    }
    fromArgument(value, name => {
      // Fails when a file has the name of one of the directories.
      for (let dir = name; dir !== rootDir && inside(dir, rootDir); dir = path.dirname(dir)) addGlob(dir, '')
      for (let dir = name; !fs.existsSync(dir) && !generated.has(dir); dir = path.dirname(dir)) generated.add(dir)
    })
  }
  // Only the returned path belongs to this test, not the caller's prefix.
  const createdDir = observe(value => fromArgument(value, name => generatedDirs.push(name)))
  const open = (value, flags) => {
    const { creates, exclusive, truncates, reads } = openFlags(flags ?? undefined)
    if (!creates || exclusive || (reads && !truncates)) read(value)
    // A later read can see what an appended file held before.
    if (creates) write(value, !exclusive && !truncates)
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
  const copy = (source, destination, options) => {
    read(source)
    fromArgument(source, name => {
      if (isInput(name) && !isGenerated(name) && isDirectory(name)) incompleteReason ??= 'recursive_directory_read'
    })
    const { COPYFILE_EXCL } = fs.constants
    if (options & COPYFILE_EXCL || options?.mode & COPYFILE_EXCL || options?.force === false) read(destination)
    write(destination)
  }
  const link = (source, destination) => copy(source, destination, fs.constants.COPYFILE_EXCL)
  const symlink = (target, name) => {
    const [from, to] = [target, name].map(pathArgument)
    if (from !== undefined && to !== undefined) link(path.resolve(path.dirname(to), from), to)
  }
  const byName = (methods, observePath, ...names) => {
    const wrapped = observe(observePath)
    for (const name of names) {
      methods[name] = methods[`${name}Sync`] = wrapped
    }
  }
  const fsMethods = {}
  byName(
    fsMethods, read, 'access', 'chmod', 'exists', 'lstat', 'openAsBlob', 'readFile', 'readlink', 'realpath',
    'stat', 'statfs', 'truncate', 'unlink', 'utimes', 'watch', 'watchFile', 'createReadStream',
  )
  byName(fsMethods, (value, data, options) => open(value, options?.flag ?? 'w'), 'writeFile')
  byName(fsMethods, (value, data, options) => open(value, options?.flag ?? 'a'), 'appendFile')
  byName(fsMethods, (value, options) => open(value, options?.flags ?? 'w'), 'createWriteStream')
  byName(fsMethods, mkdir, 'mkdir')
  byName(fsMethods, (value, options) => { if (!options?.force) read(value) }, 'rm')
  byName(fsMethods, copy, 'copyFile', 'cp')
  byName(fsMethods, (source, destination) => copy(source, destination), 'rename')
  byName(fsMethods, link, 'link')
  byName(fsMethods, symlink, 'symlink')
  byName(fsMethods, open, 'open')
  byName(fsMethods, list, 'opendir', 'readdir', 'rmdir')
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
    if (name === 'cluster') incompleteReason ??= 'child_process'
    // SQLite and WASI open files without going through fs.
    if (name === 'sqlite' || name === 'wasi') incompleteReason ??= 'native_module'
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

  const sandboxProcess = runtime._environment.global.process
  // Newer Jest 30 releases already keep these modules in the sandbox.
  if (sandboxProcess?.getBuiltinModule && sandboxProcess.getBuiltinModule === process.getBuiltinModule) {
    sandboxProcess.getBuiltinModule = id => isBuiltin(id) ? core[method](id, true) : undefined
  }
  if (sandboxProcess?.loadEnvFile) {
    sandboxProcess.loadEnvFile = instrument(sandboxProcess.loadEnvFile, observe((file = '.env') => read(file)))
  }
  const stopWatching = watchNetwork(() => { incompleteReason ??= 'network' }, observe(read))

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

  // ts-jest type-checks against files that the test never loads.
  const usesTypeInformation = () => config.transform.some(([pattern, file, options]) => {
    const tsJest = /[\\/](ts-jest|jest-preset-angular)[\\/]/
    if (tsJest.test(file)) {
      const { isolatedModules } = { ...config.globals['ts-jest'], ...options }
      if (isolatedModules === true) return false
    } else if (!require.cache[file]?.children.some(child => tsJest.test(child.filename))) {
      return false
    }
    return [...sources].some(source => !installed(source) && new RegExp(pattern).test(source))
  })
  // Jest loads these with Node's own require, or in its parent process.
  const addOutsideModules = () => {
    const named = [
      config.runtime, config.runner, config.testRunner, config.testEnvironment, config.testEnvironmentOptions,
      config.resolver, config.snapshotResolver, config.dependencyExtractor, config.haste,
      config.globalSetup, config.globalTeardown, globalConfig?.globalSetup, globalConfig?.globalTeardown,
      globalConfig?.reporters, globalConfig?.testSequencer, globalConfig?.testResultsProcessor, globalConfig?.filter,
      fs.readFileSync(testPath, 'utf8').match(/@jest-environment\s+(\S+)/)?.[1],
      // Transform options can name more files, such as a tsconfig.
      config.transform, config.globals['ts-jest'],
    ]
    for (const option of strings(named)) {
      const file = path.resolve(rootDir, option.replace('<rootDir>', rootDir))
      if (!isInput(file) || installed(file) || !isFile(file)) continue
      add(file, files)
      modules.add(file)
    }
    for (const file of Object.keys(require.cache)) {
      if (!isInput(file) || installed(file)) continue
      sources.add(file)
      modules.add(file)
    }
    for (const extension of ['js', 'cjs', 'mjs', 'json', 'ts', 'cts', 'mts']) read(path.join(config.cwd, `babel.config.${extension}`))
  }
  // Module type, Babel options and entry points come from the nearest package.json.
  // The shared inputs include it for the working directory and its parents.
  const addManifests = (dir, walked) => {
    for (let shared = false; !shared && !walked.has(dir); dir = path.dirname(dir)) {
      walked.add(dir)
      shared = inside(config.cwd, dir)
      const manifest = path.join(dir, 'package.json')
      if (!shared) {
        read(manifest)
        // A package added here would take precedence over installed packages.
        const packages = path.join(dir, 'node_modules')
        if (!isDirectory(packages)) read(packages)
        else for (const scope of ['', ...fs.readdirSync(packages).filter(name => name.startsWith('@'))]) add(path.join(packages, scope), dirs)
      }
      let main
      try { ({ main } = JSON.parse(fs.readFileSync(manifest, 'utf8'))) } catch { continue }
      if (typeof main === 'string') addGlob(path.resolve(dir, main), '{,.*,/package.json,/index,/index.*}')
    }
  }

  recorderMs = performance.now() - recorderMs
  return observe(() => {
    const start = performance.now()
    // Jest reads snapshots outside the sandbox fs hooks, even on filtered runs.
    const snapshot = runtime._environment.global[Symbol.for('$$jest-matchers-object')]?.state.snapshotState
    const snapshotPath = snapshot?.snapshotPath ?? snapshot?._snapshotPath
    if (snapshotPath) read(snapshotPath)
    else incompleteReason ??= 'recorder_error'
    stopWatching()
    if ([...sources].some(file => file.endsWith('.node'))) incompleteReason ??= 'native_module'
    if (usesTypeInformation()) incompleteReason ??= 'ts_jest_types'
    addOutsideModules()
    const walked = new Set()
    for (const file of sources) {
      if (!isInput(file) || installed(file)) continue
      add(file, files)
      const { dir, name } = path.parse(file)
      addGlob(path.join(dir, name), '{,.*}')
      if (name === 'index') addGlob(dir, '{,.*}')
      addGlob(path.join(dir, '__mocks__', name), '{,.*}')
      addManifests(dir, walked)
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
      config_id: config.id,
      root_dir: rootDir,
      projects: (globalConfig?.projects ?? []).map(project => typeof project === 'string' ? project : ''),
      partial_run: Boolean(globalConfig?.testNamePattern),
      globs: [...globs].sort(),
      files: [...files].sort(),
      dirs: [...dirs].sort(),
      missing: [...missing].sort(),
      modules: [...modules].sort(),
      incomplete_reason: incompleteReason,
      recorder_ms: recorderMs + performance.now() - start,
    }
    writeFileSync(filename, JSON.stringify(record))
  })
}
