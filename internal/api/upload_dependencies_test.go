package api

import (
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
)

func TestUploadDependenciesRetriesServerErrors(t *testing.T) {
	original := initialDelay
	initialDelay = time.Millisecond
	t.Cleanup(func() { initialDelay = original })

	for _, tc := range []struct {
		name     string
		statuses []int
		want     string
	}{
		{"recovers", []int{503, 502, 202}, ""},
		{"gives up", []int{500, 502, 503}, "dependency upload returned 503 Service Unavailable: Try later (test_code)"},
		{"refused", []int{413}, "dependency upload returned 413 Request Entity Too Large: Try later (test_code)"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var bodies []string
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				body, err := io.ReadAll(r.Body)
				assert.NoError(t, err)
				bodies = append(bodies, string(body))
				w.WriteHeader(tc.statuses[len(bodies)-1])
				_, _ = io.WriteString(w, `{"message":"Try later","code":"test_code"}`)
			}))
			defer server.Close()

			client := NewClient(ClientConfig{UploadBaseURL: server.URL})
			err := client.UploadDependencies(t.Context(), "token", []byte("map"))
			if tc.want == "" {
				assert.NoError(t, err)
			} else {
				assert.EqualError(t, err, tc.want)
			}
			assert.Len(t, bodies, len(tc.statuses))
			for _, body := range bodies {
				assert.Equal(t, "map", body)
			}
		})
	}
}
