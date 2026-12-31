const uploadTestResults = require('./uploadTestResults')
const CI = require('../util/ci')
const axios = require('axios');
const { version } = require('../package.json')

jest.mock('axios');

const consoleLogSpy = jest.spyOn(console, 'log').mockImplementation()
const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation()

var OLD_ENV;

beforeEach(() => {
  OLD_ENV = process.env;
  consoleLogSpy.mockClear();
  consoleErrorSpy.mockClear();
});

afterAll(() => {
  process.env = OLD_ENV;
});

const ensureDoneBeingCalledOnce = (upload) => {
  it('calls done once', async () => {
    const mockDone = jest.fn()

    await upload(mockDone)

    expect(mockDone.mock.calls.length).toBe(1)
  })
};

describe('with no token', () => {
  beforeEach(() => {
    delete process.env.BUILDKITE_ANALYTICS_TOKEN
  })

  it('prints a console message and returns', () => {
    uploadTestResults({}, {}, [])

    expect(console.error).toBeCalledTimes(1)
    expect(console.error).toHaveBeenLastCalledWith('Missing BUILDKITE_ANALYTICS_TOKEN')
  })

  ensureDoneBeingCalledOnce(mockDone => {
    uploadTestResults({}, {}, [], {}, mockDone)
  });
})

describe('with empty token', () => {
  beforeEach(() => {
    process.env.BUILDKITE_ANALYTICS_TOKEN = ''
  })

  it('prints a console message and returns', () => {
    uploadTestResults({}, {}, [])

    expect(console.error).toBeCalledTimes(1)
    expect(console.error).toHaveBeenLastCalledWith('Missing BUILDKITE_ANALYTICS_TOKEN')
  })

  ensureDoneBeingCalledOnce(mockDone => {
    uploadTestResults({}, {}, [], {}, mockDone)
  });
})

describe('with token "abc" defined in reporter options', () => {
  beforeEach(() => {
    process.env.BUILDKITE_ANALYTICS_KEY = 'key123';
  })

  it('posts a result', () => {
    axios.post.mockResolvedValue({ data: "Success" })

    uploadTestResults(new CI().env(), {}, ['result'], { token: 'abc' })

    expect(axios.post.mock.calls[0]).toEqual([
      "https://analytics-api.buildkite.com/v1/uploads",
      {
        "data": ["result"],
        "format": "json",
        "run_env": {
          "ci": "generic",
          "collector": "js-buildkite-test-collector",
          "key": "key123",
          "version": version
        },
        "tags": {}
      },
      {
        timeout: 60000,
        "headers": {
          "Authorization": "Token token=\"abc\"",
          "Content-Type": "application/json",
        }
      }
    ])
  })

  ensureDoneBeingCalledOnce(async mockDone => {
    await uploadTestResults(new CI().env(), {}, ['result'], { token: 'abc' }, mockDone)
  });
})

describe('with token "abc"', () => {
  beforeEach(() => {
    process.env.BUILDKITE_ANALYTICS_TOKEN = 'abc';
    process.env.BUILDKITE_ANALYTICS_KEY = 'key123';
  })

  describe('with tags', () => {
    it('posts tags', () => {
      axios.post.mockResolvedValue({ data: "Success" })

      uploadTestResults(new CI().env(), {"hello": "world"}, ['result'])

      expect(axios.post.mock.calls[0][1].tags).toEqual({"hello": "world"});
    });
  });

  describe('worker id tag', () => {
    afterEach(() => {
      delete process.env.BUILDKITE_AGENT_ID
    })

    it('tags executions with ci.worker.id from BUILDKITE_AGENT_ID', () => {
      process.env.BUILDKITE_AGENT_ID = 'agent-123'
      axios.post.mockResolvedValue({ data: "Success" })

      uploadTestResults(new CI().env(), {}, ['result'])

      expect(axios.post.mock.calls[0][1].tags).toEqual({"ci.worker.id": "agent-123"});
    });

    it('omits the tag when BUILDKITE_AGENT_ID is unset', () => {
      delete process.env.BUILDKITE_AGENT_ID
      axios.post.mockResolvedValue({ data: "Success" })

      uploadTestResults(new CI().env(), {}, ['result'])

      expect(axios.post.mock.calls[0][1].tags).toEqual({});
    });

    it('omits the tag when BUILDKITE_AGENT_ID is empty', () => {
      process.env.BUILDKITE_AGENT_ID = ''
      axios.post.mockResolvedValue({ data: "Success" })

      uploadTestResults(new CI().env(), {}, ['result'])

      expect(axios.post.mock.calls[0][1].tags).toEqual({});
    });

    it('omits the tag when BUILDKITE_AGENT_ID is whitespace-only', () => {
      process.env.BUILDKITE_AGENT_ID = '   '
      axios.post.mockResolvedValue({ data: "Success" })

      uploadTestResults(new CI().env(), {}, ['result'])

      expect(axios.post.mock.calls[0][1].tags).toEqual({});
    });

    it('lets an explicit caller-supplied tag override the automatic one', () => {
      process.env.BUILDKITE_AGENT_ID = 'agent-123'
      axios.post.mockResolvedValue({ data: "Success" })

      uploadTestResults(new CI().env(), {"ci.worker.id": "custom"}, ['result'])

      expect(axios.post.mock.calls[0][1].tags).toEqual({"ci.worker.id": "custom"});
    });

    it('preserves other caller-supplied tags alongside the automatic one', () => {
      process.env.BUILDKITE_AGENT_ID = 'agent-123'
      axios.post.mockResolvedValue({ data: "Success" })

      uploadTestResults(new CI().env(), {"team": "test-engine"}, ['result'])

      expect(axios.post.mock.calls[0][1].tags).toEqual({
        "ci.worker.id": "agent-123",
        "team": "test-engine",
      });
    });
  });

  describe('result chunking', () => {
    it('posts a result', () => {
      axios.post.mockResolvedValue({ data: "Success" })

      uploadTestResults(new CI().env(), {}, ['result'])

      expect(axios.post.mock.calls[0]).toEqual([
        "https://analytics-api.buildkite.com/v1/uploads",
        {
          "data": ["result"],
          "format": "json",
          "run_env": {
            "ci": "generic",
            "collector": "js-buildkite-test-collector",
            "key": "key123",
            "version": version
          },
          "tags": {}
        },
        {
          timeout: 60000,
          "headers": {
            "Authorization": "Token token=\"abc\"",
            "Content-Type": "application/json",
          }
        }
      ])
    })

    it('calls done once when one batch times out and another succeeds', async () => {
      const done = jest.fn()
      axios.post.mockRejectedValueOnce(new Error('timeout of 60000ms exceeded'))
        .mockResolvedValueOnce({ status: 202 })

      const results = await uploadTestResults({}, {}, Array(5001).fill('result'), {}, done)

      expect(results.map(result => result.status)).toEqual(['rejected', 'fulfilled'])
      expect(done).toHaveBeenCalledTimes(1)
    })

    it('does a single posts if < 5000', () => {
      axios.post.mockResolvedValue({ data: "Success" });

      uploadTestResults({}, {}, Array(4999).fill('result'))

      expect(axios.post.mock.calls.length).toBe(1)
    })

    it('posts 5000 results at a time', () => {
      axios.post.mockResolvedValue({ data: "Success" })

      uploadTestResults({}, {}, Array(12000).fill('result'))

      expect(axios.post.mock.calls.length).toBe(3)
    })

    ensureDoneBeingCalledOnce(async mockDone => {
      await uploadTestResults({}, {}, Array(12000).fill('result'), {}, mockDone)
    });
  })

  describe('with no results', () => {
    it('does not post', () => {
      uploadTestResults({}, {}, [])

      expect(axios.post.mock.calls.length).toBe(0)
    })

    ensureDoneBeingCalledOnce(async mockDone => {
      await uploadTestResults({}, {}, [], {}, mockDone)
    });
  })
})

describe('output with debug enabled', () => {
  const token = 'debug-output-secret-token'
  const output = () => [...consoleLogSpy.mock.calls, ...consoleErrorSpy.mock.calls].flat().join('\n')
  const failure = (message, extra) => Object.assign(new Error(message), {
    config: { headers: { Authorization: `Token token="${token}"` } }, ...extra,
  })

  beforeEach(() => {
    process.env.BUILDKITE_ANALYTICS_DEBUG_ENABLED = 'true'
  })

  afterEach(() => {
    delete process.env.BUILDKITE_ANALYTICS_DEBUG_ENABLED
  })

  it('shows the upload and response status without the token', async () => {
    axios.post.mockResolvedValue({ status: 202, data: { token } })

    await uploadTestResults({ key: 'run-key' }, {}, [{ name: 'adds numbers' }], { token })

    expect(output()).toContain('"name":"adds numbers"')
    expect(output()).toContain('success response 202')
    expect(output()).not.toContain(token)
  })

  it('shows only the result count when the results contain the token', async () => {
    axios.post.mockResolvedValue({ status: 202, data: {} })

    await uploadTestResults({}, {}, [{ failure_reason: `token is ${token}` }, {}], { token })

    expect(output()).toContain('"results":2')
    expect(output()).not.toContain(token)
  })

  it.each([
    ['a rejected upload', failure('Request failed with status code 401', { response: { status: 401, data: { token } } }), 'error response: 401'],
    ['an upload that could not connect', failure('connect ECONNREFUSED 127.0.0.1:1'), 'error: connect ECONNREFUSED 127.0.0.1:1'],
  ])('explains %s without the token', async (_, error, explanation) => {
    axios.post.mockRejectedValue(error)

    await uploadTestResults({}, {}, ['result'], { token })

    expect(output()).toContain(explanation)
    expect(output()).not.toContain(token)
  })
})
