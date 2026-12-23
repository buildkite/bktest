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

type DependencyEligibility struct {
	StatusCode int    `json:"-"`
	Reason     string `json:"reason"`
	Message    string `json:"message"`
}

func (c *Client) DependencyUploadEligibility(ctx context.Context, token string) (DependencyEligibility, error) {
	url := strings.TrimRight(c.UploadBaseURL, "/") + "/v1/dependencies/eligibility"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return DependencyEligibility{}, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	client := *c.httpClient
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	resp, err := client.Do(req)
	if err != nil {
		return DependencyEligibility{}, err
	}
	defer resp.Body.Close()
	var eligibility DependencyEligibility
	status := resp.StatusCode
	if (status >= 400 && status < 500 && status != http.StatusNotFound) || status == http.StatusServiceUnavailable {
		if json.NewDecoder(io.LimitReader(resp.Body, 4096)).Decode(&eligibility) != nil {
			eligibility = DependencyEligibility{}
		}
	}
	eligibility.StatusCode = status
	return eligibility, ctx.Err()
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
