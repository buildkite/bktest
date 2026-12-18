package command

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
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
		return nil
	}
	// Test Engine checks the signed branch claim against the suite's OIDC policy.
	// Skip branches it will refuse before fingerprinting and sending the map.
	branches := os.Getenv("BUILDKITE_TEST_ENGINE_DEPENDENCY_BRANCHES")
	if branches == "" {
		branches = os.Getenv("BUILDKITE_PIPELINE_DEFAULT_BRANCH")
	}
	trusted := slices.ContainsFunc(strings.Split(branches, ","), func(branch string) bool {
		return strings.TrimSpace(branch) == cfg.Branch
	})
	source := os.Getenv("BUILDKITE_SOURCE")
	pr := os.Getenv("BUILDKITE_PULL_REQUEST")
	if !cfg.OIDC || cfg.JobID == "" || cfg.Branch == "" || !trusted ||
		(source != "webhook" && source != "schedule") || os.Getenv("BUILDKITE_TAG") != "" || (pr != "" && pr != "false") {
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
