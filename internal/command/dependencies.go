package command

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/buildkite/bktest/v3/internal/api"
	"github.com/buildkite/bktest/v3/internal/config"
	"github.com/buildkite/bktest/v3/internal/runner"
	"github.com/buildkite/bktest/v3/internal/version"
)

// FetchDependencyFingerprints is experimental. Only explicit callers fetch keys;
// recording dependencies does not opt a build into reading them.
func FetchDependencyFingerprints(ctx context.Context, client *api.Client, suiteSlug, variant, locationPrefix string) (map[string]string, error) {
	// Don't spend the full plan retry budget on an optional lookup.
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	keys, err := client.FetchDependencyKeys(ctx, suiteSlug, variant, locationPrefix)
	if err != nil {
		return nil, err
	}
	if len(keys) == 0 {
		return map[string]string{}, nil
	}
	root, err := checkoutRoot()
	if err != nil {
		return nil, err
	}
	return runner.FingerprintDependencies(root, keys), nil
}

const resultHistoryStrategy = "result_history"

func dependencyPlanInputs(ctx context.Context, client *api.Client, cfg *config.Config) *api.DependencyMapParams {
	fingerprints, err := FetchDependencyFingerprints(ctx, client, cfg.SuiteSlug, "", cfg.LocationPrefix)
	if err != nil || len(fingerprints) == 0 {
		printWarning(os.Stderr, "No usable dependency fingerprints. Requesting the full suite.")
		return nil
	}
	return &api.DependencyMapParams{Fingerprints: fingerprints}
}

func configureJestRecording(cfg *config.Config) bool {
	const flag = "BUILDKITE_TEST_ENGINE_UPLOAD_DEPENDENCIES"
	if cfg.TestRunner != "jest" || os.Getenv(flag) != "1" {
		return false
	}
	source := os.Getenv("BUILDKITE_SOURCE")
	pr := os.Getenv("BUILDKITE_PULL_REQUEST")
	var reason string
	switch {
	case pr != "" && pr != "false":
		reason = "this is a pull request build"
	case os.Getenv("BUILDKITE_TAG") != "":
		reason = "this is a tag build"
	case source != "webhook" && source != "schedule":
		reason = fmt.Sprintf("the build was not triggered by a push or schedule (BUILDKITE_SOURCE=%q)", source)
	case !cfg.OIDC:
		reason = "Buildkite OIDC is disabled"
	case cfg.JobID == "":
		reason = "BUILDKITE_JOB_ID is missing"
	case cfg.Branch == "":
		reason = "BUILDKITE_BRANCH is missing"
	default:
		if strings.TrimSpace(os.Getenv("BUILDKITE_TEST_ENGINE_DEPENDENCY_GLOBAL_FILES")) != "" {
			fmt.Fprintln(os.Stderr, "Buildkite Test Engine Client: BUILDKITE_TEST_ENGINE_DEPENDENCY_GLOBAL_FILES replaces the built-in shared files, including lockfiles, package.json and the Jest, Babel and TypeScript configs. Only the listed files are tracked as shared inputs.")
		}
		return true
	}
	fmt.Fprintf(os.Stderr, "Buildkite Test Engine Client: Skipping Jest dependency upload: %s.\n", reason)
	if cfg.TestProcessEnv == nil {
		cfg.TestProcessEnv = make(map[string]string)
	}
	cfg.TestProcessEnv[flag] = "0"
	return false
}

func hasDependencyResult(result *runner.RunResult) bool {
	for _, receipt := range result.Dependencies {
		if receipt.Result == runner.TestStatusPassed || receipt.Result == runner.TestStatusFailed {
			return true
		}
	}
	return false
}

func uploadDependencies(ctx context.Context, client *api.Client, cfg *config.Config, result *runner.RunResult, prefix string) error {
	if !hasDependencyResult(result) {
		stats := result.Statistics()
		if stats.PassedOnFirstRun+stats.PassedOnRetry+stats.MutedPassed+stats.Failed+stats.MutedFailed > 0 {
			fmt.Fprintln(os.Stderr, "Buildkite Test Engine Client: Warning: No Jest dependencies uploaded because reported test files did not match planned files. Check for symlinks or different checkout paths.")
		}
		return nil
	}

	root, err := checkoutRoot()
	if err != nil {
		return err
	}
	receipts := result.FingerprintJestDependencies(root)
	var incomplete, withResult, noRecord int
	var sawRecord bool
	for _, receipt := range receipts {
		reasons := receipt.IncompleteReasons()
		if len(reasons) > 0 {
			incomplete++
		}
		sawRecord = sawRecord || receipt.RecorderVersion != ""
		if receipt.Result == runner.TestStatusPassed || receipt.Result == runner.TestStatusFailed {
			withResult++
			if slices.Contains(reasons, "no_record") {
				noRecord++
			}
		}
	}
	if withResult > 0 && noRecord*10 >= withResult*9 {
		message := fmt.Sprintf("Jest dependency recording was incomplete for %d of %d test files with results (no_record).", noRecord, withResult)
		if !sawRecord {
			message += " Check that Jest uses buildkite-test-collector/jest/runtime from buildkite-test-collector 1.18.0 or newer (1.18.0-beta.1 also works)."
		}
		fmt.Fprintf(os.Stderr, "Buildkite Test Engine Client: Warning: %s\n", message)
	}
	body, err := dependencyMap(receipts, prefix)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	// Collector and API tokens may be static. Only a job token proves provenance.
	token, err := cfg.RequestOIDCToken(ctx)
	if err != nil {
		return err
	}
	if token == "" {
		return errors.New("a Buildkite job OIDC token is required for dependency uploads")
	}
	if err := client.UploadDependencies(ctx, token, body); err != nil {
		return err
	}
	fmt.Fprintf(os.Stderr, "Buildkite Test Engine Client: Uploaded dependencies for %d test files (%d incomplete)\n", len(receipts), incomplete)
	return nil
}

// The exit status ignores upload failures, so the annotation is what makes them visible.
func reportDependencyUploadFailure(ctx context.Context, cfg *config.Config, uploadErr error) {
	fmt.Fprintf(os.Stderr, "Buildkite Test Engine Client: Warning: could not upload test dependencies: %v\n", uploadErr)
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	body := fmt.Sprintf("**A Jest dependency upload failed, so Test Engine didn't store its dependencies.** Test results aren't affected.\n\n"+
		"`%v`\n\nSee [Upload dependencies](https://github.com/buildkite/bktest/blob/main/docs/jest.md#upload-dependencies).", uploadErr)
	cmd := exec.CommandContext(ctx, cfg.BuildkiteAgentCommand, "annotate", "--style", "warning", "--context", "bktest-dependency-upload", body) //nolint:gosec
	if output, err := cmd.CombinedOutput(); err != nil {
		fmt.Fprintf(os.Stderr, "Buildkite Test Engine Client: Warning: could not annotate the build: %v: %s\n", err, bytes.TrimSpace(output))
	}
}

// Inside Docker, BUILDKITE_BUILD_CHECKOUT_PATH can be the host's path. Use the
// repository root instead, so lockfiles above a workspace stay fingerprinted.
func checkoutRoot() (string, error) {
	cwd, err := os.Getwd()
	if err != nil {
		return "", err
	}
	if root := os.Getenv("BUILDKITE_BUILD_CHECKOUT_PATH"); root != "" {
		if rel, err := filepath.Rel(root, cwd); err == nil && filepath.IsLocal(rel) {
			return root, nil
		}
	}
	for dir := cwd; ; dir = filepath.Dir(dir) {
		if _, err := os.Stat(filepath.Join(dir, ".git")); err == nil {
			return dir, nil
		}
		if dir == filepath.Dir(dir) {
			return "", errors.New("couldn't find the repository root to fingerprint dependencies")
		}
	}
}

func dependencyMap(receipts map[string]runner.FingerprintedReceipt, prefix string) ([]byte, error) {
	selectors := slices.Sorted(maps.Keys(receipts))
	fingerprints := make(map[string]string)
	var recorderVersion string
	for _, selector := range selectors {
		r := receipts[selector]
		maps.Copy(fingerprints, r.Fingerprints)
		if recorderVersion == "" {
			recorderVersion = r.RecorderVersion
		}
	}

	var buf bytes.Buffer
	w := gzip.NewWriter(&buf)
	enc := json.NewEncoder(w)
	if err := enc.Encode(map[string]string{
		"_type": "metadata", "schema_version": "buildkite.tests.dependencies.upload.v1",
		"producer": "bktest", "producer_version": version.Version, "test_runner": "jest",
		"recorder_version": recorderVersion, "location_prefix": prefix,
	}); err != nil {
		return nil, err
	}
	if err := enc.Encode(map[string]any{"_type": "fingerprints", "fingerprints": fingerprints}); err != nil {
		return nil, err
	}
	for _, selector := range selectors {
		r := receipts[selector]
		keys := slices.AppendSeq([]string{}, maps.Keys(r.Fingerprints))
		slices.Sort(keys)
		record := map[string]any{
			"_type": "record", "selector": selector, "failed_on_any_attempt": r.FailedOnAnyAttempt,
			"dependency_keys":   keys,
			"incomplete_reason": strings.Join(r.IncompleteReasons(), ","),
		}
		// v1 ignores missing results but rejects the entire upload for other statuses.
		if r.Result == runner.TestStatusPassed || r.Result == runner.TestStatusFailed {
			record["result"] = r.Result
		}
		if err := enc.Encode(record); err != nil {
			return nil, err
		}
	}
	if err := w.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
