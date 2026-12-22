# frozen_string_literal: true

require "minitest"
require "open3"

RSpec.describe "Minitest uploads" do
  manual_loads = [false]
  manual_loads << true if Minitest.respond_to?(:load)

  manual_loads.each do |manual_load|
    it "uploads one result with the documented setup#{' and an explicit plugin load' if manual_load}" do
      script = <<~'RUBY'
        require "minitest/autorun"
        require "buildkite/test_collector"
        require "webmock"

        include WebMock::API
        WebMock.enable!
        WebMock.disable_net_connect!

        endpoint = "https://example.invalid/v1/uploads"
        uploads = []
        stub_request(:post, endpoint).to_return do |request|
          payload = JSON.parse(Zlib.gunzip(request.body))
          uploads << payload.fetch("data").map { |result| result.values_at("name", "result") }
          { status: 200 }
        end

        Buildkite::TestCollector.configure(hook: :minitest, token: "fake", url: endpoint)
        Minitest.load :buildkite_collector if ARGV.delete("manual")

        class ExampleTest < Minitest::Test
          def test_example
            assert_equal 4, 2 + 2
          end
        end

        Minitest.after_run do
          abort "expected one upload with one passing result, got #{uploads.inspect}" unless uploads == [[["test_example", "passed"]]]
        end
      RUBY

      args = manual_load ? ["manual"] : []
      stdout, stderr, status = Open3.capture3(RbConfig.ruby, "-Ilib", "-e", script, *args)
      expect(status).to be_success, "#{stdout}\n#{stderr}"
    end
  end
end
