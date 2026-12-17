# frozen_string_literal: true

class Buildkite::TestCollector::ProgramStatus
  def self.failure(&block)
    build(&block)&.write
  end

  def self.build
    return unless enabled?

    new(*yield)
  rescue StandardError
    # A broken formatter must not interrupt result submission.
    nil
  end

  def initialize(name, exception)
    @title = text(name, 192, "Failed test")
    # Exception messages can include diffs, captured output or backtraces.
    reason = text(exception&.class&.name, 2048, "Test failed")
    id = Buildkite::TestCollector::UUID.call.delete("-")
    parent = ENV["BKTEST_PROGRAM_STATUS_PARENT_ID"]
    if %w[bktest/run bktest/pool/run bktest/pool/exec bktest/pool/consume].include?(parent)
      id = "#{parent}/#{id}"
    end
    fields = "id=#{id}:app=bktest-ruby:title=#{[@title].pack('m0')}"
    @working = "\e]7501;state=working:#{fields}\e\\"
    @error = "\e]7501;state=error:#{fields}:msg=#{[reason].pack('m0')}\e\\"
  end

  def wrap(block)
    return unless block.start_with?("\n") && block.end_with?("\n") && !block.strip.empty?

    "\n#{@working}#{block[1...-1]}#{@error}\n"
  end

  def write
    # Progress formatters can leave a partial line and batch failure details.
    $stderr.write("\n#{@error}Failed: #{@title}\n")
  rescue StandardError
    nil
  end

  def self.enabled?(stream = $stderr)
    case ENV["BUILDKITE_PROGRAM_STATUS"]
    when "1", "t", "T", "true", "TRUE", "True" then true
    when "0", "f", "F", "false", "FALSE", "False" then false
    else
      ENV["CI"].to_s.empty? && ENV["BUILDKITE"].to_s.empty? && ENV["TERM"] != "dumb" && stream.tty?
    end
  end

  private

  def text(value, limit, fallback)
    clean = value.to_s.encode("UTF-8", invalid: :replace, undef: :replace)
      .gsub(/\e\[[0-9;]*m/, "").gsub(/[[:cntrl:][:space:]]+/, " ").strip
    clean.empty? ? fallback : clean.byteslice(0, limit).scrub("")
  end
end
