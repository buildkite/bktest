import config from './vitest.config.js'

// A global pattern, which RegExp.test() would match statefully.
export default { test: { ...config.test, testNamePattern: /equal/g } }
