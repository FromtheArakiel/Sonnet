package tests

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	serverpkg "sonnet/src/server"
	workspacepkg "sonnet/src/workspace"
)

func TestEditorSessionAndFileOperationAPI(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "README.md"), []byte("# Sonnet\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	workspace, err := workspacepkg.Open(root)
	if err != nil {
		t.Fatal(err)
	}
	app, err := serverpkg.New(serverpkg.Config{
		Workspace: workspace,
		Token:     "secret",
		Version:   "test",
		StateDir:  t.TempDir(),
	})
	if err != nil {
		t.Fatal(err)
	}

	response := performJSON(t, app, http.MethodPut, "/api/editor/session", map[string]any{
		"tabs":   []string{"README.md"},
		"active": "README.md",
		"settings": map[string]any{
			"markdownLayout": "split",
			"scrollSync":     true,
		},
	})
	if response.Code != http.StatusOK {
		t.Fatalf("session update status = %d: %s", response.Code, response.Body.String())
	}
	var session struct {
		Active   string   `json:"active"`
		Tabs     []string `json:"tabs"`
		Settings struct {
			MarkdownLayout string `json:"markdownLayout"`
		} `json:"settings"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &session); err != nil {
		t.Fatal(err)
	}
	if session.Active != "README.md" || session.Settings.MarkdownLayout != "split" {
		t.Fatalf("unexpected session response: %#v", session)
	}

	response = performJSON(t, app, http.MethodPost, "/api/files/move", map[string]any{
		"from": "README.md",
		"to":   "docs/readme.md",
	})
	if response.Code != http.StatusOK {
		t.Fatalf("move status = %d: %s", response.Code, response.Body.String())
	}
	if app.EditorSnapshot().Active != "docs/readme.md" {
		t.Fatalf("editor session was not renamed: %#v", app.EditorSnapshot())
	}
	if _, err := os.Stat(filepath.Join(root, "docs", "readme.md")); err != nil {
		t.Fatalf("moved file missing: %v", err)
	}

	response = performJSON(t, app, http.MethodDelete, "/api/files?path=docs/readme.md", nil)
	if response.Code != http.StatusOK {
		t.Fatalf("delete status = %d: %s", response.Code, response.Body.String())
	}
	if app.EditorSnapshot().Active != "" {
		t.Fatalf("deleted document remains active: %#v", app.EditorSnapshot())
	}
}

func TestWriteConflictIncludesCurrentMetadata(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, "note.txt")
	if err := os.WriteFile(path, []byte("original"), 0o644); err != nil {
		t.Fatal(err)
	}
	workspace, err := workspacepkg.Open(root)
	if err != nil {
		t.Fatal(err)
	}
	app, err := serverpkg.New(serverpkg.Config{
		Workspace: workspace,
		Token:     "secret",
		Version:   "test",
		StateDir:  t.TempDir(),
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("external"), 0o644); err != nil {
		t.Fatal(err)
	}
	response := performJSON(t, app, http.MethodPut, "/api/files", map[string]any{
		"path":     "note.txt",
		"content":  "browser",
		"revision": "stale",
	})
	if response.Code != http.StatusConflict {
		t.Fatalf("conflict status = %d: %s", response.Code, response.Body.String())
	}
	var payload struct {
		Code     string                `json:"code"`
		Metadata workspacepkg.FileInfo `json:"metadata"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if payload.Code != "conflict" || payload.Metadata.Encoding != "utf-8" {
		t.Fatalf("unexpected conflict payload: %#v", payload)
	}
}

func TestOpenLocalFileAndFolderAtRuntime(t *testing.T) {
	initialRoot := t.TempDir()
	secondRoot := t.TempDir()
	targetPath := filepath.Join(secondRoot, "opened.txt")
	if err := os.WriteFile(targetPath, []byte("opened from runtime switch\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	workspace, err := workspacepkg.Open(initialRoot)
	if err != nil {
		t.Fatal(err)
	}
	app, err := serverpkg.New(serverpkg.Config{
		Workspace: workspace,
		Token:     "secret",
		Version:   "test",
		StateDir:  t.TempDir(),
	})
	if err != nil {
		t.Fatal(err)
	}

	response := performJSON(t, app, http.MethodPost, "/api/workspace/open", map[string]any{
		"path": targetPath,
	})
	if response.Code != http.StatusOK {
		t.Fatalf("open file status = %d: %s", response.Code, response.Body.String())
	}
	snapshot := app.EditorSnapshot()
	if snapshot.Active != "opened.txt" || len(snapshot.Tabs) != 1 {
		t.Fatalf("opened-file session = %#v", snapshot)
	}
	response = performJSON(t, app, http.MethodGet, "/api/files?path=opened.txt", nil)
	if response.Code != http.StatusOK || !bytes.Contains(response.Body.Bytes(), []byte("runtime switch")) {
		t.Fatalf("switched workspace file response = %d: %s", response.Code, response.Body.String())
	}

	response = performJSON(t, app, http.MethodPost, "/api/workspace/open", map[string]any{
		"path": initialRoot,
	})
	if response.Code != http.StatusOK {
		t.Fatalf("open folder status = %d: %s", response.Code, response.Body.String())
	}
	session := performJSON(t, app, http.MethodGet, "/api/session", nil)
	var sessionPayload struct {
		Workspace string `json:"workspace"`
	}
	if err := json.Unmarshal(session.Body.Bytes(), &sessionPayload); err != nil {
		t.Fatal(err)
	}
	if session.Code != http.StatusOK || sessionPayload.Workspace != initialRoot {
		t.Fatalf("session did not switch folder: %d %#v", session.Code, sessionPayload)
	}
}

func TestServerCanStartWithoutWorkspaceAndOpenOneLater(t *testing.T) {
	app, err := serverpkg.New(serverpkg.Config{
		Workspace: nil,
		Token:     "secret",
		Version:   "test",
		StateDir:  t.TempDir(),
	})
	if err != nil {
		t.Fatal(err)
	}
	response := performJSON(t, app, http.MethodGet, "/api/session", nil)
	var session struct {
		Workspace string `json:"workspace"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &session); err != nil {
		t.Fatal(err)
	}
	if session.Workspace != "" {
		t.Fatalf("initial workspace = %q, want empty", session.Workspace)
	}
	response = performJSON(t, app, http.MethodGet, "/api/workspace/tree?path=", nil)
	if response.Code != http.StatusConflict {
		t.Fatalf("tree without workspace status = %d", response.Code)
	}

	folder := t.TempDir()
	response = performJSON(t, app, http.MethodPost, "/api/workspace/open", map[string]any{
		"path": folder,
	})
	if response.Code != http.StatusOK {
		t.Fatalf("open folder status = %d: %s", response.Code, response.Body.String())
	}
	response = performJSON(t, app, http.MethodGet, "/api/workspace/tree?path=", nil)
	if response.Code != http.StatusOK {
		t.Fatalf("tree after open status = %d: %s", response.Code, response.Body.String())
	}
}

func TestServeStopsWhileEventStreamIsOpen(t *testing.T) {
	root := t.TempDir()
	workspace, err := workspacepkg.Open(root)
	if err != nil {
		t.Fatal(err)
	}
	app, err := serverpkg.New(serverpkg.Config{
		Workspace: workspace,
		Token:     "secret",
		Version:   "test",
		StateDir:  t.TempDir(),
	})
	if err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	served := make(chan error, 1)
	go func() {
		served <- app.Serve(ctx, listener)
	}()

	stream, err := http.Get("http://" + listener.Addr().String() + "/api/events?token=secret")
	if err != nil {
		cancel()
		t.Fatal(err)
	}
	defer stream.Body.Close()
	_, _ = io.ReadFull(stream.Body, make([]byte, 1))
	cancel()

	select {
	case err := <-served:
		if err != nil {
			t.Fatalf("Serve returned %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Serve did not stop while an SSE client was connected")
	}
}

func performJSON(t *testing.T, app *serverpkg.Server, method, target string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var encoded bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&encoded).Encode(body); err != nil {
			t.Fatal(err)
		}
	}
	request := httptest.NewRequest(method, target, &encoded)
	request.Host = "127.0.0.1:4810"
	request.Header.Set("Authorization", "Bearer secret")
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	response := httptest.NewRecorder()
	app.Handler().ServeHTTP(response, request)
	return response
}
