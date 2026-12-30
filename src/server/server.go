package server

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"path"
	"strings"
	"sync"
	"time"

	"sonnet/src/editorsession"
	"sonnet/src/events"
	"sonnet/src/filewatch"
	fileindex "sonnet/src/index"
	"sonnet/src/terminal"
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
	runtimeMu   sync.RWMutex
	switchMu    sync.Mutex
	runtime     *workspaceRuntime
	switchWatch chan struct{}
	stateDir    string
	token       string
	version     string
	handler     http.Handler
	shutdown    chan struct{}
	once        sync.Once
	terminal    *terminal.Manager
	eventHub    *events.Hub[filewatch.Event]
}

type workspaceRuntime struct {
	generation uint64
	workspace  *workspace.Workspace
	editor     *editorsession.Store
	ignore     *workspace.IgnoreMatcher
	index      *fileindex.Index
}

func New(config Config) (*Server, error) {
	if config.StateDir == "" {
		return nil, errors.New("server state directory is required")
	}
	var runtime *workspaceRuntime
	var err error
	terminalRoot := ""
	if config.Workspace == nil {
		runtime = &workspaceRuntime{
			generation: 1,
			editor:     editorsession.NewEmpty(),
		}
		terminalRoot, _ = os.UserHomeDir()
	} else {
		runtime, err = buildWorkspaceRuntime(config.StateDir, config.Workspace, 1)
		if err != nil {
			return nil, err
		}
		terminalRoot = config.Workspace.Root()
	}
	server := &Server{
		runtime:     runtime,
		switchWatch: make(chan struct{}, 1),
		stateDir:    config.StateDir,
		token:       config.Token,
		version:     config.Version,
		shutdown:    make(chan struct{}),
		terminal:    terminal.NewManager(terminalRoot, config.Shell),
		eventHub:    events.NewHub[filewatch.Event](),
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", server.health)
	mux.HandleFunc("GET /api/session", server.session)
	mux.HandleFunc("POST /api/workspace/open", server.authorized(server.openWorkspace))
	mux.HandleFunc("GET /api/terminal/shells", server.authorized(server.terminalShells))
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
	return s.currentRuntime().editor.Snapshot()
}

func (s *Server) Serve(ctx context.Context, listener net.Listener) error {
	defer s.terminal.CloseAll()
	watchContext, cancelWatch := context.WithCancel(ctx)
	defer cancelWatch()
	runtime := s.currentRuntime()
	var watcher *filewatch.Watcher
	var err error
	if runtime.workspace != nil {
		watcher, err = filewatch.New(runtime.workspace.Root(), runtime.ignore.Ignore)
		if err != nil {
			return fmt.Errorf("start file watcher: %w", err)
		}
	}
	watchDone := make(chan struct{})
	go func() {
		defer close(watchDone)
		s.watchLoop(watchContext, watcher, runtime)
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
	runtime := s.currentRuntime()
	workspacePath := ""
	name := ""
	if runtime.workspace != nil {
		workspacePath = runtime.workspace.Root()
		name = path.Base(strings.ReplaceAll(workspacePath, "\\", "/"))
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"token":     s.token,
		"workspace": workspacePath,
		"name":      name,
		"version":   s.version,
		"editor":    runtime.editor.Snapshot(),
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
	writeJSON(w, http.StatusOK, s.currentRuntime().editor.Snapshot())
}

func (s *Server) terminalShells(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"shells": s.terminal.Profiles()})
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
