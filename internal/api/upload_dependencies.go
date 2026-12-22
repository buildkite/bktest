package api

import (
	"bytes"
	"context"
	"fmt"
	"net/http"
	"strings"
)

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
