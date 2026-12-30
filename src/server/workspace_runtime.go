package server

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"

	"sonnet/src/editorsession"
	"sonnet/src/filewatch"
	fileindex "sonnet/src/index"
	"sonnet/src/workspace"
)

func (s *Server) currentRuntime() *workspaceRuntime {
	s.runtimeMu.RLock()
	defer s.runtimeMu.RUnlock()
	return s.runtime
}

func buildWorkspaceRuntime(stateDir string, ws *workspace.Workspace, generation uint64) (*workspaceRuntime, error) {
	editor, err := editorsession.Open(stateDir, ws.Root())
	if err != nil {
		return nil, fmt.Errorf("open editor session: %w", err)
	}
	ignore, err := workspace.NewIgnoreMatcher(ws.Root())
	if err != nil {
		return nil, fmt.Errorf("load ignore rules: %w", err)
	}
	fileIndex, err := fileindex.New(ws.Root(), ignore)
	if err != nil {
		return nil, fmt.Errorf("index workspace: %w", err)
	}
	return &workspaceRuntime{
		generation: generation,
		workspace:  ws,
		editor:     editor,
		ignore:     ignore,
		index:      fileIndex,
	}, nil
}

func (s *Server) watchLoop(ctx context.Context, initial *filewatch.Watcher, initialRuntime *workspaceRuntime) {
	watcher := initial
	runtime := initialRuntime
	for {
		if ctx.Err() != nil {
			return
		}
		if watcher == nil {
			var err error
			runtime = s.currentRuntime()
			if runtime.workspace == nil {
				select {
				case <-ctx.Done():
					return
				case <-s.switchWatch:
					continue
				}
			}
			watcher, err = filewatch.New(runtime.workspace.Root(), runtime.ignore.Ignore)
			if err != nil {
				log.Printf("restart file watcher: %v", err)
				select {
				case <-ctx.Done():
					return
				case <-s.switchWatch:
					continue
				}
			}
		}
		if !s.watchGeneration(ctx, watcher, runtime) {
			return
		}
		watcher = nil
	}
}

func (s *Server) watchGeneration(ctx context.Context, watcher *filewatch.Watcher, runtime *workspaceRuntime) bool {
	eventContext, cancel := context.WithCancel(ctx)
	defer cancel()
	events := watcher.Run(eventContext)
	for {
		select {
		case <-ctx.Done():
			return false
		case <-s.switchWatch:
			return true
		case event, open := <-events:
			if !open {
				return true
			}
			if s.currentRuntime().generation != runtime.generation {
				continue
			}
			runtime.index.Apply(event)
			s.eventHub.Publish(event)
		}
	}
}

func (s *Server) openWorkspace(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Path string `json:"path"`
	}
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	selected := strings.TrimSpace(input.Path)
	if selected == "" {
		writeError(w, http.StatusBadRequest, "a folder or file path is required")
		return
	}
	if !filepath.IsAbs(selected) {
		current := s.currentRuntime().workspace
		if current == nil {
			writeError(w, http.StatusBadRequest, "enter an absolute path when no folder is open")
			return
		}
		selected = filepath.Join(current.Root(), selected)
	}
	absolute, err := filepath.Abs(selected)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	info, err := os.Stat(absolute)
	if err != nil {
		s.workspaceError(w, err)
		return
	}
	root := absolute
	openedFile := ""
	if !info.IsDir() {
		root = filepath.Dir(absolute)
		openedFile = filepath.Base(absolute)
	}
	runtime, err := s.switchWorkspace(root, openedFile)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"workspace":  runtime.workspace.Root(),
		"name":       path.Base(strings.ReplaceAll(runtime.workspace.Root(), "\\", "/")),
		"openedFile": filepath.ToSlash(openedFile),
		"editor":     runtime.editor.Snapshot(),
	})
}

func (s *Server) switchWorkspace(root, openedFile string) (*workspaceRuntime, error) {
	s.switchMu.Lock()
	defer s.switchMu.Unlock()
	next, err := workspace.Open(root)
	if err != nil {
		return nil, err
	}
	previous := s.currentRuntime()
	previousEditor := previous.editor.Snapshot()
	generation := previous.generation + 1
	runtime, err := buildWorkspaceRuntime(s.stateDir, next, generation)
	if err != nil {
		return nil, err
	}
	target := runtime.editor.Snapshot()
	tabs := target.Tabs
	active := target.Active
	if openedFile != "" {
		tabs = []string{filepath.ToSlash(openedFile)}
		active = tabs[0]
	}
	settings := previousEditor.Settings
	settings.ComparePath = ""
	if _, err := runtime.editor.Update(editorsession.Update{
		Tabs: tabs, Active: active, Settings: settings,
	}); err != nil {
		return nil, err
	}

	s.runtimeMu.Lock()
	s.runtime = runtime
	s.runtimeMu.Unlock()
	s.terminal.SetRoot(runtime.workspace.Root())
	select {
	case s.switchWatch <- struct{}{}:
	default:
	}
	return runtime, nil
}
