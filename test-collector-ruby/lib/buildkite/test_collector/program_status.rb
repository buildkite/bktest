# frozen_string_literal: true

module Buildkite::TestCollector::ProgramStatus
  def self.failure
    return unless enabled?

    name, exception = yield
    title = text(name, 192, "Failed test")
    # Exception messages can include diffs, captured output or backtraces.
    reason = text(exception&.class&.name, 2048, "Test failed")
    id = Buildkite::TestCollector::UUID.call.delete("-")
    # Progress formatters can leave a partial line and batch failure details.
    $stderr.write("\n\e]7501;state=error:id=#{id}:app=bktest-ruby:" \
                  "title=#{[title].pack('m0')}:msg=#{[reason].pack('m0')}\e\\Failed: #{title}\n")
  rescue StandardError
    # A broken terminal or formatter must not interrupt result submission.
    nil
  end

  def self.enabled?
    case ENV["BUILDKITE_PROGRAM_STATUS"]
    when "1", "t", "T", "true", "TRUE", "True" then true
    when "0", "f", "F", "false", "FALSE", "False" then false
    else
      ENV["CI"].to_s.empty? && ENV["BUILDKITE"].to_s.empty? && ENV["TERM"] != "dumb" && $stderr.tty?
    end
  end

  def self.text(value, limit, fallback)
    clean = value.to_s.encode("UTF-8", invalid: :replace, undef: :replace)
      .gsub(/\e\[[0-9;]*m/, "").gsub(/[[:cntrl:][:space:]]+/, " ").strip
    clean.empty? ? fallback : clean.byteslice(0, limit).scrub("")
  end

  private_class_method :enabled?, :text
end
