const reportFailure = require('./reportFailure')
const Reporter = require('../jest/reporter')

let write
beforeEach(() => {
  jest.replaceProperty(process, 'env', { CI: 'true', BUILDKITE_PROGRAM_STATUS: 'true' })
  write = jest.spyOn(process.stderr, 'write').mockReturnValue(true)
})
afterEach(() => jest.restoreAllMocks())

test('gives each failed Jest attempt a distinct marker on its own named line', () => {
  const reporter = new Reporter({ rootDir: __dirname }, {})
  const failure = { title: 'adds', status: 'failed', failureMessages: ['private diff'] }
  const file = { path: `${__dirname}/sum.test.js`, context: { config: { id: 'project' } } }
  // Only one of the two identically named failures arrived before the file result.
  reporter.onTestCaseResult(file, { ...failure, fullName: 'a adds' })
  reporter.onTestFileResult(file, {
    testFilePath: file.path, perfStats: { start: 0, end: 1 },
    testResults: [
      { ...failure, ancestorTitles: ['a'], fullName: 'a adds' },
      { ...failure, ancestorTitles: ['a'], fullName: 'a adds' },
      { ...failure, ancestorTitles: ['b'], fullName: 'b adds' },
      { title: 'skip', ancestorTitles: [], status: 'pending' },
      { title: 'pass', ancestorTitles: [], status: 'passed', invocations: 2 },
    ],
  })

  const ids = new Set()
  const titles = write.mock.calls.map(([line]) => {
    const [, visible, id, title, msg] = line.match(/^  FAIL: (.+)\x1b\]7501;state=error:app=bktest-js:id=([a-f0-9]{32}):title=([^:]+):msg=(.+)\x1b\\\n$/)
    ids.add(id)
    expect(Buffer.from(title, 'base64').toString()).toBe(visible)
    expect(Buffer.from(msg, 'base64').toString()).toBe('Test failed')
    return visible
  })
  expect(titles).toEqual(['a adds (sum.test.js)', 'a adds (sum.test.js)', 'b adds (sum.test.js)'])
  expect(ids.size).toBe(3)
})

test('strips controls and stops before a partial UTF-8 character at 192 bytes', () => {
  reportFailure(`\x1b[31mred\x1b[0m\r\n\x07\x9f${'x'.repeat(187)}🚀`)
  const line = write.mock.calls[0][0]
  expect(line).toContain(`red ${'x'.repeat(187)}🚀`)
  expect(Buffer.from(line.match(/:title=([^:]+)/)[1], 'base64').toString()).toBe(`red ${'x'.repeat(187)}`)
})

test.each([undefined, '0', 'false', 'invalid'])('stays silent in CI with override %s', override => {
  process.env.BUILDKITE_PROGRAM_STATUS = override
  reportFailure('failed')
  expect(write).not.toHaveBeenCalled()
})

test('a failed write does not interrupt the reporter', () => {
  write.mockImplementation(() => { throw new Error('closed') })
  expect(() => reportFailure('failed')).not.toThrow()
})
