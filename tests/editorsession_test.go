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

func TestSessionPersistsIndependentEditorGroups(t *testing.T) {
	stateDir := t.TempDir()
	workspace := t.TempDir()
	store, err := editorsessionpkg.Open(stateDir, workspace)
	if err != nil {
		t.Fatal(err)
	}

	snapshot, err := store.Update(editorsessionpkg.Update{
		Groups: []editorsessionpkg.EditorGroup{
			{
				ID:     "group-1",
				Tabs:   []string{"README.md", "docs/guide.md"},
				Active: "docs/guide.md",
				MRU:    []string{"docs/guide.md", "README.md"},
			},
			{
				ID:     "group-2",
				Tabs:   []string{"go.mod", "go.sum"},
				Active: "go.sum",
				MRU:    []string{"go.sum", "go.mod"},
			},
		},
		ActiveGroup: "group-2",
		Settings: editorsessionpkg.Settings{
			MarkdownLayout: "editor",
			ScrollSync:     true,
			CompareLayout:  "split",
			TerminalHeight: 245,
			SidebarWidth:   300,
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if snapshot.ActiveGroup != "group-2" || len(snapshot.Groups) != 2 {
		t.Fatalf("unexpected group snapshot: %#v", snapshot)
	}
	if !reflect.DeepEqual(snapshot.Tabs, []string{"go.mod", "go.sum"}) ||
		snapshot.Active != "go.sum" {
		t.Fatalf("legacy fields were not synchronized from the active group: %#v", snapshot)
	}

	snapshot, err = store.Rename("docs", "reference")
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(
		snapshot.Groups[0].Tabs,
		[]string{"README.md", "reference/guide.md"},
	) {
		t.Fatalf("rename did not update every group: %#v", snapshot.Groups)
	}

	reopened, err := editorsessionpkg.Open(stateDir, workspace)
	if err != nil {
		t.Fatal(err)
	}
	restored := reopened.Snapshot()
	if restored.ActiveGroup != "group-2" ||
		!reflect.DeepEqual(restored.Groups, snapshot.Groups) {
		t.Fatalf("groups were not restored: %#v", restored)
	}

	snapshot, err = reopened.RemovePrefix("go.mod")
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(snapshot.Groups[1].Tabs, []string{"go.sum"}) ||
		snapshot.Groups[1].Active != "go.sum" {
		t.Fatalf("delete did not normalize the affected group: %#v", snapshot.Groups[1])
	}
}
