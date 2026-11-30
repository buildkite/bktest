# frozen_string_literal: true

require "minitest"

require_relative "../minitest_plugin"

Buildkite::TestCollector.uploader = Buildkite::TestCollector::Uploader

class Minitest::Test
  include Buildkite::TestCollector::MinitestPlugin
end

Buildkite::TestCollector.enable_tracing!

Buildkite::TestCollector.session = Buildkite::TestCollector::Session.new

# Minitest 6 no longer discovers plugins by default.
Minitest.load :buildkite_collector if Minitest.respond_to?(:load)
