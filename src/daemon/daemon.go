package daemon

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"time"

	"sonnet/src/version"
)

const (
	DefaultAddress = "127.0.0.1:4810"
	tokenEnv       = "SONNET_DAEMON_TOKEN"
)

var (
	ErrAlreadyRunning = errors.New("sonnet is already running")
	ErrNotRunning     = errors.New("sonnet is not running")
)

type State struct {
	PID       int       `json:"pid"`
	URL       string    `json:"url"`
	Token     string    `json:"token"`
	Workspace string    `json:"workspace"`
	Shell     string    `json:"shell,omitempty"`
	StartedAt time.Time `json:"startedAt"`
}

type Health struct {
	OK      bool   `json:"ok"`
	Version string `json:"version"`
	PID     int    `json:"pid"`
}

type Paths struct {
	Dir   string
	State string
	Log   string
}

func ResolvePaths() (Paths, error) {
	if custom := os.Getenv("SONNET_HOME"); custom != "" {
		absolute, err := filepath.Abs(custom)
		if err != nil {
			return Paths{}, err
		}
		return Paths{
			Dir:   absolute,
			State: filepath.Join(absolute, "daemon.json"),
			Log:   filepath.Join(absolute, "sonnet.log"),
		}, nil
	}
	config, err := os.UserConfigDir()
	if err != nil {
		return Paths{}, fmt.Errorf("resolve user config directory: %w", err)
	}
	dir := filepath.Join(config, "Sonnet")
	return Paths{
		Dir:   dir,
		State: filepath.Join(dir, "daemon.json"),
		Log:   filepath.Join(dir, "sonnet.log"),
	}, nil
}

func ReadState(path string) (State, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return State{}, ErrNotRunning
		}
		return State{}, err
	}
	var state State
	if err := json.Unmarshal(data, &state); err != nil {
		return State{}, fmt.Errorf("read daemon state: %w", err)
	}
	if state.PID == 0 || state.URL == "" || state.Token == "" {
		return State{}, errors.New("daemon state is incomplete")
	}
	return state, nil
}

func Launch(executable, workspace, address, shell string, paths Paths) (State, error) {
	if state, err := ReadState(paths.State); err == nil && isHealthy(state) {
		return state, ErrAlreadyRunning
	}
	if err := os.MkdirAll(paths.Dir, 0o700); err != nil {
		return State{}, err
	}
	// A stale state belongs to a process that no longer owns this address.
	// Removing it also makes the atomic rename below portable to Windows.
	_ = os.Remove(paths.State)
	token, err := newToken()
	if err != nil {
		return State{}, err
	}
	logFile, err := os.OpenFile(paths.Log, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return State{}, err
	}
	defer logFile.Close()

	cmd := exec.Command(
		executable,
		"serve",
		"--state", paths.State,
		"--addr", address,
	)
	if workspace != "" {
		cmd.Args = append(cmd.Args, "--workspace", workspace)
	}
	if shell != "" {
		cmd.Args = append(cmd.Args, "--shell", shell)
	}
	cmd.Env = append(os.Environ(), tokenEnv+"="+token)
	cmd.Stdout = logFile
	cmd.Stderr = logFile
	cmd.Stdin = nil
	configureDetached(cmd)
	if err := cmd.Start(); err != nil {
		return State{}, fmt.Errorf("start daemon: %w", err)
	}
	state := State{
		PID:       cmd.Process.Pid,
		URL:       "http://" + address,
		Token:     token,
		Workspace: workspace,
		Shell:     shell,
		StartedAt: time.Now(),
	}
	if err := writeState(paths.State, state); err != nil {
		_ = cmd.Process.Kill()
		return State{}, err
	}
	_ = cmd.Process.Release()

	deadline := time.Now().Add(8 * time.Second)
	for time.Now().Before(deadline) {
		if isHealthy(state) {
			return state, nil
		}
		time.Sleep(75 * time.Millisecond)
	}
	_ = stopWithFallback(state)
	removeIfOwned(paths.State, token)
	return State{}, fmt.Errorf("daemon did not become ready; inspect %s", paths.Log)
}

func RequestStop(state State) error {
	request, err := http.NewRequest(http.MethodPost, state.URL+"/api/shutdown", nil)
	if err != nil {
		return err
	}
	request.Header.Set("Authorization", "Bearer "+state.Token)
	client := &http.Client{Timeout: 2 * time.Second}
	response, err := client.Do(request)
	if err == nil {
		_, _ = io.Copy(io.Discard, response.Body)
		response.Body.Close()
	}
	if err != nil || response.StatusCode != http.StatusAccepted {
		return stopWithFallback(state)
	}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if !isHealthy(state) {
			return nil
		}
		time.Sleep(75 * time.Millisecond)
	}
	return stopWithFallback(state)
}

func RemoveOwnedState(path, token string) {
	removeIfOwned(path, token)
}

func TokenFromEnvironment() string {
	return os.Getenv(tokenEnv)
}

func HealthOf(state State) (Health, error) {
	client := &http.Client{Timeout: 750 * time.Millisecond}
	response, err := client.Get(state.URL + "/api/health")
	if err != nil {
		return Health{}, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return Health{}, fmt.Errorf("health check returned %s", response.Status)
	}
	var health Health
	if err := json.NewDecoder(io.LimitReader(response.Body, 64<<10)).Decode(&health); err != nil {
		return Health{}, err
	}
	if !health.OK || health.PID != state.PID {
		return Health{}, errors.New("daemon identity does not match state")
	}
	return health, nil
}

func isHealthy(state State) bool {
	_, err := HealthOf(state)
	return err == nil
}

func stopWithFallback(state State) error {
	process, err := os.FindProcess(state.PID)
	if err != nil {
		return nil
	}
	if err := process.Kill(); err != nil && !errors.Is(err, os.ErrProcessDone) {
		return fmt.Errorf("stop daemon: %w", err)
	}
	return nil
}

func writeState(path string, state State) error {
	data, err := json.MarshalIndent(state, "", "  ")
	if err != nil {
		return err
	}
	temp, err := os.CreateTemp(filepath.Dir(path), "daemon-*.json")
	if err != nil {
		return err
	}
	name := temp.Name()
	defer os.Remove(name)
	if err := temp.Chmod(0o600); err != nil {
		temp.Close()
		return err
	}
	if _, err := temp.Write(append(data, '\n')); err != nil {
		temp.Close()
		return err
	}
	if err := temp.Close(); err != nil {
		return err
	}
	if err := os.Rename(name, path); err != nil {
		// Unlike Unix, Windows does not replace an existing destination. State
		// files are tiny and private, so replacing directly is an acceptable
		// compatibility fallback.
		if writeErr := os.WriteFile(path, append(data, '\n'), 0o600); writeErr != nil {
			return err
		}
	}
	return nil
}

func removeIfOwned(path, token string) {
	state, err := ReadState(path)
	if err == nil && state.Token == token {
		_ = os.Remove(path)
	}
}

func newToken() (string, error) {
	value := make([]byte, 32)
	if _, err := rand.Read(value); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(value), nil
}

func ValidateAddress(address string) error {
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		return fmt.Errorf("invalid address %q: use host:port", address)
	}
	if host == "localhost" {
		return nil
	}
	ip := net.ParseIP(host)
	if ip == nil || !ip.IsLoopback() {
		return errors.New("Sonnet only listens on loopback addresses")
	}
	return nil
}

func Version() string {
	return version.Version
}
