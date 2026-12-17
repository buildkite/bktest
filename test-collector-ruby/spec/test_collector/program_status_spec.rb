# frozen_string_literal: true

RSpec.describe Buildkite::TestCollector::ProgramStatus do
  before do
    allow(ENV).to receive(:[]).and_call_original
    fake_env("CI", "true")
    fake_env("BUILDKITE_PROGRAM_STATUS", "true")
    fake_env("BKTEST_PROGRAM_STATUS_PARENT_ID", nil)
  end

  let(:invocation) { "0123456789abcdef0123456789abcdef" }

  it "nests both ends of each failure under the current bktest invocation" do
    %w[bktest/run bktest/pool/run bktest/pool/exec bktest/pool/consume].each do |command|
      parent = "#{command}/#{invocation}"
      fake_env("BKTEST_PROGRAM_STATUS_PARENT_ID", parent)
      block = described_class.build { ["Cart", nil] }.wrap("\n  1) Cart\n")
      ids = block.scan(/:id=([^:]+)/).flatten
      expect(ids.first).to match(%r{\A#{parent}/[a-f0-9]{32}\z})
      expect(ids).to eq([ids.first, ids.first])
    end
  end

  it "ignores unknown or malformed parent IDs" do
    [
      "bktest/run", "bktest/pool/exec", "bktest/plan/#{invocation}", "BKTEST/run/#{invocation}", "bktest/run/\xff",
      "bktest/run/#{invocation.upcase}", "bktest/run/#{invocation.chop}", "bktest/run/#{invocation}0",
      "bktest/run/#{invocation}\n", "bktest/run/#{invocation}/extra", "bktest/run/#{invocation}:state=clear"
    ].each do |parent|
      fake_env("BKTEST_PROGRAM_STATUS_PARENT_ID", parent)
      expect { described_class.failure { ["Cart", nil] } }.to output(/:id=[a-f0-9]{32}:/).to_stderr
    end
  end

  it "marks each failed attempt on its own named line without copying exception output" do
    name = "\e[31mCart\e[0m\n\a" + "a" * 186 + "🍎"
    title = "Cart " + "a" * 186
    writes = []
    expect($stderr).to receive(:write).twice { |line| writes << line }
    2.times { described_class.failure { [name, ArgumentError.new("private diff")] } }

    ids = writes.map do |line|
      expect(line).to start_with("\n\e]7501;state=error:").and end_with("\e\\Failed: #{title}\n")
      fields = line.split("\e\\").first.split(":").drop(1).to_h { |field| field.split("=", 2) }
      expect(fields.fetch("title").unpack1("m0")).to eq(title)
      expect(fields.fetch("msg").unpack1("m0")).to eq("ArgumentError")
      expect(fields.fetch("id")).to match(/\A[a-f0-9]{32}\z/)
      fields.fetch("id")
    end
    expect(ids.uniq.size).to eq(2)
  end

  it "only defaults on for an interactive terminal outside CI" do
    fake_env("BUILDKITE_PROGRAM_STATUS", nil)
    fake_env("TERM", "xterm")
    fake_env("BUILDKITE", nil)
    allow($stderr).to receive(:tty?).and_return(true)
    report = proc { described_class.failure { ["Cart", nil] } }
    allow($stderr).to receive(:write)
    report.call
    expect($stderr).not_to have_received(:write)
    fake_env("CI", nil)
    report.call
    expect($stderr).to have_received(:write).once
    fake_env("BUILDKITE_PROGRAM_STATUS", "0")
    report.call
    expect($stderr).to have_received(:write).once
  end

  it "does not interrupt the reporter when stderr is closed" do
    allow($stderr).to receive(:write).and_raise(IOError)
    expect { described_class.failure { ["Cart", nil] } }.not_to raise_error
  end
end
