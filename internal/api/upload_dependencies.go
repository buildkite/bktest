package api

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
)

type DependencyRefusal struct {
	StatusCode int    `json:"-"`
	Reason     string `json:"reason"`
	Message    string `json:"message"`
}

func (r *DependencyRefusal) Error() string {
	if r.Reason == "" {
		return fmt.Sprintf("upload refused (HTTP %d): %q", r.StatusCode, r.Message)
	}
	return fmt.Sprintf("upload refused (%s)", r.Reason)
}

// CheckDependencyUpload returns nil when Test Engine would accept this job's dependency upload.
func (c *Client) CheckDependencyUpload(ctx context.Context, token string) error {
	url := strings.TrimRight(c.UploadBaseURL, "/") + "/v1/dependencies/eligibility"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	client := *c.httpClient
	// The auth transport would add the API token back after a redirect strips Authorization.
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	status := resp.StatusCode
	if status == http.StatusNoContent {
		return nil
	}

	refusal := DependencyRefusal{StatusCode: status}
	if (status >= 400 && status < 500 && status != http.StatusNotFound) || status == http.StatusServiceUnavailable {
		if err := json.NewDecoder(io.LimitReader(resp.Body, 4096)).Decode(&refusal); err != nil {
			refusal = DependencyRefusal{StatusCode: status}
		}
	}
	if status == http.StatusUnauthorized {
		refusal.Reason = ""
		return &refusal
	}
	if refusal.Reason != "" && (status != http.StatusServiceUnavailable || refusal.Reason == "uploads_disabled") {
		return &refusal
	}
	return fmt.Errorf("eligibility check returned %s", resp.Status)
}

// UploadDependencies sends one gzip member. Retrying a POST can store a duplicate map.
func (c *Client) UploadDependencies(ctx context.Context, token string, body []byte) error {
	url := strings.TrimRight(c.UploadBaseURL, "/") + "/v1/dependencies"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/x-ndjson")
	req.Header.Set("Content-Encoding", "gzip")
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusAccepted {
		return fmt.Errorf("dependency upload returned %s", resp.Status)
	}
	return nil
}
