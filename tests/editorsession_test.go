package tests

import (
	"reflect"
	"testing"

	editorsessionpkg "sonnet/src/editorsession"
)

func TestSessionPersistsTabsHistoryAndRename(t *testing.T) {
	stateDir := t.TempDir()
	workspace := t.TempDir()
	store, err := editorsessionpkg.Open(stateDir, workspace)
	if err != nil {
		t.Fatal(err)
	}
	fresh := store.Snapshot()
	if fresh.Tabs == nil || fresh.OpenHistory == nil || fresh.Recent == nil {
		t.Fatalf("fresh session contains a nil collection: %#v", fresh)
	}
	snapshot, err := store.Update(editorsessionpkg.Update{
		Tabs:   []string{"README.md", "notes/today.md"},
		Active: "notes/today.md",
		Settings: editorsessionpkg.Settings{
			MarkdownLayout: "split",
			ScrollSync:     true,
			ComparePath:    "notes/today.md",
			CompareLayout:  "inline",
			TerminalHeight: 333,
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if snapshot.Active != "notes/today.md" || !reflect.DeepEqual(snapshot.OpenHistory, []string{"notes/today.md"}) {
		t.Fatalf("unexpected snapshot: %#v", snapshot)
	}

	snapshot, err = store.Update(editorsessionpkg.Update{
		Tabs:     snapshot.Tabs,
		Active:   "README.md",
		Settings: snapshot.Settings,
	})
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(snapshot.OpenHistory, []string{"README.md", "notes/today.md"}) {
		t.Fatalf("unexpected history: %#v", snapshot.OpenHistory)
	}
	snapshot, err = store.Rename("notes", "archive/notes")
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(snapshot.Tabs, []string{"README.md", "archive/notes/today.md"}) {
		t.Fatalf("rename did not update tabs: %#v", snapshot.Tabs)
	}
	if snapshot.Settings.ComparePath != "archive/notes/today.md" {
		t.Fatalf("rename did not update compare path: %#v", snapshot.Settings)
	}

	reopened, err := editorsessionpkg.Open(stateDir, workspace)
	if err != nil {
		t.Fatal(err)
	}
	restored := reopened.Snapshot()
	if restored.Active != "README.md" || restored.Settings.MarkdownLayout != "split" {
		t.Fatalf("session was not restored: %#v", restored)
	}
	if len(restored.Recent) == 0 || restored.Recent[0].Path != workspace {
		t.Fatalf("workspace was not added to recent list: %#v", restored.Recent)
	}
}
