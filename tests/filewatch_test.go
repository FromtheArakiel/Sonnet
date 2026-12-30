package tests

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	filewatchpkg "sonnet/src/filewatch"
)

func TestWatcherReportsWorkspaceChangesAndHonorsFilter(t *testing.T) {
	root := t.TempDir()
	ignored := filepath.Join(root, "ignored")
	if err := os.Mkdir(ignored, 0o755); err != nil {
		t.Fatal(err)
	}
	watcher, err := filewatchpkg.New(root, func(relative string, _ bool) bool {
		return relative == "ignored" || strings.HasPrefix(relative, "ignored/")
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	events := watcher.Run(ctx)
	defer cancel()

	if err := os.WriteFile(filepath.Join(ignored, "skip.txt"), []byte("skip"), 0o644); err != nil {
		t.Fatal(err)
	}
	visible := filepath.Join(root, "visible.txt")
	if err := os.WriteFile(visible, []byte("visible"), 0o644); err != nil {
		t.Fatal(err)
	}

	deadline := time.After(5 * time.Second)
	for {
		select {
		case event := <-events:
			if strings.HasPrefix(event.Path, "ignored/") {
				t.Fatalf("filtered event was published: %#v", event)
			}
			if event.Path == "visible.txt" {
				return
			}
		case <-deadline:
			t.Fatal("timed out waiting for visible.txt event")
		}
	}
}
