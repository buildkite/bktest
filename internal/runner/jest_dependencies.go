package runner

import (
	"crypto/rand"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"github.com/buildkite/bktest/v3/internal/plan"
	"github.com/buildkite/bktest/v3/internal/runnerplugin"
	"github.com/buildkite/bktest/v3/internal/runners/jest"
)

type DependencyReceipt struct {
	Selector string
	Result   TestStatus
	// FailedOnAnyAttempt remains true even when a later retry passes.
	FailedOnAnyAttempt bool
	RecorderVersions
	Files, Globs, Dirs []string
	RecorderMS         float64
	reasons            []string
	full               bool
	fileError          bool
}

type RecorderVersions struct {
	TestRunnerVersion string `json:"test_runner_version"`
	RuntimeVersion    string `json:"runtime_version"`
	RecorderVersion   string `json:"recorder_version"`
}

type FingerprintedReceipt struct {
	DependencyReceipt
	Fingerprints map[string]string
}

// Match the Jest recorder's escaping of literal path components.
var globLiteral = regexp.MustCompile(`[\\*?\[\]{}~]`)

// FingerprintJestDependencies snapshots the merged receipts after the last
// attempt. Keep the original records intact, including failures and retries.
func (r *RunResult) FingerprintJestDependencies(root string) map[string]FingerprintedReceipt {
	receipts := make(map[string]FingerprintedReceipt, len(r.Dependencies))
	s := newSnapshot(root)
	defer s.close()
	root, _ = filepath.Abs(root)
	prefix := strings.TrimSuffix(filepath.ToSlash(root), "/") + "/"
	globPrefix := globLiteral.ReplaceAllString(prefix, `\$0`)
	for _, d := range r.Dependencies {
		keys := []string{"runtime:node"}
		unreadable := false
		for kind, paths := range map[string][]string{"file:": d.Files, "dir:": d.Dirs} {
			for _, path := range paths {
				name, err := filepath.Rel(root, path)
				if err != nil || !filepath.IsLocal(name) || filepath.Clean(path) != path {
					unreadable = true
					continue
				}
				keys = append(keys, kind+filepath.ToSlash(name))
			}
		}
		for _, pattern := range d.Globs {
			name, ok := strings.CutPrefix(pattern, globPrefix)
			if !ok {
				unreadable = true
				continue
			}
			keys = append(keys, "glob:"+name)
		}
		values := s.values(keys)
		out := FingerprintedReceipt{*d, values}
		if unreadable || len(values) != len(keys) || (d.RuntimeVersion != "" && values["runtime:node"] != d.RuntimeVersion) {
			out.reasons = uniqueInputs(slices.Concat(d.IncompleteReasons(), []string{"unreadable_dependency"}))
		}
		receipts[d.Selector] = out
	}
	return receipts
}

// IncompleteReasons is empty only when at least one execution covered the
// whole file and none of the attempts lost coverage. Result is independent.
func (d *DependencyReceipt) IncompleteReasons() []string {
	if !d.full && len(d.reasons) == 0 {
		return []string{"no_record"}
	}
	return d.reasons
}

type jestRecord struct {
	Version    int
	TestRunner string `json:"test_runner"`
	RecorderVersions
	TestFile           string `json:"test_file"`
	PartialRun         *bool  `json:"partial_run"`
	Files, Globs, Dirs []string
	IncompleteReason   json.RawMessage `json:"incomplete_reason"`
	RecorderMS         float64         `json:"recorder_ms"`
}

// A previous job's full record must never cover a missing or filtered run.
func jestRecordDir(cmd *exec.Cmd) string {
	const key = "BUILDKITE_TEST_ENGINE_DEPENDENCY_RECORD_DIR"
	base := os.Getenv(key)
	if base == "" {
		base = "tmp/jest-depmap/records"
	}
	// The recorder creates the directory when it writes its first record.
	dir, err := filepath.Abs(filepath.Join(base, "attempt-"+rand.Text()))
	if err != nil {
		return ""
	}
	cmd.Env = environmentWithOverrides(cmd.Env, map[string]string{key: dir})
	return dir
}

func (r *RunResult) collectJestDependencies(dir string, cases []plan.TestCase, retry bool, reportPath string) {
	// An unreadable report leaves expected executions missing and incomplete.
	report, _ := jest.ReadReport(reportPath)
	if !retry {
		r.Dependencies = make(map[string]*DependencyReceipt)
	}
	reported := make(map[string]int)
	for _, selector := range runnerplugin.Paths(cases) {
		path, err := filepath.Abs(selector)
		if err != nil {
			continue
		}
		if !retry {
			r.Dependencies[path] = &DependencyReceipt{Selector: selector}
		}
		reported[path] = 0
	}

	for _, d := range r.Dependencies {
		d.Result = TestStatusUnknown
		if d.fileError {
			d.Result = TestStatusFailed
		}
	}
	r.setDependencyResults()

	// Jest retries by name and can visit other files in the original plan.
	runtimeErrors := 0
	for _, file := range report.TestResults {
		path := filepath.Clean(file.FileName)
		reported[path]++
		if file.Status != "failed" {
			continue
		}
		// A hook can fail even when every assertion passed.
		fileError := !slices.ContainsFunc(file.AssertionResults, func(a jest.Example) bool { return a.Status == "failed" })
		if fileError {
			runtimeErrors++
		}
		if d := r.Dependencies[path]; d != nil {
			d.Result = TestStatusFailed
			d.FailedOnAnyAttempt = true
			d.fileError = d.fileError || fileError
		}
	}
	recorded, invalid := r.readJestRecords(dir)
	for path, d := range r.Dependencies {
		count, expected := reported[path]
		if invalid || (expected && count == 0) || count != recorded[path] || report.NumRuntimeErrorTestSuites > runtimeErrors {
			d.reasons = append(d.reasons, "no_record")
		}
		d.Files = uniqueInputs(d.Files)
		d.Globs = uniqueInputs(d.Globs)
		d.Dirs = uniqueInputs(d.Dirs)
		d.reasons = uniqueInputs(d.reasons)
	}
}

func (r *RunResult) readJestRecords(dir string) (counts map[string]int, invalid bool) {
	counts = make(map[string]int)
	entries, err := os.ReadDir(dir)
	invalid = err != nil
	for _, entry := range entries {
		if filepath.Ext(entry.Name()) != ".json" {
			continue
		}
		data, err := os.ReadFile(filepath.Join(dir, entry.Name()))
		var record jestRecord
		if err != nil || json.Unmarshal(data, &record) != nil || record.Version != 1 || !filepath.IsAbs(record.TestFile) {
			// We can't safely attribute a corrupt or unknown format to one file.
			invalid = true
			continue
		}
		path := filepath.Clean(record.TestFile)
		if d := r.Dependencies[path]; d != nil {
			counts[path]++
			d.merge(record)
		}
	}
	return counts, invalid
}

// Use final assertion outcomes, including muted failures. A filtered
// retry's file status alone can hide a failure it didn't rerun.
func (r *RunResult) setDependencyResults() {
	root, err := os.Getwd()
	if err != nil {
		return
	}
	for _, test := range r.tests {
		d := r.Dependencies[filepath.Join(root, test.Path)]
		if d == nil {
			continue
		}
		switch test.Status {
		case TestStatusFailed:
			d.Result = TestStatusFailed
			d.FailedOnAnyAttempt = true
		case TestStatusPassed:
			if d.Result != TestStatusFailed {
				d.Result = TestStatusPassed
			}
		case TestStatusSkipped:
			if d.Result == TestStatusUnknown {
				d.Result = TestStatusSkipped
			}
		default:
			d.reasons = append(d.reasons, "no_record")
		}
	}
}

func uniqueInputs(inputs []string) []string {
	slices.Sort(inputs)
	return slices.Compact(inputs)
}

func (d *DependencyReceipt) merge(record jestRecord) {
	var reason string
	if json.Unmarshal(record.IncompleteReason, &reason) != nil || (reason == "" && string(record.IncompleteReason) != "null") {
		d.reasons = append(d.reasons, "no_record")
	} else if reason != "" {
		d.reasons = append(d.reasons, reason)
	}
	if record.TestRunner != "jest" || record.PartialRun == nil || record.TestRunnerVersion == "" ||
		record.RuntimeVersion == "" || record.RecorderVersion == "" || record.Dirs == nil || record.Globs == nil ||
		!slices.Contains(record.Files, record.TestFile) || (d.RecorderVersion != "" && d.RecorderVersions != record.RecorderVersions) {
		d.reasons = append(d.reasons, "no_record")
		return
	}
	for _, inputs := range [][]string{record.Files, record.Dirs, record.Globs} {
		for _, path := range inputs {
			if !filepath.IsAbs(path) || strings.ContainsRune(path, 0) {
				d.reasons = append(d.reasons, "no_record")
				return
			}
		}
	}
	d.RecorderVersions = record.RecorderVersions
	d.RecorderMS += record.RecorderMS
	d.full = d.full || !*record.PartialRun
	d.Files = append(d.Files, record.Files...)
	d.Globs = append(d.Globs, record.Globs...)
	d.Dirs = append(d.Dirs, record.Dirs...)
}
