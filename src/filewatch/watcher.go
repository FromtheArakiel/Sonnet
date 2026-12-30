package filewatch

import (
	"context"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/fsnotify/fsnotify"
)

type Event struct {
	Path      string    `json:"path"`
	Operation string    `json:"operation"`
	At        time.Time `json:"at"`
}

// Watcher converts platform file notifications into workspace-relative
// events. Callers own presentation and indexing; this package keeps no file
// contents in memory.
type Watcher struct {
	root       string
	raw        *fsnotify.Watcher
	shouldSkip func(string, bool) bool
}

func New(root string, shouldSkip ...func(string, bool) bool) (*Watcher, error) {
	raw, err := fsnotify.NewWatcher()
	if err != nil {
		return nil, err
	}
	watcher := &Watcher{root: root, raw: raw}
	if len(shouldSkip) > 0 {
		watcher.shouldSkip = shouldSkip[0]
	}
	if err := filepath.WalkDir(root, func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return nil
		}
		if entry.IsDir() {
			if watcher.skip(path, true) {
				return filepath.SkipDir
			}
			return raw.Add(path)
		}
		return nil
	}); err != nil {
		raw.Close()
		return nil, err
	}
	return watcher, nil
}

func (w *Watcher) Run(ctx context.Context) <-chan Event {
	events := make(chan Event, 64)
	go func() {
		defer close(events)
		for {
			select {
			case <-ctx.Done():
				_ = w.raw.Close()
				return
			case rawEvent, ok := <-w.raw.Events:
				if !ok {
					return
				}
				if rawEvent.Op.Has(fsnotify.Create) {
					if info, err := os.Stat(rawEvent.Name); err == nil && info.IsDir() {
						_ = w.addTree(rawEvent.Name)
					}
				}
				if strings.HasPrefix(filepath.Base(rawEvent.Name), ".sonnet-") {
					continue
				}
				relative, err := filepath.Rel(w.root, rawEvent.Name)
				if err != nil || relative == ".." || filepath.IsAbs(relative) {
					continue
				}
				isDir := false
				if info, statErr := os.Stat(rawEvent.Name); statErr == nil {
					isDir = info.IsDir()
				}
				if w.skip(rawEvent.Name, isDir) {
					continue
				}
				event := Event{
					Path:      filepath.ToSlash(relative),
					Operation: operation(rawEvent.Op),
					At:        time.Now(),
				}
				select {
				case events <- event:
				case <-ctx.Done():
					return
				}
			case _, ok := <-w.raw.Errors:
				if !ok {
					return
				}
				// fsnotify keeps running after transient errors. Consumers can
				// reconcile the tree through the snapshot API.
			}
		}
	}()
	return events
}

func (w *Watcher) addTree(root string) error {
	return filepath.WalkDir(root, func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return nil
		}
		if entry.IsDir() {
			if w.skip(path, true) {
				return filepath.SkipDir
			}
			return w.raw.Add(path)
		}
		return nil
	})
}

func (w *Watcher) skip(path string, isDir bool) bool {
	if w.shouldSkip == nil {
		return false
	}
	relative, err := filepath.Rel(w.root, path)
	if err != nil {
		return true
	}
	return w.shouldSkip(filepath.ToSlash(relative), isDir)
}

func operation(op fsnotify.Op) string {
	switch {
	case op.Has(fsnotify.Create):
		return "created"
	case op.Has(fsnotify.Write):
		return "written"
	case op.Has(fsnotify.Remove):
		return "removed"
	case op.Has(fsnotify.Rename):
		return "renamed"
	case op.Has(fsnotify.Chmod):
		return "metadata"
	default:
		return "changed"
	}
}
