# frozen_string_literal: true

module Buildkite::TestCollector::RSpecPlugin
  class Reporter
    RSpec::Core::Formatters.register self, :example_passed, :example_failed, :example_pending, :start_dump, :dump_summary

    attr_reader :output

    def initialize(output)
      Buildkite::TestCollector.session = Buildkite::TestCollector::Session.new unless Buildkite::TestCollector.otel_enabled?
      @output = output
      @markers = {}.compare_by_identity
    end

    # rspec-retry calls this before clearing the failed attempt's exception.
    # Only the final attempt receives a normal RSpec result notification.
    def retry(example)
      return unless example.exception

      Buildkite::TestCollector::ProgramStatus.failure { [example.full_description, example.exception] }
    end

    def handle_example(notification)
      example = notification.example
      if example.execution_result.status == :failed
        marker = Buildkite::TestCollector::ProgramStatus.build { [example.full_description, notification.exception] }
        (@markers[example] ||= []) << marker if marker
      end

      trace = Buildkite::TestCollector.uploader.traces[example.id]
      # A failing before(:context) or an outer around hook that raises first
      # fails the example without entering our around(:each). The span is the
      # submission in OTLP mode, so start one now; it times the reporting
      # only, since the example never ran.
      if trace.nil? && Buildkite::TestCollector.otel_enabled? && example.execution_result.status == :failed
        trace = Buildkite::TestCollector::RSpecPlugin::Trace.new(
          example,
          history: {},
          location_prefix: Buildkite::TestCollector.location_prefix,
          external_id: Buildkite::TestCollector::UUID.v7,
        )
        trace.otel_span = Buildkite::TestCollector::OTel.start_test_span(test: trace)
      end
      return unless trace

      trace.example = example
      if example.execution_result.status == :failed
        begin
          trace.failure_reason, trace.failure_expanded = failure_info(notification)
        rescue StandardError => e
          warn "[buildkite-test_collector] Could not describe test failure: #{e.class}: #{e.message}"
        end
      end

      finish_otel_span(trace)

      unless Buildkite::TestCollector.otel_enabled?
        Buildkite::TestCollector.session.add_example_to_send_queue(example.id)
      end
    ensure
      if Buildkite::TestCollector.otel_enabled?
        Buildkite::TestCollector.uploader.traces.delete(example&.id)
      end
    end

    def start_dump(_notification)
      return if @markers.empty?

      # Decorate just one built-in console formatter, never a report file or
      # the shared notification that JSON and other formatters also receive.
      formatter = RSpec.configuration.formatters.find do |candidate|
        next unless candidate.instance_of?(RSpec::Core::Formatters::ProgressFormatter) ||
                    candidate.instance_of?(RSpec::Core::Formatters::DocumentationFormatter)

        stream = candidate.output
        stream = stream.output if stream.is_a?(RSpec::Core::OutputWrapper)
        (stream.equal?($stdout) || stream.equal?($stderr)) && Buildkite::TestCollector::ProgramStatus.enabled?(stream)
      end
      formatter.extend(FailureBlocks).buildkite_markers = @markers if formatter
    end

    def dump_summary(_notification)
      # A retry can recover before RSpec prints failures. Other formatters
      # may never print a native block at all.
      @markers.each_value { |attempts| attempts.each(&:write) }
      @markers.clear
      return if Buildkite::TestCollector.otel_enabled?

      Buildkite::TestCollector.session.send_remaining_data
      Buildkite::TestCollector.session.close
    end

    alias_method :example_passed, :handle_example
    alias_method :example_failed, :handle_example
    alias_method :example_pending, :handle_example

    private

    module FailureBlocks
      attr_writer :buildkite_markers

      def dump_failures(notification)
        return super if @buildkite_markers.empty?
        return if notification.failure_notifications.empty?

        section = +"\nFailures:\n"
        notification.failure_notifications.each_with_index do |failure, index|
          block = failure.fully_formatted(index + 1)
          attempts = @buildkite_markers[failure.example]
          marked = attempts&.last&.wrap(block)
          attempts.pop if marked
          section << (marked || block)
        end
        output.puts section
      end
    end

    def finish_otel_span(trace)
      return unless trace.otel_span

      Buildkite::TestCollector::OTel.finish_test_span(
        trace.otel_span,
        test: trace,
        end_timestamp: trace.otel_end_timestamp,
      )
      trace.otel_span = nil
    rescue StandardError => e
      warn "[buildkite-test_collector] Could not finish the OpenTelemetry test span: #{e.class}: #{e.message}"
    end

    MULTIPLE_ERRORS = [
      RSpec::Expectations::MultipleExpectationsNotMetError,
      RSpec::Core::MultipleExceptionError
    ]

    def blank?(string)
      string.nil? || string.strip.empty?
    end

    def failure_info(notification)
      failure_expanded = []

      if Buildkite::TestCollector::RSpecPlugin::Reporter::MULTIPLE_ERRORS.include?(notification.exception.class)
        failure_reason = notification.exception.summary
        notification.exception.all_exceptions.each do |exception|
          # an example with multiple failures doesn't give us a
          # separate message lines and backtrace object to send, so
          # I've reached into RSpec internals and duplicated the
          # construction of these
          message_lines = RSpec::Core::Formatters::ExceptionPresenter.new(exception, notification.example).colorized_message_lines

          failure_expanded << {
            expanded: format_message_lines(message_lines),
            backtrace:  RSpec.configuration.backtrace_formatter.format_backtrace(exception.backtrace)
          }
        end
      else
        message_lines = notification.colorized_message_lines
        failure_reason = strip_diff_colors(message_lines.shift)

        failure_expanded << {
          expanded:  format_message_lines(message_lines),
          backtrace: notification.formatted_backtrace
        }
      end

      return failure_reason, failure_expanded
    end

    def format_message_lines(message_lines)
      message_lines.map! { |l| strip_diff_colors(l) }
      # the first line is sometimes blank, depending on the error reported
      message_lines.shift if blank?(message_lines.first)
      # the last line is sometimes blank, depending on the error reported
      message_lines.pop if blank?(message_lines.last)
      message_lines
    end

    def strip_diff_colors(string)
      string.gsub(/\e\[([;\d]+)?m/, '')
    end
  end
end
