package tests

import (
	"os"
	"path/filepath"
	"testing"

	workspacepkg "sonnet/src/workspace"
)

func TestIgnoreMatcherDefaultsAndOverrides(t *testing.T) {
	root := t.TempDir()
	config := "# generated files\nbuild/\n*.generated\n!keep.generated\ndocs/**/draft-*\n!node_modules/\n"
	if err := os.WriteFile(filepath.Join(root, ".sonnetignore"), []byte(config), 0o644); err != nil {
		t.Fatal(err)
	}
	matcher, err := workspacepkg.NewIgnoreMatcher(root)
	if err != nil {
		t.Fatal(err)
	}

	tests := []struct {
		path string
		dir  bool
		want bool
	}{
		{".git", true, true},
		{"node_modules", true, false},
		{"packages/app/node_modules", true, false},
		{"build", true, true},
		{"src/value.generated", false, true},
		{"src/keep.generated", false, false},
		{"docs/a/b/draft-one.md", false, true},
		{"src/main.go", false, false},
	}
	for _, test := range tests {
		if got := matcher.Ignore(test.path, test.dir); got != test.want {
			t.Errorf("Ignore(%q, %v) = %v, want %v", test.path, test.dir, got, test.want)
		}
	}
}
