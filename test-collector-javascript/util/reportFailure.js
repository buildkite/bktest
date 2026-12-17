const { randomBytes } = require('crypto')
const stripAnsi = require('strip-ansi')

const parents = ['bktest/run', 'bktest/pool/run', 'bktest/pool/exec', 'bktest/pool/consume']

function enabled() {
  const { BUILDKITE_PROGRAM_STATUS, CI, BUILDKITE, TERM } = process.env
  // Match bktest's strconv.ParseBool override, including invalid values falling through.
  if (['1', 't', 'T', 'true', 'True', 'TRUE'].includes(BUILDKITE_PROGRAM_STATUS)) return true
  if (['0', 'f', 'F', 'false', 'False', 'FALSE'].includes(BUILDKITE_PROGRAM_STATUS)) return false
  return process.stderr.isTTY && !CI && !BUILDKITE && TERM !== 'dumb'
}

module.exports = function reportFailure(name, file, status = 'failed', retries = 0) {
  // Batched reporters only retain the last outcome. Each retry followed a failure.
  const failures = retries + Number(status === 'failed' || status === 'timedOut')
  if (!failures || !enabled()) return
  try {
    const title = stripAnsi(file ? `${name} (${file})` : name).replace(/[\s\p{Cc}]+/gu, ' ').trim()
    // Buffer.write stops before a partial UTF-8 character at the OSC 7501 title limit.
    const bytes = Buffer.alloc(192)
    const encoded = bytes.toString('base64', 0, bytes.write(title))
    // Assertion messages can contain diffs, captured output and credentials.
    const msg = Buffer.from(status === 'timedOut' ? 'Test timed out' : 'Test failed').toString('base64')
    const parent = process.env.BKTEST_PROGRAM_STATUS_PARENT_ID
    const prefix = parents.includes(parent) ? `${parent}/` : ''
    for (let i = 0; i < failures; i++) {
      const id = prefix + randomBytes(16).toString('hex')
      // Cypress filters stderr on Linux unless the line starts with an indented label and colon.
      process.stderr.write(`  FAIL: ${title}\x1b]7501;state=error:app=bktest-js:id=${id}:title=${encoded}:msg=${msg}\x1b\\\n`)
    }
  } catch {
    // A status report must never prevent result collection.
  }
}
