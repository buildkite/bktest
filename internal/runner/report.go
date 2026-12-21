package runner

import (
	"errors"
	"fmt"
	"os/exec"
	"slices"

	"github.com/buildkite/bktest/v3/internal/runnerplugin"
	"github.com/buildkite/bktest/v3/internal/runners"
)

type ReportedTest = runnerplugin.BatchTest
type ParsedReport = runnerplugin.ParseBatchReportResponse

// Persistent runners identify reports by format, independently of the
// configured test command and the format used for uploads.
func ParsePoolReport(format string, data []byte) (ParsedReport, runnerplugin.PoolSupport, error) {
	for _, newHandler := range runners.Builtin {
		h, ok := newHandler().(runnerplugin.PoolRunner)
		if !ok {
			continue
		}
		support := h.PoolSupport()
		if slices.Contains(support.ReportFormats, format) {
			report, err := h.ParseBatchReport(runnerplugin.ParseBatchReportRequest{Format: format, Data: data})
			return report, support, err
		}
	}
	return ParsedReport{}, runnerplugin.PoolSupport{}, fmt.Errorf("unsupported runner report format %q", format)
}

// CheckBatchExit rejects command failures that the native report can't explain.
// An unreadable report errors the batch when its result is absorbed.
func (p *PluginRunner) CheckBatchExit(data []byte, exitErr error) error {
	if exitErr == nil {
		return nil
	}
	report, support, err := ParsePoolReport(p.BatchReportFormat(), data)
	var exit *exec.ExitError
	if support.FailureExitCode != 0 && errors.As(exitErr, &exit) && exit.ExitCode() != support.FailureExitCode {
		return fmt.Errorf("%s exited with %w", p.Name(), exitErr)
	}
	if err == nil && !report.ErrorsOutsideTests && len(report.ErroredFiles) == 0 && !slices.ContainsFunc(report.Tests, func(test ReportedTest) bool { return test.Status == TestStatusFailed }) {
		return fmt.Errorf("%s exited with %w but reported no failed tests", p.Name(), exitErr)
	}
	return nil
}

func (p *PluginRunner) MultiProcessRunner() (MultiProcessRunner, bool) {
	processes, ok := p.newHandler().(MultiProcessRunner)
	return processes, ok
}

// RecordRetryNames keeps the original suite boundaries for pool retries,
// which don't go through Run and InterpretAttempt.
func (p *PluginRunner) RecordRetryNames(data []byte) {
	if h, ok := p.newHandler().(runnerplugin.RetryNameRecorder); ok {
		_ = h.RecordRetryNames(p.info.RetryNames, data)
	}
}
