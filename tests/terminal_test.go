package tests

import (
	"bytes"
	"net/http/httptest"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	serverpkg "sonnet/src/server"
	terminalpkg "sonnet/src/terminal"
	workspacepkg "sonnet/src/workspace"
)

func TestTerminalProfilesMatchOperatingSystem(t *testing.T) {
	profiles := terminalpkg.NewManager(t.TempDir(), "").Profiles()
	if len(profiles) == 0 {
		t.Fatal("no terminal profiles were discovered")
	}
	ids := make(map[string]bool)
	for _, profile := range profiles {
		ids[profile.ID] = true
	}
	if runtime.GOOS == "windows" {
		if !ids["cmd"] || !ids["powershell"] {
			t.Fatalf("Windows profiles = %#v, want cmd and powershell", profiles)
		}
		if profiles[0].ID != "cmd" || !profiles[0].Default {
			t.Fatalf("default Windows profile = %#v, want cmd", profiles[0])
		}
	} else {
		want := "bash"
		if !ids[want] && !ids["shell"] {
			t.Fatalf("Linux profiles = %#v, want bash or fallback shell", profiles)
		}
	}
}

func TestTerminalWebSocketStartsShell(t *testing.T) {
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
	server := httptest.NewServer(app.Handler())
	defer server.Close()

	url := "ws" + strings.TrimPrefix(server.URL, "http") + "/ws/terminal?token=secret"
	connection, response, err := websocket.DefaultDialer.Dial(url, nil)
	if err != nil {
		if response != nil {
			t.Fatalf("terminal dial: %v (status %d)", err, response.StatusCode)
		}
		t.Fatal(err)
	}
	defer connection.Close()
	if err := connection.WriteMessage(websocket.BinaryMessage, []byte("echo SONNET_TERMINAL_OK\r\n")); err != nil {
		t.Fatal(err)
	}
	_ = connection.SetReadDeadline(time.Now().Add(8 * time.Second))
	var output bytes.Buffer
	for !bytes.Contains(output.Bytes(), []byte("SONNET_TERMINAL_OK")) {
		messageType, data, readErr := connection.ReadMessage()
		if readErr != nil {
			t.Fatalf("read terminal output: %v; output %q", readErr, output.String())
		}
		if messageType == websocket.BinaryMessage || messageType == websocket.TextMessage {
			output.Write(data)
		}
	}
	if err := connection.WriteMessage(websocket.BinaryMessage, []byte("exit\r\n")); err != nil {
		t.Fatal(err)
	}
	_ = connection.SetReadDeadline(time.Now().Add(5 * time.Second))
	for {
		if _, _, readErr := connection.ReadMessage(); readErr != nil {
			break
		}
	}
}
