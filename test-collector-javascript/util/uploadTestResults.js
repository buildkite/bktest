const Debug = require('../util/debug')
const axios = require('axios')
const workerIdTag = require('./workerIdTag')

const CHUNK_SIZE = 5000
const DEFAULT_BUILDKITE_ANALYTICS_BASE_URL = 'https://analytics-api.buildkite.com/v1/uploads'

const uploadTestResults = (env, tags, results, options, done) => {
  const buildkiteAnalyticsToken = options?.token || process.env.BUILDKITE_ANALYTICS_TOKEN
  const buildkiteAnalyticsUrl = options?.url || process.env.BUILDKITE_ANALYTICS_BASE_URL || DEFAULT_BUILDKITE_ANALYTICS_BASE_URL

  if (!buildkiteAnalyticsToken) {
    console.error('Missing BUILDKITE_ANALYTICS_TOKEN')

    if (done !== undefined) { return done() }
    return
  }

  const config = {
    timeout: 60000,
    headers: {
      'Authorization': `Token token="${buildkiteAnalyticsToken}"`,
      'Content-Type': 'application/json'
    }
  }

  const requests = []

  for (let i = 0; i < results.length; i += CHUNK_SIZE) {
    const data = {
      'format': 'json',
      'run_env': env,
      'tags': { ...workerIdTag(), ...(tags || {}) },
      "data": results.slice(i, i + CHUNK_SIZE),
    }

    if (Debug.enabled()) {
      const details = JSON.stringify({ method: 'post', data })
      const token = JSON.stringify(buildkiteAnalyticsToken).slice(1, -1)
      // Test output can contain the token too. Log only the count in that case.
      const safeDetails = details.includes(token)
        ? JSON.stringify({ method: 'post', results: data.data.length })
        : details
      Debug.log(`Test Engine Sending: ${safeDetails}`)
    }

    requests.push(axios.post(buildkiteAnalyticsUrl, data, config).then(response => {
      Debug.log(`Test Engine success response ${response.status}`)
      return response
    }, error => {
      if (error.response) {
        console.log(`⚠️ Test Engine error response: ${error.response.status}`)
      } else {
        console.log(`⚠️ Test Engine error: ${error.message}`)
      }
      throw error
    }))
  }

  return Promise.allSettled(requests)
    .finally(function (responses) {
      if (done !== undefined) { return done() }
    })
}

module.exports = uploadTestResults
