const http = require('node:http')

module.exports = function captureUploadHeaders(env) {
  const headers = []
  const server = http.createServer((request, response) => {
    request.resume()
    request.on('end', () => {
      headers.push(request.headers)
      response.end('{}')
    })
  })

  beforeAll(done => {
    server.listen(0, '127.0.0.1', () => {
      env.BUILDKITE_ANALYTICS_BASE_URL = `http://127.0.0.1:${server.address().port}/v1/uploads`
      done()
    })
  })
  beforeEach(() => { headers.length = 0 })
  afterAll(done => { server.close(done) })

  return headers
}
