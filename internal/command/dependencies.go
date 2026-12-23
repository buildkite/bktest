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
	if uploadableBuild(cfg) && canUploadJestDependencies(ctx, client, cfg) {
		return
	}
	if cfg.TestProcessEnv == nil {
		cfg.TestProcessEnv = make(map[string]string)
	}
	cfg.TestProcessEnv[flag] = "0"
}

func uploadableBuild(cfg *config.Config) bool {
	source := os.Getenv("BUILDKITE_SOURCE")
	pr := os.Getenv("BUILDKITE_PULL_REQUEST")
	return cfg.OIDC && cfg.JobID != "" && cfg.Branch != "" &&
		(source == "webhook" || source == "schedule") && os.Getenv("BUILDKITE_TAG") == "" && (pr == "" || pr == "false")
}

var dependencyRefusalFixes = map[string]string{
	"feature_disabled":      "ask Buildkite support to enable dependency uploads",
	"scope_not_in_policy":   "grant write_test_dependencies to trusted jobs",
	"shadowed_grant":        "move the write_test_dependencies grant above broader statements",
	"not_buildkite_job":     "use a Buildkite job OIDC token",
	"organization_mismatch": "use a suite in the job's organization",
	"opt_out":               "ask Buildkite support to re-enable Test Engine",
	"usage_limit":           "check your test execution limit",
}

func canUploadJestDependencies(ctx context.Context, client *api.Client, cfg *config.Config) bool {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	err := checkJestDependencyUpload(ctx, client, cfg)
	if err == nil {
		return true
	}
	const skipped = "Skipping Jest dependency recording: "
	var refusal *api.DependencyRefusal
	if errors.As(err, &refusal) {
		if fix, ok := dependencyRefusalFixes[refusal.Reason]; ok {
			printWarning(os.Stderr, skipped+refusal.Reason+"; "+fix+".")
			return false
		}
	}
	detail := err.Error()
	if strings.ContainsAny(detail, "\r\n\x1b") {
		detail = fmt.Sprintf("%q", detail)
	}
	fmt.Fprintln(os.Stderr, skipped+detail)
	return false
}

func checkJestDependencyUpload(ctx context.Context, client *api.Client, cfg *config.Config) error {
	token := cfg.UploadToken
	if !cfg.UploadTokenIsOIDC {
		var err error
		if token, err = cfg.RequestOIDCToken(ctx); err != nil {
			return fmt.Errorf("could not get a job OIDC token: %w", err)
		}
	}
	return client.CheckDependencyUpload(ctx, token)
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
