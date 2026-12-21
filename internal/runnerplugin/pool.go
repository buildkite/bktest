package runnerplugin

import "strings"

type PoolSupport struct {
	Command, Persistent               bool
	ReportFormats                     []string
	RequiresResultPath                bool
	PlanSplitError, CommandSplitError string
	CommandError                      func(command string, persistent bool) string
	// FailureExitCode, when nonzero, is the only nonzero exit that can
	// be explained by failed tests in a command's report.
	FailureExitCode int

	// Overrides for frameworks whose selectors differ from the defaults.
	MatchTest   func(TestCase, BatchTest, bool) bool
	ExampleFile func(TestCase) string
	// Related retries ran as a side effect, not as the requested example.
	RelatedRetry       func(TestCase, BatchTest) bool
	RequireFileResults bool
}

func (test BatchTest) Key() string {
	c := test.TestCase
	if c.Identifier != "" {
		return c.Identifier
	}
	if c.Scope != "" || c.Name != "" {
		return strings.Join([]string{test.Selector, c.Scope, c.Name}, "\x00")
	}
	if c.Path != "" {
		return c.Path
	}
	return test.Location
}

func (p PoolSupport) MatchesFile(d TestCase, file string) bool {
	target := d.Path
	if d.Format == FormatSelector {
		target = d.Value
	} else if d.Format == FormatExample && p.ExampleFile != nil {
		target = p.ExampleFile(d)
	}
	return strings.TrimPrefix(target, "./") == file
}

func (p PoolSupport) Matches(d TestCase, test BatchTest, retry bool) bool {
	if p.MatchTest != nil {
		return p.MatchTest(d, test, retry)
	}
	return MatchesTest(d, test)
}

// MatchesTest compares a dispatched selector with a native report entry.
func MatchesTest(d TestCase, test BatchTest) bool {
	c := test.TestCase
	if d.Format == FormatExample && (d.Scope != "" || d.Name != "") {
		// Runners without IDs can repeat a name across files.
		return d.Scope == c.Scope && d.Name == c.Name && (c.Identifier != "" || d.Path == "" || d.Path == c.Path)
	}
	target := d.Path
	if d.Format == FormatExample && d.Identifier != "" {
		target = d.Identifier
	} else if d.Format == FormatSelector {
		target = d.Value
	}
	target = strings.TrimPrefix(target, "./")
	return target != "" && ((d.Format != FormatExample && target == test.Selector) || target == c.Identifier || target == c.Path || target == test.Location)
}
