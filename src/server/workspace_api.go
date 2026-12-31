package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	"sonnet/src/editorsession"
	fileindex "sonnet/src/index"
	"sonnet/src/workspace"
)

func requireWorkspace(w http.ResponseWriter, runtime *workspaceRuntime) bool {
	if runtime.workspace == nil {
		writeError(w, http.StatusConflict, "no folder or workspace is open")
		return false
	}
	return true
}

func (s *Server) updateEditorSession(w http.ResponseWriter, r *http.Request) {
	runtime := s.currentRuntime()
	var input editorsession.Update
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	tabs := make([]string, 0, len(input.Tabs))
	if runtime.workspace == nil {
		input.Settings.ComparePath = ""
		input.Settings.EditorSplit = false
		input.Settings.SecondaryPath = ""
	}
	for _, candidate := range input.Tabs {
		if validEditorInput(runtime, candidate) {
			tabs = append(tabs, candidate)
		}
	}
	input.Tabs = tabs
	if !validEditorInput(runtime, input.Active) {
		input.Active = ""
	}
	for groupIndex := range input.Groups {
		group := &input.Groups[groupIndex]
		groupTabs := make([]string, 0, len(group.Tabs))
		for _, candidate := range group.Tabs {
			if validEditorInput(runtime, candidate) {
				groupTabs = append(groupTabs, candidate)
			}
		}
		group.Tabs = groupTabs
		if !validEditorInput(runtime, group.Active) {
			group.Active = ""
		}
	}
	if input.Settings.ComparePath != "" {
		isFile, err := runtime.workspace.IsFile(input.Settings.ComparePath)
		if err != nil || !isFile || input.Settings.ComparePath == input.Active {
			input.Settings.ComparePath = ""
		}
	}
	if input.Settings.EditorSplit {
		isFile, err := runtime.workspace.IsFile(input.Settings.SecondaryPath)
		if err != nil || !isFile {
			input.Settings.EditorSplit = false
			input.Settings.SecondaryPath = ""
		}
	}
	snapshot, err := runtime.editor.Update(input)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, snapshot)
}

func validEditorInput(runtime *workspaceRuntime, candidate string) bool {
	if candidate == "" {
		return true
	}
	if candidate == editorsession.WelcomeInput {
		return true
	}
	if runtime.workspace == nil {
		return false
	}
	isFile, err := runtime.workspace.IsFile(candidate)
	return err == nil && isFile
}

func (s *Server) tree(w http.ResponseWriter, r *http.Request) {
	runtime := s.currentRuntime()
	if !requireWorkspace(w, runtime) {
		return
	}
	relative := r.URL.Query().Get("path")
	entries, err := runtime.workspace.List(relative)
	if err != nil {
		s.workspaceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"entries": entries})
}

func (s *Server) quickOpen(w http.ResponseWriter, r *http.Request) {
	runtime := s.currentRuntime()
	if !requireWorkspace(w, runtime) {
		return
	}
	limit := 50
	if raw := r.URL.Query().Get("limit"); raw != "" {
		if _, err := fmt.Sscan(raw, &limit); err != nil {
			writeError(w, http.StatusBadRequest, "invalid result limit")
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"files": runtime.index.Match(r.URL.Query().Get("q"), limit),
		"total": runtime.index.Len(),
	})
}

func (s *Server) search(w http.ResponseWriter, r *http.Request) {
	runtime := s.currentRuntime()
	if !requireWorkspace(w, runtime) {
		return
	}
	var options fileindex.SearchOptions
	if err := decodeJSON(w, r, &options); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := fileindex.ValidateOptions(options); err != nil {
		writeError(w, http.StatusUnprocessableEntity, err.Error())
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, "streaming is unsupported")
		return
	}
	w.Header().Set("Content-Type", "application/x-ndjson; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store, no-transform")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	controller := http.NewResponseController(w)
	encoder := json.NewEncoder(w)
	_ = runtime.index.Search(r.Context(), options, func(result fileindex.SearchResult) error {
		_ = controller.SetWriteDeadline(time.Now().Add(15 * time.Second))
		if err := encoder.Encode(result); err != nil {
			return err
		}
		flusher.Flush()
		return nil
	})
}

func (s *Server) readFile(w http.ResponseWriter, r *http.Request) {
	runtime := s.currentRuntime()
	if !requireWorkspace(w, runtime) {
		return
	}
	document, err := runtime.workspace.Read(r.URL.Query().Get("path"))
	if err != nil {
		s.workspaceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, document)
}

func (s *Server) writeFile(w http.ResponseWriter, r *http.Request) {
	runtime := s.currentRuntime()
	if !requireWorkspace(w, runtime) {
		return
	}
	var input struct {
		Path       string `json:"path"`
		Content    string `json:"content"`
		Revision   string `json:"revision"`
		Encoding   string `json:"encoding"`
		LineEnding string `json:"lineEnding"`
	}
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	document, err := runtime.workspace.Write(input.Path, input.Content, input.Revision, workspace.TextFormat{
		Encoding: input.Encoding, LineEnding: input.LineEnding,
	})
	if errors.Is(err, workspace.ErrConflict) {
		if metadata, statErr := runtime.workspace.Stat(input.Path); statErr == nil {
			writeJSON(w, http.StatusConflict, map[string]any{
				"error":    err.Error(),
				"code":     "conflict",
				"metadata": metadata,
			})
			return
		}
	}
	if err != nil {
		s.workspaceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, document)
}

func (s *Server) fileMetadata(w http.ResponseWriter, r *http.Request) {
	runtime := s.currentRuntime()
	if !requireWorkspace(w, runtime) {
		return
	}
	metadata, err := runtime.workspace.Stat(r.URL.Query().Get("path"))
	if err != nil {
		s.workspaceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, metadata)
}

func (s *Server) image(w http.ResponseWriter, r *http.Request) {
	if r.URL.Query().Get("token") != s.token {
		writeError(w, http.StatusUnauthorized, "invalid token")
		return
	}
	relative := r.URL.Query().Get("path")
	runtime := s.currentRuntime()
	if !requireWorkspace(w, runtime) {
		return
	}
	contentType := imageContentType(strings.ToLower(filepath.Ext(relative)))
	if contentType == "" {
		writeError(w, http.StatusUnsupportedMediaType, "only local image assets are served")
		return
	}
	data, err := runtime.workspace.ReadAsset(relative)
	if err != nil {
		s.workspaceError(w, err)
		return
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("Cache-Control", "private, max-age=60")
	_, _ = w.Write(data)
}

func imageContentType(extension string) string {
	switch extension {
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".gif":
		return "image/gif"
	case ".webp":
		return "image/webp"
	case ".avif":
		return "image/avif"
	case ".bmp":
		return "image/bmp"
	case ".ico":
		return "image/x-icon"
	case ".svg":
		return "image/svg+xml"
	default:
		return ""
	}
}

func (s *Server) mkdir(w http.ResponseWriter, r *http.Request) {
	runtime := s.currentRuntime()
	if !requireWorkspace(w, runtime) {
		return
	}
	var input struct {
		Path string `json:"path"`
	}
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := runtime.workspace.Mkdir(input.Path); err != nil {
		s.workspaceError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) delete(w http.ResponseWriter, r *http.Request) {
	runtime := s.currentRuntime()
	if !requireWorkspace(w, runtime) {
		return
	}
	relative := r.URL.Query().Get("path")
	if err := runtime.workspace.Delete(relative); err != nil {
		s.workspaceError(w, err)
		return
	}
	snapshot, err := runtime.editor.RemovePrefix(relative)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"editor": snapshot})
}

func (s *Server) move(w http.ResponseWriter, r *http.Request) {
	runtime := s.currentRuntime()
	if !requireWorkspace(w, runtime) {
		return
	}
	var input struct {
		From      string `json:"from"`
		To        string `json:"to"`
		Overwrite bool   `json:"overwrite"`
	}
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := runtime.workspace.Move(input.From, input.To, input.Overwrite); err != nil {
		s.workspaceError(w, err)
		return
	}
	snapshot, err := runtime.editor.Rename(input.From, input.To)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"from":   filepath.ToSlash(input.From),
		"to":     filepath.ToSlash(input.To),
		"editor": snapshot,
	})
}
