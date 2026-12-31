# frozen_string_literal: true

# Minitest finds this file before setup code
require_relative "../buildkite/test_collector"
require_relative "../buildkite/test_collector/minitest_plugin/reporter"

module Minitest
  def self.plugin_buildkite_collector_init(options)
    if defined?(Buildkite::TestCollector::MinitestPlugin) && Buildkite::TestCollector.respond_to?(:uploader)
      reporter_class = Buildkite::TestCollector::MinitestPlugin::Reporter
      return if reporter.reporters.any? { |registered| registered.is_a?(reporter_class) }

      reporter << reporter_class.new(options[:io], options)
    end
  end
end
