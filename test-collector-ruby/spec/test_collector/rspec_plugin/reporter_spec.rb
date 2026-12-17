# frozen_string_literal: true

require "open3"
require "buildkite/test_collector/rspec_plugin/reporter"

RSpec.describe Buildkite::TestCollector::RSpecPlugin::Reporter do

  it "marks native failure blocks without changing the text or marking pending examples" do
    script = <<~'RUBY'
      require "buildkite/test_collector"
      Buildkite::TestCollector.configure(hook: :rspec)
      RSpec.describe "Cart" do
        it("totals") { raise "wrong total" }
        it("later") { pending; raise "expected" }
        context "setup" do
          before(:context) { raise "missing" }
          it("loads") {}
        end
      end
      exit RSpec::Core::Runner.run(["--options", File::NULL, "--pattern", "no_files"])
    RUBY
    run = lambda do |enabled|
      env = { "BUILDKITE_PROGRAM_STATUS" => enabled, "BUILDKITE_ANALYTICS_TOKEN" => nil }
      stdout, stderr, status = Open3.capture3(env, RbConfig.ruby, "-Ilib", "-e", script)
      expect(status.exitstatus).to eq(1), stderr
      expect(stderr).not_to include("7501;")
      stdout.split("Finished in").first
    end

    output = run.call("true")
    expect(output.gsub(/\e\]7501;[^\e]+\e\\/, "")).to eq(run.call("0"))
    starts = output.scan(/\e\]7501;state=working:id=([^:]+):[^\e]+\e\\  \d\) (.*)$/)
    expect(starts.map(&:last)).to eq(["Cart totals", "Cart setup loads"])
    expect(output.scan(/\e\]7501;state=error:id=([^:]+):[^\e]+\e\\\n/).flatten).to eq(starts.map(&:first))
  end

  it "marks failed attempts that rspec-retry clears before the example passes" do
    allow(ENV).to receive(:[]).and_call_original
    fake_env("BUILDKITE_PROGRAM_STATUS", "true")
    reporter = described_class.new(StringIO.new)
    example = double(full_description: "Cart totals", exception: RuntimeError.new)

    expect { reporter.retry(example) }.to output(/Failed: Cart totals/).to_stderr
    allow(example).to receive(:exception).and_return(nil)
    expect { reporter.retry(example) }.not_to output.to_stderr
  end

  it "falls back once per failed attempt when no formatter prints a block" do
    allow(ENV).to receive(:[]).and_call_original
    fake_env("BUILDKITE_PROGRAM_STATUS", "1")
    allow(Buildkite::TestCollector.uploader).to receive(:traces).and_return({})
    example = fake_example(status: :failed, full_description: "Cart totals")
    notification = RSpec::Core::Notifications::ExampleNotification.for(example)
    reporter = described_class.new(StringIO.new)

    expect do
      2.times { reporter.handle_example(notification) }
      reporter.dump_summary(nil)
    end.to output(/\A(?:\n\e\]7501;state=error:[^\e]+\e\\Failed: Cart totals\n){2}\z/).to_stderr
  end

  it "test reporter works with a passed RSpec example" do
    Buildkite::TestCollector.configure(
      hook: :rspec,
      token: "fake",
      url: "http://fake.buildkite.localhost/v1/uploads",
    )
    io = StringIO.new
    reporter = Buildkite::TestCollector::RSpecPlugin::Reporter.new(io)
    a_example = fake_example(status: :passed)
    trace = fake_trace(a_example)
    allow(Buildkite::TestCollector.uploader).to receive(:traces) { trace }
    notification = RSpec::Core::Notifications::ExampleNotification.for(a_example)
    allow(notification).to receive(:colorized_message_lines) { [""] }

    # does this raise an error?
    reporter.handle_example(notification)

    reset_io(io)
  end

  it "test reporter works with a failed RSpec example" do
    Buildkite::TestCollector.configure(
      hook: :rspec,
      token: "fake",
      url: "http://fake.buildkite.localhost/v1/uploads",
    )
    io = StringIO.new
    reporter = Buildkite::TestCollector::RSpecPlugin::Reporter.new(io)
    a_example = fake_example(status: :failed)
    trace = fake_trace(a_example)
    allow(Buildkite::TestCollector.uploader).to receive(:traces) { trace }
    notification = RSpec::Core::Notifications::ExampleNotification.for(a_example)
    allow(notification).to receive(:colorized_message_lines) { [""] }

    # does this raise an error?
    reporter.handle_example(notification)

    reset_io(io)
  end
end
