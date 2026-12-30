package tests

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"

	"sonnet/src/editorsession"
	"sonnet/src/events"
	fileindex "sonnet/src/index"
	"sonnet/src/workspace"
)

func BenchmarkQuickOpen2000Files(b *testing.B) {
	root := b.TempDir()
	for directory := 0; directory < 40; directory++ {
		dir := filepath.Join(root, fmt.Sprintf("group-%02d", directory))
		if err := os.MkdirAll(dir, 0o755); err != nil {
			b.Fatal(err)
		}
		for file := 0; file < 50; file++ {
			name := filepath.Join(dir, fmt.Sprintf("document-%04d.txt", directory*50+file))
			if err := os.WriteFile(name, []byte("x"), 0o644); err != nil {
				b.Fatal(err)
			}
		}
	}
	ignore, err := workspace.NewIgnoreMatcher(root)
	if err != nil {
		b.Fatal(err)
	}
	index, err := fileindex.New(root, ignore)
	if err != nil {
		b.Fatal(err)
	}
	b.ReportAllocs()
	b.ResetTimer()
	for iteration := 0; iteration < b.N; iteration++ {
		_ = index.Match("document-199", 50)
	}
}

func BenchmarkLargeTextRead12MiB(b *testing.B) {
	root := b.TempDir()
	data := bytes.Repeat([]byte("0123456789abcdef\n"), (12<<20)/17)
	if err := os.WriteFile(filepath.Join(root, "large.txt"), data, 0o644); err != nil {
		b.Fatal(err)
	}
	ws, err := workspace.Open(root)
	if err != nil {
		b.Fatal(err)
	}
	b.SetBytes(int64(len(data)))
	b.ReportAllocs()
	b.ResetTimer()
	for iteration := 0; iteration < b.N; iteration++ {
		if _, err := ws.Read("large.txt"); err != nil {
			b.Fatal(err)
		}
	}
}

func BenchmarkProjectSearch8MiB(b *testing.B) {
	root := b.TempDir()
	line := []byte("ordinary project content without the requested token\n")
	needle := []byte("needle appears near the end of this line\n")
	for file := 0; file < 8; file++ {
		var content bytes.Buffer
		for row := 0; row < 18_000; row++ {
			content.Write(line)
		}
		content.Write(needle)
		if err := os.WriteFile(filepath.Join(root, fmt.Sprintf("file-%d.txt", file)), content.Bytes(), 0o644); err != nil {
			b.Fatal(err)
		}
	}
	index, err := fileindex.New(root, nil)
	if err != nil {
		b.Fatal(err)
	}
	var total int64
	for _, file := range index.Match("", 200) {
		total += file.Size
	}
	b.SetBytes(total)
	b.ReportAllocs()
	b.ResetTimer()
	for iteration := 0; iteration < b.N; iteration++ {
		if err := index.Search(context.Background(), fileindex.SearchOptions{
			Query: "Needle", CaseSensitive: false,
		}, func(fileindex.SearchResult) error { return nil }); err != nil {
			b.Fatal(err)
		}
	}
}

func BenchmarkConcurrentSave(b *testing.B) {
	ws, err := workspace.Open(b.TempDir())
	if err != nil {
		b.Fatal(err)
	}
	content := string(bytes.Repeat([]byte("0123456789abcdef"), 1024))
	var workers atomic.Int64
	b.ReportAllocs()
	b.ResetTimer()
	b.RunParallel(func(parallel *testing.PB) {
		worker := workers.Add(1)
		path := fmt.Sprintf("worker-%d.txt", worker)
		revision := ""
		for parallel.Next() {
			document, writeErr := ws.Write(path, content, revision)
			if writeErr != nil {
				b.Errorf("write %s: %v", path, writeErr)
				return
			}
			revision = document.Revision
		}
	})
}

func BenchmarkSlowSubscriberBackpressure(b *testing.B) {
	b.ReportAllocs()
	b.ResetTimer()
	for iteration := 0; iteration < b.N; iteration++ {
		hub := events.NewHub[int]()
		_, cancel := hub.Subscribe(1)
		hub.Publish(1)
		hub.Publish(2)
		cancel()
	}
}

func BenchmarkFileEventFanout(b *testing.B) {
	hub := events.NewHub[int]()
	cancels := make([]func(), 0, 8)
	var consumers sync.WaitGroup
	for subscriber := 0; subscriber < 8; subscriber++ {
		channel, cancel := hub.Subscribe(256)
		cancels = append(cancels, cancel)
		consumers.Add(1)
		go func() {
			defer consumers.Done()
			for range channel {
			}
		}()
	}
	b.ReportAllocs()
	b.ResetTimer()
	for iteration := 0; iteration < b.N; iteration++ {
		hub.Publish(iteration)
	}
	b.StopTimer()
	for _, cancel := range cancels {
		cancel()
	}
	consumers.Wait()
}

func BenchmarkSessionUpdate(b *testing.B) {
	store, err := editorsession.Open(b.TempDir(), b.TempDir())
	if err != nil {
		b.Fatal(err)
	}
	update := editorsession.Update{
		Tabs:   []string{"README.md", "docs/guide.md"},
		Active: "docs/guide.md",
		Settings: editorsession.Settings{
			MarkdownLayout: "split",
			ScrollSync:     true,
			CompareLayout:  "split",
			TerminalHeight: 245,
		},
	}
	b.ReportAllocs()
	b.ResetTimer()
	for iteration := 0; iteration < b.N; iteration++ {
		if _, err := store.Update(update); err != nil {
			b.Fatal(err)
		}
	}
}
