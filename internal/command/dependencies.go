package command

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"os"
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

func configureJestRecording(ctx context.Context, client *api.Client, cfg *config.Config) {
	const flag = "BUILDKITE_TEST_ENGINE_RECORD_DEPENDENCIES"
	if cfg.TestRunner != "jest" || os.Getenv(flag) != "1" {
		return
	}
	// Outside Buildkite, keep recording locally without requiring job credentials.
	if cfg.JobID == "" && os.Getenv("BUILDKITE") != "true" {
		return
	}
	source := os.Getenv("BUILDKITE_SOURCE")
	pr := os.Getenv("BUILDKITE_PULL_REQUEST")
	if cfg.OIDC && cfg.JobID != "" && cfg.Branch != "" &&
		(source == "webhook" || source == "schedule") && os.Getenv("BUILDKITE_TAG") == "" && (pr == "" || pr == "false") &&
		canUploadJestDependencies(ctx, client, cfg) {
		return
	}
	if cfg.TestProcessEnv == nil {
		cfg.TestProcessEnv = make(map[string]string)
	}
	cfg.TestProcessEnv[flag] = "0"
}

func canUploadJestDependencies(ctx context.Context, client *api.Client, cfg *config.Config) bool {
	const skipped = "Skipping Jest dependency recording: "
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	token := cfg.UploadToken
	if !cfg.UploadTokenIsOIDC {
		var err error
		token, err = cfg.RequestOIDCToken(ctx)
		if err != nil || token == "" {
			fmt.Fprintln(os.Stderr, skipped+"could not get a Buildkite job OIDC token to check upload eligibility.")
			return false
		}
	}
	eligibility, err := client.DependencyUploadEligibility(ctx, token)
	status, reason := eligibility.StatusCode, eligibility.Reason
	switch {
	case err != nil:
		fmt.Fprintln(os.Stderr, skipped+"could not check upload eligibility.")
	case status == http.StatusNoContent:
		return true
	case status == http.StatusUnauthorized:
		if eligibility.Message == "" {
			fmt.Fprintln(os.Stderr, skipped+"upload refused (HTTP 401).")
		} else {
			fmt.Fprintf(os.Stderr, "%supload refused (HTTP 401): %q\n", skipped, eligibility.Message)
		}
	case status == http.StatusServiceUnavailable && reason == "uploads_disabled":
		fmt.Fprintln(os.Stderr, skipped+"uploads are temporarily disabled (uploads_disabled).")
	case status >= 400 && status < 500 && status != http.StatusNotFound:
		var fix string
		switch reason {
		case "untrusted_by_policy", "pull_request_build", "tag_build", "untrusted_build_source":
			fmt.Fprintln(os.Stderr, skipped+"upload refused ("+reason+").")
			return false
		case "feature_disabled":
			fix = "enable dependency uploads for your organization"
		case "scope_not_in_policy":
			fix = "grant write_test_dependencies to trusted jobs in the suite's OIDC policy"
		case "shadowed_grant":
			fix = "move the statement granting write_test_dependencies above broader statements in the suite's OIDC policy"
		case "not_buildkite_job":
			fix = "use a Buildkite job OIDC token"
		case "organization_mismatch":
			fix = "check the job and suite belong to the same organization"
		case "opt_out":
			fix = "contact Buildkite support to re-enable Test Engine for your organization"
		case "usage_limit":
			fix = "review your Test Engine plan's test execution limit"
		}
		if fix != "" {
			printWarning(os.Stderr, skipped+"upload refused ("+reason+"); "+fix+".")
			return false
		}
		fallthrough
	default:
		fmt.Fprintf(os.Stderr, "%supload eligibility is unknown (HTTP %d).\n", skipped, status)
	}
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
	if cfg.JobID == "" || !hasDependencyResult(result) {
		return nil
	}

	root, err := checkoutRoot()
	if err != nil {
		return err
	}
	body, err := dependencyMap(result.FingerprintJestDependencies(root), prefix)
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
	return client.UploadDependencies(ctx, token, body)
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
