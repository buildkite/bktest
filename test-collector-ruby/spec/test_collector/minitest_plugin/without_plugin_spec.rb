# frozen_string_literal: true

require "open3"

RSpec.describe "Minitest without collector configuration" do
  it "runs even when the collector plugin is loaded" do
    script = <<~'RUBY'
      require "minitest"
      Minitest.load :buildkite_collector if Minitest.respond_to?(:load)
      exit Minitest.run
    RUBY

    stdout, stderr, status = Open3.capture3(RbConfig.ruby, "-Ilib", "-e", script)
    expect(status).to be_success, "#{stdout}\n#{stderr}"
  end
end
