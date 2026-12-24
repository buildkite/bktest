const { spawnSync } = require('child_process')
const { createRequire } = require('module')
const fs = require('fs')
const os = require('os')
const path = require('path')

const example = path.join(__dirname, '../examples/jest')
const jestBin = require.resolve('jest/bin/jest', { paths: [example] })
const jestRequire = createRequire(jestBin)
const version = require(require.resolve('jest/package.json', { paths: [example] })).version

test('records sandbox inputs separately for each Jest file, including cached and mocked resolutions', () => {
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jest-dependencies-')))
  const cwd = path.join(repo, 'project')
  const full = name => path.resolve(cwd, name)
  const glob = name => full(name).split(path.sep).join('/')
  const lookup = name => glob(`${name}{,.*,/package.json,/index,/index.*}`)
  const output = path.join(cwd, 'records')
  const config = {
    rootDir: cwd,
    runtime: '<rootDir>/runtime.js',
    testRunner: '<rootDir>/test-runner.js',
    testEnvironment: '<rootDir>/environment.js',
    globalTeardown: '<rootDir>/global-teardown.js',
    resolver: '<rootDir>/resolver.js',
    snapshotResolver: '<rootDir>/snapshot-resolver.js',
    setupFiles: ['<rootDir>/setup.js'],
    moduleNameMapper: { '^alias$': '<rootDir>/mapped', '^local/(.*)$': ['./first/$1', './second/$1'] },
    moduleDirectories: ['node_modules', 'lib', '<rootDir>/first', '<rootDir>/second'],
    transform: {
      '\\.js$': ['<rootDir>/transform.js', { marker: true }],
      '\\.ts$': '<rootDir>/node_modules/local-transform',
    },
  }
  const run = (enabled, ...args) => {
    const rootConfig = {
      rootDir: cwd, globalSetup: '<rootDir>/../root-setup.js', reporters: ['default', '<rootDir>/reporter.js'], projects: [config],
    }
    const result = spawnSync(process.execPath, [jestBin, '--runInBand', '--config', JSON.stringify(rootConfig), ...args], {
      cwd, encoding: 'utf8', env: {
        ...process.env, BUILDKITE_TEST_COLLECTOR_OTEL_SETTINGS: undefined,
        NODE_PATH: [path.dirname(path.dirname(jestRequire.resolve('jest-runtime/package.json'))), process.env.NODE_PATH]
          .filter(Boolean).join(path.delimiter),
        BUILDKITE_TEST_ENGINE_UPLOAD_DEPENDENCIES: enabled,
        BUILDKITE_TEST_ENGINE_DEPENDENCY_RECORD_DIR: 'records',
      },
    })
    if (result.status !== 0) throw result.error || new Error(result.stderr)
    return result.stderr
  }
  const records = () => fs.readdirSync(output).map(file => JSON.parse(fs.readFileSync(path.join(output, file))))
  try {
    const fixtures = {
      'runtime.js': `module.exports = require(${JSON.stringify(require.resolve('../jest/runtime'))})`,
      'test-runner.js': `module.exports = require(${JSON.stringify(jestRequire.resolve('jest-circus/runner'))})`,
      'environment.js': `module.exports = require(${JSON.stringify(require.resolve('jest-environment-node'))}).TestEnvironment`,
      'node_modules/local-transform/index.js': 'exports.process = code => ({ code })',
      '../root-setup.js': `module.exports = () => new Promise(resolve => {
        global.server = require('http').createServer((_, response) => response.end('shared'))
        global.server.listen(0, '127.0.0.1', () => {
          process.env.SHARED_SERVER = 'http://127.0.0.1:' + global.server.address().port
          resolve()
        })
      })`,
      'global-teardown.js': `require('./teardown-helper'); module.exports = () => {
        global.server.closeAllConnections()
        global.server.close()
      }`,
      'teardown-helper.js': '',
      'reporter.js': 'module.exports = class {}',
      'resolver.js': 'module.exports = (request, options) => options.defaultResolver(request, options)',
      'snapshot-resolver.js': `
        const path = require('path')
        module.exports = {
          resolveSnapshotPath: (test, ext) => path.join(path.dirname(test), '__snapshots__', path.basename(test) + ext),
          resolveTestPath: (snapshot, ext) => path.join(path.dirname(path.dirname(snapshot)), path.basename(snapshot, ext)),
          testPathForConsistencyCheck: path.join('src', 'example.test.js'),
        }`,
      'transform.js': 'exports.process = code => ({ code })',
      'setup.js': `jest.mock('./factory', () => 42); require('shared')`,
      'factory.js': 'throw Error()',
      'second/shared/index.js': 'module.exports = 1',
      'second/local.js': 'module.exports = 2',
      'manual.js': 'throw Error()',
      '__mocks__/manual.js': 'module.exports = 7',
      'mapped.js': 'throw Error()',
      'data.json': '42',
      'library/package.json': '{"main":"entry"}',
      'library/entry.js': 'module.exports = 123',
      '[slug].js': 'module.exports = 5',
      '../shared.txt': 'shared',
      'node_modules/@scope/pkg/index.js': 'module.exports = 42',
      'node_modules/@scope/pkg/auto.js': 'module.exports = () => 7',
      'fixture/node_modules/nested/index.js': 'module.exports = 9',
      '../workspace/index.js': 'module.exports = 8',
      '../workspace/data.txt': 'data',
      'src/load.js': `module.exports = require('@scope/pkg')`,
      'inputs.test.js': `
        jest.mock('@scope/pkg/auto')
        jest.mock('./manual')
        jest.mock('alias', () => 3)
        test('inputs', () => {
          expect(require('./library')).toMatchSnapshot()
        })
        test('filesystem', async () => {
          expect(require('local/local')).toBe(2)
          expect(require('./[slug]')).toBe(5)
          expect(require('./manual')).toBe(7)
          expect(require('@scope/pkg/auto')()).toBeUndefined()
          expect(require('alias')).toBe(3)
          jest.isolateModules(() => expect(require('./src/load')).toBe(42))
          expect(require('./node_modules/@scope/pkg')).toBe(42)
          jest.resetModules()
          const fs = require('node:fs')
          expect(fs.promises).toBe(require('fs/promises'))
          expect(await fs.promises.readFile(require('url').pathToFileURL('data.json'), 'utf8')).toBe('42')
          expect(fs.existsSync(Buffer.from('optional'))).toBe(false)
          expect(fs.existsSync('node_modules/@scope/pkg/optional.json')).toBe(false)
          expect(() => fs.writeFileSync('../shared.txt', 'new', { flag: 'wx' })).toThrow()
          expect(fs.readFileSync('../shared.txt', 'utf8')).toBe('shared')
          expect(() => require('./missing')).toThrow()
          expect(fs.readdirSync('.')).toContain('data.json')
          if (fs.globSync) expect(fs.globSync('*.json')).toContain('data.json')
          fs.writeFileSync('generated', 'text')
          expect(fs.readFileSync('generated', 'utf8')).toBe('text')
          const read = async stream => { for await (const chunk of stream) return String(chunk) }
          const stream = new fs.ReadStream('stream.txt')
          expect(await read(stream)).toBe('stream')
          expect(stream.constructor).toBe(fs.ReadStream)
          expect(fs.ReadStream).toBe(fs.FileReadStream)
          fs.appendFileSync('logs/out', 'x')
          fs.mkdirSync('build/out', { recursive: true })
          if (fs.openAsBlob) expect(await (await fs.openAsBlob('blob.txt')).text()).toBe('blob')
          if (process.getBuiltinModule) {
            expect(process.getBuiltinModule('node:fs').readFileSync('builtin.txt', 'utf8')).toBe('builtin')
          }
          expect(fs.readFileSync('append.txt', { encoding: 'utf8', flag: 'a+' })).toBe('append')
          expect(require('./fixture/node_modules/nested')).toBe(9)
          expect(fs.readFileSync('node_modules/workspace/data.txt', 'utf8')).toBe('data')
          const dir = fs.mkdtempSync('../scratch-')
          fs.copyFileSync('copied.txt', dir + '/copied.txt')
          fs.symlinkSync(require('path').resolve('linked.txt'), dir + '/linked.txt')
          expect(fs.readdirSync(dir)).toEqual(['copied.txt', 'linked.txt'])
          fs.rmSync(dir, { recursive: true })
          fs.mkdirSync(dir)
          expect(fs.readdirSync(dir)).toEqual([])
          expect(fs.existsSync(dir + '/missing')).toBe(false)
          expect(fs.existsSync(dir + '-sibling')).toBe(false)
        })`,
      'logs/.gitkeep': '', 'stream.txt': 'stream', 'blob.txt': 'blob', 'builtin.txt': 'builtin', 'append.txt': 'append',
      'copied.txt': 'copied', 'linked.txt': 'linked', 'tree/file.txt': 'tree',
      'copy.test.js': `test('copy', () => {
        const fs = require('fs')
        fs.cpSync('tree', fs.mkdtempSync(require('path').join(require('os').tmpdir(), 'tree-')), { recursive: true })
      })`,
      'parent.test.js': `test('parent of a link', () => {
        expect(require('fs').readFileSync('node_modules/workspace/../shared.txt', 'utf8')).toBe('shared')
      })`,
      // Jest shares its keep-alive agent between files, so each of these also reuses a connection.
      ...Object.fromEntries(['network', 'reused'].map(name => [`${name}.test.js`, `test('network', async () => {
        const text = await new Promise((resolve, reject) => require('http')
          .get(process.env.SHARED_SERVER, response => response.on('data', data => resolve(String(data)))).on('error', reject))
        expect(text).toBe('shared')
      })`])),
      'own-server.test.js': `test('own server', async () => {
        const closed = require('net').createServer()
        await new Promise(resolve => closed.listen(0, resolve))
        await new Promise(resolve => closed.close(resolve))
        closed.address = () => { throw Error() }
        const server = require('http').createServer((_, response) => response.end('own'))
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
        expect(await (await fetch('http://127.0.0.1:' + server.address().port)).text()).toBe('own')
        server.closeAllConnections()
        await new Promise(resolve => server.close(resolve))
      })`,
      'worker.test.js': `test('worker', () => expect(require('node:worker_threads').isMainThread).toBe(true))`,
      'recursive.test.js': `test('recursive', () => {
        expect(require('fs').readdirSync('__mocks__', { recursive: true })).toContain('manual.js')
      })`,
      'error.test.js': `test('observer error', () => {
        const invalid = new URL('file:///invalid%2Fpath')
        expect(require('fs').existsSync(invalid)).toBe(false)
      })`,
      'child.test.js': `test('child', async () => {
        const exec = require('util').promisify(require('child_process').execFile)
        expect((await exec(process.execPath, ['-p', '42'])).stdout.trim()).toBe('42')
      })`,
    }
    for (const [name, body] of Object.entries(fixtures)) {
      const file = path.join(cwd, name)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, body)
    }
    fs.symlinkSync('../../workspace', path.join(cwd, 'node_modules/workspace'), 'junction')
    // Jest 29 and 30 require different snapshot headers in CI.
    run('0', '--updateSnapshot', '--testNamePattern=^inputs$', 'inputs.test.js')
    expect(fs.existsSync(output)).toBe(false)
    expect(run('1')).toContain('Jest dependency recorder')
    const results = records()
    expect(results).toHaveLength(10)
    for (const record of results) {
      expect(record).toMatchObject({
        test_runner: 'jest',
        test_runner_version: version,
        runtime_version: process.versions.node,
        recorder_version: '3',
        partial_run: false,
        config_id: expect.stringMatching(/^[a-f0-9]{32}$/),
        root_dir: cwd,
        modules: expect.arrayContaining([full('../root-setup.js'), full('global-teardown.js'), full('reporter.js')]),
        projects: [''],
        files: expect.arrayContaining([record.test_file, full('setup.js'), full('factory.js'), full('second/shared/index.js')]),
        globs: expect.arrayContaining([lookup('first/shared'), lookup('second/shared'), glob('__mocks__/factory{,.*}')]),
      })
      expect(record.files).toEqual(expect.arrayContaining([
        'runtime.js', 'test-runner.js', 'environment.js', '../root-setup.js', 'global-teardown.js',
        'resolver.js', 'snapshot-resolver.js', 'transform.js',
      ].map(full)))
      expect(record.files).not.toContain(full('node_modules/local-transform/index.js'))
      expect(record.globs).not.toContain(glob('**/__mocks__/**'))
      expect(record).not.toHaveProperty('absent')
      expect(record).not.toHaveProperty('always_run')
      expect(record).not.toHaveProperty('packages')
    }
    const byTest = name => results.find(record => record.test_file === full(`${name}.test.js`))
    expect(byTest('child').incomplete_reason).toBe('child_process')
    expect(byTest('worker').incomplete_reason).toBe('worker_thread')
    expect(byTest('recursive').incomplete_reason).toBe('recursive_directory_read')
    expect(byTest('copy').incomplete_reason).toBe('recursive_directory_read')
    expect(byTest('parent').incomplete_reason).toBe('unreadable_dependency')
    expect(byTest('network').incomplete_reason).toBe('network')
    expect(byTest('reused').incomplete_reason).toBe('network')
    expect(byTest('own-server').incomplete_reason).toBeNull()
    expect(byTest('error').incomplete_reason).toBe('recorder_error')
    const inputs = byTest('inputs')
    const packageMock = glob('**/__mocks__/@scope/pkg/auto{.*,/index.*}')
    expect(inputs.globs).toContain(packageMock)
    expect(byTest('child').globs).not.toContain(packageMock)
    expect(inputs.files).toEqual(expect.arrayContaining([
      full('library/package.json'), full('library/entry.js'), full('__snapshots__/inputs.test.js.snap'),
    ]))
    expect(inputs.incomplete_reason).toBeNull()
    expect(inputs.files).toEqual(expect.arrayContaining(['manual.js', '__mocks__/manual.js', 'mapped.js', 'data.json', '../shared.txt'].map(full)))
    expect(inputs.files).not.toContain(full('generated'))
    expect(inputs.files).toEqual(expect.arrayContaining([
      'stream.txt', ...(fs.openAsBlob ? ['blob.txt'] : []), ...(process.getBuiltinModule ? ['builtin.txt'] : []),
      'append.txt', 'copied.txt', 'linked.txt', 'fixture/node_modules/nested/index.js', '../workspace/data.txt', 'logs',
    ].map(full)))
    expect(inputs.missing).toContain(full('optional'))
    expect(inputs.missing).not.toContain(full('data.json'))
    expect(inputs.globs).toEqual(expect.arrayContaining([lookup('library/entry'), glob('build'), glob('build/out')]))
    expect(inputs.globs).toEqual(expect.arrayContaining([lookup('missing'), lookup('first/local'), glob('second/local{,.*}')]))
    expect(inputs.globs).toContain(`${glob('.')}/\\[slug\\]{,.*}`)
    if (fs.globSync) expect(inputs.globs).toContain(glob('*.json'))
    expect(inputs.files).toContain(full('optional'))
    expect(inputs.files).toContain(full('node_modules/@scope/pkg/optional.json'))
    expect(inputs.globs).toContain(lookup('node_modules/@scope/pkg'))
    const scratch = fs.readdirSync(repo).find(name => name.startsWith('scratch-'))
    expect(inputs.files).not.toContain(path.join(repo, scratch, 'missing'))
    expect(inputs.files).toContain(path.join(repo, scratch + '-sibling'))
    if (version.startsWith('29.')) expect(inputs.globs).toContain(lookup('src/lib/@scope/pkg'))
    expect(inputs.dirs).toEqual(expect.arrayContaining([cwd, full('fixture/node_modules')]))
    expect(inputs.files).not.toContain(full('node_modules/@scope/pkg/index.js'))

    run('1', '--testNamePattern=filesystem', 'inputs.test.js')
    const attempts = records().filter(record => record.test_file === inputs.test_file)
    expect(attempts.map(record => record.partial_run).sort()).toEqual([false, true])
    expect(attempts.find(record => record.partial_run).files).toContain(full('__snapshots__/inputs.test.js.snap'))

    fs.rmSync(output, { recursive: true })
    fs.writeFileSync(output, '')
    expect(run('1', 'worker.test.js')).toContain('Jest dependency recorder')
  } finally {
    fs.rmSync(repo, { recursive: true, force: true })
  }
}, 30000)
