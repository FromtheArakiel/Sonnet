package server

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net"
	"net/http"
	"net/url"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"sonnet/src/editorsession"
	"sonnet/src/events"
	"sonnet/src/filewatch"
	fileindex "sonnet/src/index"
	"sonnet/src/terminal"
	webui "sonnet/src/web"
	"sonnet/src/workspace"
)

const maxJSONBody = 64 << 20

type Config struct {
	Workspace *workspace.Workspace
	Token     string
	Version   string
	StateDir  string
	Shell     string
}

type Server struct {
	workspace *workspace.Workspace
	token     string
	version   string
	handler   http.Handler
	shutdown  chan struct{}
	once      sync.Once
	terminal  *terminal.Manager
	editor    *editorsession.Store
	eventHub  *events.Hub[filewatch.Event]
	ignore    *workspace.IgnoreMatcher
	index     *fileindex.Index
}

func New(config Config) (*Server, error) {
	if config.StateDir == "" {
		return nil, errors.New("server state directory is required")
	}
	editor, err := editorsession.Open(config.StateDir, config.Workspace.Root())
	if err != nil {
		return nil, fmt.Errorf("open editor session: %w", err)
	}
	ignore, err := workspace.NewIgnoreMatcher(config.Workspace.Root())
	if err != nil {
		return nil, fmt.Errorf("load ignore rules: %w", err)
	}
	fileIndex, err := fileindex.New(config.Workspace.Root(), ignore)
	if err != nil {
		return nil, fmt.Errorf("index workspace: %w", err)
	}
	server := &Server{
		workspace: config.Workspace,
		token:     config.Token,
		version:   config.Version,
		shutdown:  make(chan struct{}),
		terminal:  terminal.NewManager(config.Workspace.Root(), config.Shell),
		editor:    editor,
		eventHub:  events.NewHub[filewatch.Event](),
		ignore:    ignore,
		index:     fileIndex,
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", server.health)
	mux.HandleFunc("GET /api/session", server.session)
	mux.HandleFunc("GET /api/editor/session", server.authorized(server.editorSession))
	mux.HandleFunc("PUT /api/editor/session", server.authorized(server.updateEditorSession))
	mux.HandleFunc("POST /api/shutdown", server.requestShutdown)
	mux.HandleFunc("GET /api/workspace/tree", server.authorized(server.tree))
	mux.HandleFunc("GET /api/files/index", server.authorized(server.quickOpen))
	mux.HandleFunc("POST /api/search", server.authorized(server.search))
	mux.HandleFunc("GET /api/files", server.authorized(server.readFile))
	mux.HandleFunc("GET /api/files/metadata", server.authorized(server.fileMetadata))
	mux.HandleFunc("GET /api/workspace/image", server.image)
	mux.HandleFunc("PUT /api/files", server.authorized(server.writeFile))
	mux.HandleFunc("POST /api/files/move", server.authorized(server.move))
	mux.HandleFunc("POST /api/directories", server.authorized(server.mkdir))
	mux.HandleFunc("DELETE /api/files", server.authorized(server.delete))
	mux.HandleFunc("GET /api/events", server.eventStream)
	mux.Handle("GET /ws/terminal", http.HandlerFunc(server.websocket))
	mux.HandleFunc("/api/", func(w http.ResponseWriter, _ *http.Request) {
		writeError(w, http.StatusNotFound, "API endpoint not found")
	})
	mux.HandleFunc("/", server.static)
	server.handler = securityHeaders(requestBoundary(mux))
	return server, nil
}

func (s *Server) Handler() http.Handler {
	return s.handler
}

func (s *Server) EditorSnapshot() editorsession.Snapshot {
	return s.editor.Snapshot()
}

func (s *Server) Serve(ctx context.Context, listener net.Listener) error {
	defer s.terminal.CloseAll()
	watchContext, cancelWatch := context.WithCancel(ctx)
	defer cancelWatch()
	watcher, err := filewatch.New(s.workspace.Root(), s.ignore.Ignore)
	if err != nil {
		return fmt.Errorf("start file watcher: %w", err)
	}
	watchEvents := watcher.Run(watchContext)
	watchDone := make(chan struct{})
	go func() {
		defer close(watchDone)
		for event := range watchEvents {
			s.index.Apply(event)
			s.eventHub.Publish(event)
		}
	}()

	httpServer := &http.Server{
		Handler:           s.handler,
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	stopped := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
		case <-s.shutdown:
		}
		s.once.Do(func() { close(s.shutdown) })
		s.terminal.CloseAll()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		if err := httpServer.Shutdown(shutdownCtx); err != nil {
			log.Printf("HTTP shutdown: %v", err)
			_ = httpServer.Close()
		}
		cancelWatch()
		close(stopped)
	}()
	err = httpServer.Serve(listener)
	if errors.Is(err, http.ErrServerClosed) {
		<-stopped
		<-watchDone
		return nil
	}
	return err
}

func (s *Server) health(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"version": s.version,
		"pid":     processID(),
	})
}

func (s *Server) session(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"token":     s.token,
		"workspace": s.workspace.Root(),
		"name":      path.Base(strings.ReplaceAll(s.workspace.Root(), "\\", "/")),
		"version":   s.version,
		"editor":    s.editor.Snapshot(),
	})
}

func (s *Server) requestShutdown(w http.ResponseWriter, r *http.Request) {
	if !s.validBearer(r) {
		writeError(w, http.StatusUnauthorized, "invalid token")
		return
	}
	w.WriteHeader(http.StatusAccepted)
	s.once.Do(func() { close(s.shutdown) })
}

func (s *Server) editorSession(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.editor.Snapshot())
}

func (s *Server) updateEditorSession(w http.ResponseWriter, r *http.Request) {
	var input editorsession.Update
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	tabs := make([]string, 0, len(input.Tabs))
	for _, candidate := range input.Tabs {
		isFile, err := s.workspace.IsFile(candidate)
		if err == nil && isFile {
			tabs = append(tabs, candidate)
		}
	}
	input.Tabs = tabs
	if input.Active != "" {
		isFile, err := s.workspace.IsFile(input.Active)
		if err != nil || !isFile {
			input.Active = ""
		}
	}
	if input.Settings.ComparePath != "" {
		isFile, err := s.workspace.IsFile(input.Settings.ComparePath)
		if err != nil || !isFile || input.Settings.ComparePath == input.Active {
			input.Settings.ComparePath = ""
		}
	}
	snapshot, err := s.editor.Update(input)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, snapshot)
}

func (s *Server) tree(w http.ResponseWriter, r *http.Request) {
	relative := r.URL.Query().Get("path")
	entries, err := s.workspace.List(relative)
	if err != nil {
		s.workspaceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"entries": entries})
}

func (s *Server) quickOpen(w http.ResponseWriter, r *http.Request) {
	limit := 50
	if raw := r.URL.Query().Get("limit"); raw != "" {
		if _, err := fmt.Sscan(raw, &limit); err != nil {
			writeError(w, http.StatusBadRequest, "invalid result limit")
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"files": s.index.Match(r.URL.Query().Get("q"), limit),
		"total": s.index.Len(),
	})
}

func (s *Server) search(w http.ResponseWriter, r *http.Request) {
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
	_ = s.index.Search(r.Context(), options, func(result fileindex.SearchResult) error {
		_ = controller.SetWriteDeadline(time.Now().Add(15 * time.Second))
		if err := encoder.Encode(result); err != nil {
			return err
		}
		flusher.Flush()
		return nil
	})
}

func (s *Server) readFile(w http.ResponseWriter, r *http.Request) {
	document, err := s.workspace.Read(r.URL.Query().Get("path"))
	if err != nil {
		s.workspaceError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, document)
}

func (s *Server) writeFile(w http.ResponseWriter, r *http.Request) {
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
	document, err := s.workspace.Write(input.Path, input.Content, input.Revision, workspace.TextFormat{
		Encoding: input.Encoding, LineEnding: input.LineEnding,
	})
	if errors.Is(err, workspace.ErrConflict) {
		if metadata, statErr := s.workspace.Stat(input.Path); statErr == nil {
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
	metadata, err := s.workspace.Stat(r.URL.Query().Get("path"))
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
	contentType := imageContentType(strings.ToLower(filepath.Ext(relative)))
	if contentType == "" {
		writeError(w, http.StatusUnsupportedMediaType, "only local image assets are served")
		return
	}
	data, err := s.workspace.ReadAsset(relative)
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
	var input struct {
		Path string `json:"path"`
	}
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := s.workspace.Mkdir(input.Path); err != nil {
		s.workspaceError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) delete(w http.ResponseWriter, r *http.Request) {
	relative := r.URL.Query().Get("path")
	if err := s.workspace.Delete(relative); err != nil {
		s.workspaceError(w, err)
		return
	}
	snapshot, err := s.editor.RemovePrefix(relative)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"editor": snapshot})
}

func (s *Server) move(w http.ResponseWriter, r *http.Request) {
	var input struct {
		From      string `json:"from"`
		To        string `json:"to"`
		Overwrite bool   `json:"overwrite"`
	}
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := s.workspace.Move(input.From, input.To, input.Overwrite); err != nil {
		s.workspaceError(w, err)
		return
	}
	snapshot, err := s.editor.Rename(input.From, input.To)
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

func (s *Server) websocket(w http.ResponseWriter, r *http.Request) {
	if !s.validToken(r.URL.Query().Get("token")) {
		writeError(w, http.StatusUnauthorized, "invalid token")
		return
	}
	s.terminal.ServeHTTP(w, r)
}

func (s *Server) eventStream(w http.ResponseWriter, r *http.Request) {
	if !s.validToken(r.URL.Query().Get("token")) {
		writeError(w, http.StatusUnauthorized, "invalid token")
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, "streaming is unsupported")
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache, no-transform")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	controller := http.NewResponseController(w)
	_ = controller.SetWriteDeadline(time.Now().Add(15 * time.Second))
	if _, err := io.WriteString(w, "event: ready\ndata: {}\n\n"); err != nil {
		return
	}
	flusher.Flush()

	channels, cancel := s.eventHub.Subscribe(128)
	defer cancel()
	heartbeat := time.NewTicker(20 * time.Second)
	defer heartbeat.Stop()
	encoder := json.NewEncoder(w)
	for {
		select {
		case <-r.Context().Done():
			return
		case <-s.shutdown:
			return
		case event, open := <-channels:
			if !open {
				return
			}
			_ = controller.SetWriteDeadline(time.Now().Add(15 * time.Second))
			if _, err := io.WriteString(w, "event: file\ndata: "); err != nil {
				return
			}
			if err := encoder.Encode(event); err != nil {
				return
			}
			if _, err := io.WriteString(w, "\n"); err != nil {
				return
			}
			flusher.Flush()
		case <-heartbeat.C:
			_ = controller.SetWriteDeadline(time.Now().Add(15 * time.Second))
			if _, err := io.WriteString(w, ": keep-alive\n\n"); err != nil {
				return
			}
			flusher.Flush()
		}
	}
}

func (s *Server) workspaceError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, workspace.ErrOutsideRoot):
		writeError(w, http.StatusForbidden, err.Error())
	case errors.Is(err, workspace.ErrConflict):
		writeError(w, http.StatusConflict, err.Error())
	case errors.Is(err, workspace.ErrTooLarge):
		writeError(w, http.StatusRequestEntityTooLarge, err.Error())
	case errors.Is(err, workspace.ErrAlreadyExists):
		writeError(w, http.StatusConflict, err.Error())
	case errors.Is(err, workspace.ErrInvalidMove):
		writeError(w, http.StatusBadRequest, err.Error())
	case errors.Is(err, workspace.ErrBinary):
		writeError(w, http.StatusUnsupportedMediaType, err.Error())
	case errors.Is(err, workspace.ErrUnsupportedEncoding):
		writeError(w, http.StatusUnprocessableEntity, err.Error())
	case errors.Is(err, osNotExist):
		writeError(w, http.StatusNotFound, "file or directory not found")
	default:
		writeError(w, http.StatusBadRequest, err.Error())
	}
}

func (s *Server) authorized(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !s.validBearer(r) {
			writeError(w, http.StatusUnauthorized, "invalid token")
			return
		}
		next(w, r)
	}
}

func (s *Server) validBearer(r *http.Request) bool {
	const prefix = "Bearer "
	authorization := r.Header.Get("Authorization")
	if !strings.HasPrefix(authorization, prefix) {
		return false
	}
	return s.validToken(strings.TrimPrefix(authorization, prefix))
}

func (s *Server) validToken(candidate string) bool {
	return len(candidate) == len(s.token) &&
		subtle.ConstantTimeCompare([]byte(candidate), []byte(s.token)) == 1
}

func (s *Server) static(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.NotFound(w, r)
		return
	}
	name := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
	if name == "" || name == "." {
		s.serveAsset(w, r, "index.html", false)
		return
	}
	if strings.Contains(name, "..") {
		http.NotFound(w, r)
		return
	}
	if _, err := webui.Open(name); err != nil {
		if strings.HasSuffix(name, ".html") || strings.HasPrefix(name, "assets/") {
			http.NotFound(w, r)
			return
		}
		s.serveAsset(w, r, "index.html", false)
		return
	}
	s.serveAsset(w, r, name, true)
}

func (s *Server) serveAsset(w http.ResponseWriter, r *http.Request, name string, immutable bool) {
	data, err := webui.Read(name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	contentType := mime.TypeByExtension(path.Ext(name))
	if contentType == "" {
		contentType = http.DetectContentType(data)
	}
	if path.Ext(name) == ".js" {
		contentType = "text/javascript; charset=utf-8"
	}
	w.Header().Set("Content-Type", contentType)
	if strings.HasPrefix(name, "assets/") && immutable {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		w.Header().Set("Cache-Control", "no-cache")
	}
	if r.Method != http.MethodHead {
		_, _ = w.Write(data)
	}
}

func decodeJSON(w http.ResponseWriter, r *http.Request, target any) error {
	r.Body = http.MaxBytesReader(w, r.Body, maxJSONBody)
	decoder := json.NewDecoder(r.Body)
	if err := decoder.Decode(target); err != nil {
		return errors.New("invalid JSON body")
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		return errors.New("JSON body must contain one value")
	}
	return nil
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Security-Policy",
			"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "+
				"img-src 'self' data: blob: https:; font-src 'self' data:; worker-src 'self' blob:; "+
				"connect-src 'self' ws: wss:")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		next.ServeHTTP(w, r)
	})
}

func requestBoundary(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !loopbackHost(r.Host) {
			writeError(w, http.StatusForbidden, "only loopback Host headers are allowed")
			return
		}
		if origin := r.Header.Get("Origin"); origin != "" {
			parsed, err := url.Parse(origin)
			if err != nil || !loopbackHost(parsed.Host) || !strings.EqualFold(parsed.Host, r.Host) {
				writeError(w, http.StatusForbidden, "cross-origin requests are not allowed")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func loopbackHost(value string) bool {
	host := value
	if parsed, _, err := net.SplitHostPort(value); err == nil {
		host = parsed
	}
	host = strings.Trim(host, "[]")
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}
