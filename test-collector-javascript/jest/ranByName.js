// Jest reports the tests that --testNamePattern filters out as pending, the
// same as tests skipped on purpose. bktest retries failed tests with a name
// pattern, so the tests left out didn't run again and shouldn't be recorded.
// Match the way jest-circus filters: its pattern is case-insensitive and tests
// a test's describe titles and title joined with spaces.
const ranByName = (globalConfig) => {
  if (!globalConfig.testNamePattern) return () => true
  const pattern = new RegExp(globalConfig.testNamePattern, 'i')
  return (assertion) => pattern.test([...assertion.ancestorTitles, assertion.title].join(' '))
}

module.exports = ranByName
