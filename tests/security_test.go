package tests

import (
	"net/http"
	"net/http/httptest"
	"testing"

	serverpkg "sonnet/src/server"
	workspacepkg "sonnet/src/workspace"
)

func TestServerRejectsUntrustedHostOriginAndToken(t *testing.T) {
	workspace, err := workspacepkg.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	app, err := serverpkg.New(serverpkg.Config{
		Workspace: workspace,
		Token:     "expected-token",
		Version:   "test",
		StateDir:  t.TempDir(),
	})
	if err != nil {
		t.Fatal(err)
	}

	request := httptest.NewRequest(http.MethodGet, "/api/editor/session", nil)
	request.Host = "evil.example:4810"
	request.Header.Set("Authorization", "Bearer expected-token")
	response := httptest.NewRecorder()
	app.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusForbidden {
		t.Fatalf("untrusted Host status = %d", response.Code)
	}

	request = httptest.NewRequest(http.MethodGet, "/api/editor/session", nil)
	request.Host = "127.0.0.1:4810"
	request.Header.Set("Origin", "http://evil.example")
	request.Header.Set("Authorization", "Bearer expected-token")
	response = httptest.NewRecorder()
	app.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusForbidden {
		t.Fatalf("cross-origin status = %d", response.Code)
	}

	request = httptest.NewRequest(http.MethodGet, "/api/editor/session", nil)
	request.Host = "127.0.0.1:4810"
	request.Header.Set("Authorization", "Bearer wrong-token")
	response = httptest.NewRecorder()
	app.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusUnauthorized {
		t.Fatalf("wrong token status = %d", response.Code)
	}

	request = httptest.NewRequest(http.MethodGet, "/assets/workers/missing.js", nil)
	request.Host = "127.0.0.1:4810"
	response = httptest.NewRecorder()
	app.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusNotFound {
		t.Fatalf("missing asset status = %d, want 404", response.Code)
	}
}
