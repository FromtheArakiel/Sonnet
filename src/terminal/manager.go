package terminal

import (
	"encoding/json"
	"log"
	"net/http"
	"net/url"
	"os"
	"runtime"
	"sync"
	"sync/atomic"
	"time"

	"github.com/aymanbagabas/go-pty"
	"github.com/gorilla/websocket"
)

const maxSessions int64 = 8

type Manager struct {
	root     string
	shell    string
	sessions atomic.Int64
	upgrader websocket.Upgrader
	mu       sync.Mutex
	active   map[uint64]*activeSession
	nextID   uint64
	closed   bool
	done     chan struct{}
	wg       sync.WaitGroup
}

type activeSession struct {
	connection *websocket.Conn
	terminal   pty.Pty
	process    *os.Process
	once       sync.Once
}

func NewManager(root, shell string) *Manager {
	manager := &Manager{
		root:   root,
		shell:  shell,
		active: make(map[uint64]*activeSession),
		done:   make(chan struct{}),
	}
	manager.upgrader = websocket.Upgrader{
		ReadBufferSize:  4096,
		WriteBufferSize: 4096,
		CheckOrigin:     sameOrigin,
	}
	return manager
}

func (m *Manager) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if !m.begin() {
		http.Error(w, "sonnet is shutting down", http.StatusServiceUnavailable)
		return
	}
	defer m.wg.Done()
	if m.sessions.Add(1) > maxSessions {
		m.sessions.Add(-1)
		http.Error(w, "too many terminal sessions", http.StatusTooManyRequests)
		return
	}
	defer m.sessions.Add(-1)

	connection, err := m.upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}

	terminal, err := pty.New()
	if err != nil {
		_ = connection.WriteMessage(websocket.TextMessage, []byte("Unable to create pseudo-terminal: "+err.Error()))
		_ = connection.Close()
		return
	}

	shell, args := loginShell(m.shell)
	command := terminal.Command(shell, args...)
	command.Dir = m.root
	command.Env = os.Environ()
	configureCommand(command)
	if err := command.Start(); err != nil {
		_ = connection.WriteMessage(websocket.TextMessage, []byte("Unable to start shell: "+err.Error()))
		_ = terminal.Close()
		_ = connection.Close()
		return
	}
	session := &activeSession{
		connection: connection,
		terminal:   terminal,
		process:    command.Process,
	}
	if !m.register(session) {
		session.stop()
		return
	}
	defer func() {
		m.unregister(session)
		session.stop()
	}()

	go func() {
		if err := command.Wait(); err != nil {
			log.Printf("terminal process: %v", err)
		}
	}()

	outputDone := make(chan struct{})
	go func() {
		defer close(outputDone)
		defer connection.Close()
		buffer := make([]byte, 32<<10)
		for {
			count, readErr := terminal.Read(buffer)
			if count > 0 {
				if writeErr := connection.WriteMessage(websocket.BinaryMessage, buffer[:count]); writeErr != nil {
					return
				}
			}
			if readErr != nil {
				return
			}
		}
	}()

inputLoop:
	for {
		messageType, data, readErr := connection.ReadMessage()
		if readErr != nil {
			break
		}
		switch messageType {
		case websocket.BinaryMessage:
			if _, err := terminal.Write(data); err != nil {
				break inputLoop
			}
		case websocket.TextMessage:
			var resize struct {
				Type string `json:"type"`
				Cols int    `json:"cols"`
				Rows int    `json:"rows"`
			}
			if json.Unmarshal(data, &resize) == nil && resize.Type == "resize" &&
				resize.Cols > 0 && resize.Rows > 0 && resize.Cols <= 1000 && resize.Rows <= 1000 {
				_ = terminal.Resize(resize.Cols, resize.Rows)
			}
		}
	}
	session.stop()
	<-outputDone
}

func (m *Manager) CloseAll() {
	m.mu.Lock()
	if !m.closed {
		m.closed = true
		sessions := make([]*activeSession, 0, len(m.active))
		for _, session := range m.active {
			sessions = append(sessions, session)
		}
		m.mu.Unlock()
		for _, session := range sessions {
			session.stop()
		}
		waited := make(chan struct{})
		go func() {
			m.wg.Wait()
			close(waited)
		}()
		select {
		case <-waited:
		case <-time.After(3 * time.Second):
		}
		close(m.done)
		return
	}
	done := m.done
	m.mu.Unlock()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
	}
}

func (m *Manager) begin() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return false
	}
	m.wg.Add(1)
	return true
}

func (m *Manager) register(session *activeSession) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return false
	}
	m.nextID++
	m.active[m.nextID] = session
	return true
}

func (m *Manager) unregister(session *activeSession) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for id, existing := range m.active {
		if existing == session {
			delete(m.active, id)
			return
		}
	}
}

func (s *activeSession) stop() {
	s.once.Do(func() {
		killProcessTree(s.process)
		_ = s.terminal.Close()
		_ = s.connection.Close()
	})
}

func sameOrigin(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	parsed, err := url.Parse(origin)
	return err == nil && parsed.Host == r.Host
}

func loginShell(configured string) (string, []string) {
	if configured != "" {
		return configured, shellArguments(configured)
	}
	if runtime.GOOS == "windows" {
		if shell := os.Getenv("COMSPEC"); shell != "" {
			return shell, nil
		}
		return "cmd.exe", nil
	}
	if shell := os.Getenv("SHELL"); shell != "" {
		return shell, []string{"-l"}
	}
	return "/bin/sh", nil
}

func shellArguments(_ string) []string {
	if runtime.GOOS != "windows" {
		return []string{"-l"}
	}
	return nil
}
