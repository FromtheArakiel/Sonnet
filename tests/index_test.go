package tests

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"sonnet/src/filewatch"
	fileindex "sonnet/src/index"
	"sonnet/src/workspace"
)

func TestFileIndexMatchAndSearch(t *testing.T) {
	root := t.TempDir()
	files := map[string]string{
		"src/main.go":             "package main\nfunc main() { println(\"Needle\") }\n",
		"docs/needle-guide.md":    "# Guide\nFind needle here and needle again.\n",
		"node_modules/ignored.js": "needle\n",
		"src/secondary.go":        "package src\n// no match\n",
	}
	for relative, content := range files {
		path := filepath.Join(root, filepath.FromSlash(relative))
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	ignore, err := workspace.NewIgnoreMatcher(root)
	if err != nil {
		t.Fatal(err)
	}
	index, err := fileindex.New(root, ignore)
	if err != nil {
		t.Fatal(err)
	}
	if index.Len() != 3 {
		t.Fatalf("index length = %d, want 3", index.Len())
	}
	matches := index.Match("needle", 10)
	if len(matches) == 0 || matches[0].Path != "docs/needle-guide.md" {
		t.Fatalf("quick-open matches = %#v", matches)
	}

	results := make([]fileindex.SearchResult, 0, 4)
	err = index.Search(context.Background(), fileindex.SearchOptions{
		Query: "needle", CaseSensitive: false,
	}, func(result fileindex.SearchResult) error {
		results = append(results, result)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(results) != 2 {
		t.Fatalf("search results = %#v", results)
	}

	newPath := filepath.Join(root, "src", "new.go")
	if err := os.WriteFile(newPath, []byte("const Needle = true\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	index.Apply(filewatch.Event{Path: "src/new.go", Operation: "created", At: time.Now()})
	if len(index.Match("new.go", 10)) != 1 {
		t.Fatal("created file was not added to the index")
	}
	index.Apply(filewatch.Event{Path: "src/new.go", Operation: "removed", At: time.Now()})
	if len(index.Match("new.go", 10)) != 0 {
		t.Fatal("removed file remains in the index")
	}
}

func TestIndexRejectsInvalidRegularExpression(t *testing.T) {
	index, err := fileindex.New(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	err = index.Search(context.Background(), fileindex.SearchOptions{Query: "[", Regex: true}, func(fileindex.SearchResult) error {
		return nil
	})
	if err == nil {
		t.Fatal("invalid regular expression was accepted")
	}
}
