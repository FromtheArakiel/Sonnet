package tests

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"

	workspacepkg "sonnet/src/workspace"
)

func TestNestedWriteAndRevisionConflict(t *testing.T) {
	root := t.TempDir()
	workspace, err := workspacepkg.Open(root)
	if err != nil {
		t.Fatal(err)
	}

	first, err := workspace.Write("notes/day/one.md", "first", "")
	if err != nil {
		t.Fatalf("create nested file: %v", err)
	}
	if first.Content != "first" || first.Revision == "" {
		t.Fatalf("unexpected first document: %#v", first)
	}
	info, err := os.Stat(filepath.Join(root, "notes", "day", "one.md"))
	if err != nil || info.Size() != 5 {
		t.Fatalf("nested file was not written at the requested path: %v", err)
	}

	if _, err := workspace.Write("notes/day/one.md", "stale", "not-the-revision"); !errors.Is(err, workspacepkg.ErrConflict) {
		t.Fatalf("expected conflict, got %v", err)
	}
	second, err := workspace.Write("notes/day/one.md", "second", first.Revision)
	if err != nil {
		t.Fatalf("update existing file: %v", err)
	}
	document, err := workspace.Read("notes/day/one.md")
	if err != nil {
		t.Fatal(err)
	}
	if document.Content != "second" || document.Revision != second.Revision {
		t.Fatalf("read after update returned %#v", document)
	}
}

func TestRejectsTraversal(t *testing.T) {
	root := t.TempDir()
	workspace, err := workspacepkg.Open(root)
	if err != nil {
		t.Fatal(err)
	}

	for _, path := range []string{"../outside.txt", `..\outside.txt`, "/absolute.txt"} {
		if _, err := workspace.Read(path); !errors.Is(err, workspacepkg.ErrOutsideRoot) {
			t.Errorf("Read(%q) error = %v, want workspacepkg.ErrOutsideRoot", path, err)
		}
		if _, err := workspace.Write(path, "no", "must-not-exist"); !errors.Is(err, workspacepkg.ErrOutsideRoot) {
			t.Errorf("Write(%q) error = %v, want workspacepkg.ErrOutsideRoot", path, err)
		}
	}
}

func TestRejectsSymlinkEscape(t *testing.T) {
	root := t.TempDir()
	outside := t.TempDir()
	link := filepath.Join(root, "outside")
	if err := os.Symlink(outside, link); err != nil {
		t.Skipf("symlink creation is unavailable: %v", err)
	}
	workspace, err := workspacepkg.Open(root)
	if err != nil {
		t.Fatal(err)
	}

	if _, err := workspace.Write("outside/new/file.txt", "no", ""); !errors.Is(err, workspacepkg.ErrOutsideRoot) {
		t.Fatalf("symlink escape error = %v, want workspacepkg.ErrOutsideRoot", err)
	}
}

func TestDeletingInternalSymlinkKeepsTarget(t *testing.T) {
	root := t.TempDir()
	target := filepath.Join(root, "target.txt")
	if err := os.WriteFile(target, []byte("keep"), 0o644); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(root, "link.txt")
	if err := os.Symlink(target, link); err != nil {
		t.Skipf("symlink creation is unavailable: %v", err)
	}
	workspace, err := workspacepkg.Open(root)
	if err != nil {
		t.Fatal(err)
	}
	if err := workspace.Delete("link.txt"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(target); err != nil {
		t.Fatalf("symlink target was removed: %v", err)
	}
}

func TestConcurrentWritesAllowOneRevisionWinner(t *testing.T) {
	workspace, err := workspacepkg.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	initial, err := workspace.Write("shared.txt", "initial", "")
	if err != nil {
		t.Fatal(err)
	}

	const writers = 12
	var wait sync.WaitGroup
	results := make(chan error, writers)
	for index := 0; index < writers; index++ {
		wait.Add(1)
		go func() {
			defer wait.Done()
			_, writeErr := workspace.Write("shared.txt", "update", initial.Revision)
			results <- writeErr
		}()
	}
	wait.Wait()
	close(results)

	succeeded := 0
	conflicts := 0
	for result := range results {
		switch {
		case result == nil:
			succeeded++
		case errors.Is(result, workspacepkg.ErrConflict):
			conflicts++
		default:
			t.Errorf("unexpected write error: %v", result)
		}
	}
	if succeeded != 1 || conflicts != writers-1 {
		t.Fatalf("succeeded=%d conflicts=%d, want 1 and %d", succeeded, conflicts, writers-1)
	}
}

func TestTextFormatDetectionAndPreservation(t *testing.T) {
	root := t.TempDir()
	workspace, err := workspacepkg.Open(root)
	if err != nil {
		t.Fatal(err)
	}
	original := []byte{0xEF, 0xBB, 0xBF, 'o', 'n', 'e', '\r', '\n', 't', 'w', 'o', '\r', '\n'}
	if err := os.WriteFile(filepath.Join(root, "bom.txt"), original, 0o644); err != nil {
		t.Fatal(err)
	}
	document, err := workspace.Read("bom.txt")
	if err != nil {
		t.Fatal(err)
	}
	if document.Encoding != "utf-8-bom" || document.LineEnding != "crlf" || document.Content != "one\ntwo\n" {
		t.Fatalf("unexpected decoded document: %#v", document)
	}
	saved, err := workspace.Write("bom.txt", "three\nfour\n", document.Revision, workspacepkg.TextFormat{
		Encoding: document.Encoding, LineEnding: document.LineEnding,
	})
	if err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(filepath.Join(root, "bom.txt"))
	if err != nil {
		t.Fatal(err)
	}
	want := []byte{0xEF, 0xBB, 0xBF, 't', 'h', 'r', 'e', 'e', '\r', '\n', 'f', 'o', 'u', 'r', '\r', '\n'}
	if !bytes.Equal(raw, want) || saved.Encoding != "utf-8-bom" || saved.LineEnding != "crlf" {
		t.Fatalf("saved bytes = %v, metadata = %#v", raw, saved)
	}
}

func TestUTF16AndBinaryDetection(t *testing.T) {
	root := t.TempDir()
	workspace, err := workspacepkg.Open(root)
	if err != nil {
		t.Fatal(err)
	}
	utf16Data := []byte{0xFF, 0xFE, 'A', 0, '\n', 0, 'B', 0}
	if err := os.WriteFile(filepath.Join(root, "utf16.txt"), utf16Data, 0o644); err != nil {
		t.Fatal(err)
	}
	document, err := workspace.Read("utf16.txt")
	if err != nil {
		t.Fatal(err)
	}
	if document.Encoding != "utf-16le" || document.Content != "A\nB" {
		t.Fatalf("unexpected UTF-16 result: %#v", document)
	}
	if _, err := workspace.Write("utf16.txt", document.Content, document.Revision, workspacepkg.TextFormat{
		Encoding: document.Encoding, LineEnding: document.LineEnding,
	}); err != nil {
		t.Fatalf("rewrite UTF-16: %v", err)
	}

	binary := []byte{0x7F, 'E', 'L', 'F', 0, 1, 2, 3}
	if err := os.WriteFile(filepath.Join(root, "image.bin"), binary, 0o644); err != nil {
		t.Fatal(err)
	}
	document, err = workspace.Read("image.bin")
	if err != nil {
		t.Fatal(err)
	}
	if !document.Binary || document.Encoding != "binary" {
		t.Fatalf("binary file was not detected: %#v", document)
	}
	if _, err := workspace.Write("image.bin", "text", document.Revision); !errors.Is(err, workspacepkg.ErrBinary) {
		t.Fatalf("binary write error = %v, want workspacepkg.ErrBinary", err)
	}
}

func TestMoveConflictsAndDirectoryOrdering(t *testing.T) {
	root := t.TempDir()
	workspace, err := workspacepkg.Open(root)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := workspace.Write("source/one.txt", "one", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := workspace.Write("target.txt", "old", ""); err != nil {
		t.Fatal(err)
	}
	if err := workspace.Move("source/one.txt", "target.txt", false); !errors.Is(err, workspacepkg.ErrAlreadyExists) {
		t.Fatalf("move conflict error = %v, want workspacepkg.ErrAlreadyExists", err)
	}
	if err := workspace.Move("source", "source/nested", false); !errors.Is(err, workspacepkg.ErrInvalidMove) {
		t.Fatalf("self move error = %v, want workspacepkg.ErrInvalidMove", err)
	}
	if err := workspace.Move("source/one.txt", "archive/one.txt", false); err != nil {
		t.Fatal(err)
	}
	moved, err := workspace.Read("archive/one.txt")
	if err != nil || moved.Content != "one" {
		t.Fatalf("moved document = %#v, %v", moved, err)
	}
}
