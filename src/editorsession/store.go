package editorsession

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

const (
	maxTabs    = 100
	maxHistory = 50
)

type Settings struct {
	MarkdownLayout     string `json:"markdownLayout"`
	ScrollSync         bool   `json:"scrollSync"`
	ComparePath        string `json:"comparePath"`
	CompareLayout      string `json:"compareLayout"`
	TerminalHeight     int    `json:"terminalHeight"`
	PanelVisible       bool   `json:"panelVisible"`
	SidebarWidth       int    `json:"sidebarWidth"`
	EditorSplit        bool   `json:"editorSplit"`
	SecondaryPath      string `json:"secondaryPath"`
	WelcomeClosed      bool   `json:"welcomeClosed"`
	WelcomeActive      bool   `json:"welcomeActive"`
	WorkspaceCollapsed bool   `json:"workspaceCollapsed"`
}

type RecentWorkspace struct {
	Path       string    `json:"path"`
	Name       string    `json:"name"`
	LastOpened time.Time `json:"lastOpened"`
}

type Snapshot struct {
	Workspace   string            `json:"workspace"`
	Tabs        []string          `json:"tabs"`
	Active      string            `json:"active"`
	OpenHistory []string          `json:"openHistory"`
	Settings    Settings          `json:"settings"`
	Recent      []RecentWorkspace `json:"recent"`
	UpdatedAt   time.Time         `json:"updatedAt"`
}

type Update struct {
	Tabs     []string `json:"tabs"`
	Active   string   `json:"active"`
	Settings Settings `json:"settings"`
}

type persisted struct {
	Version     int       `json:"version"`
	Tabs        []string  `json:"tabs"`
	Active      string    `json:"active"`
	OpenHistory []string  `json:"openHistory"`
	Settings    Settings  `json:"settings"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

type Store struct {
	workspace  string
	path       string
	recentPath string
	volatile   bool
	mu         sync.RWMutex
	state      persisted
	recent     []RecentWorkspace
}

func Open(stateDir, workspace string) (*Store, error) {
	if err := os.MkdirAll(stateDir, 0o700); err != nil {
		return nil, err
	}
	workspace, err := filepath.Abs(workspace)
	if err != nil {
		return nil, err
	}
	workspace = filepath.Clean(workspace)
	identity := workspace
	if runtime.GOOS == "windows" {
		identity = strings.ToLower(identity)
	}
	sum := sha256.Sum256([]byte(identity))
	store := &Store{
		workspace:  workspace,
		path:       filepath.Join(stateDir, "workspace-"+hex.EncodeToString(sum[:8])+".json"),
		recentPath: filepath.Join(stateDir, "recent-workspaces.json"),
		state: persisted{
			Version: 1,
			Settings: Settings{
				MarkdownLayout: "editor",
				ScrollSync:     true,
				CompareLayout:  "split",
				TerminalHeight: 245,
				SidebarWidth:   300,
				WelcomeActive:  true,
			},
		},
	}
	if data, readErr := os.ReadFile(store.path); readErr == nil {
		_ = json.Unmarshal(data, &store.state)
	}
	store.sanitize()
	_ = store.loadRecent()
	store.updateRecent()
	if err := store.persist(); err != nil {
		return nil, err
	}
	return store, nil
}

func NewEmpty() *Store {
	store := &Store{
		state: persisted{
			Version: 1,
			Settings: Settings{
				MarkdownLayout: "editor",
				ScrollSync:     true,
				CompareLayout:  "split",
				TerminalHeight: 245,
				SidebarWidth:   300,
				WelcomeActive:  true,
			},
		},
		volatile: true,
	}
	store.sanitize()
	return store
}

func (s *Store) Snapshot() Snapshot {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return Snapshot{
		Workspace:   s.workspace,
		Tabs:        cloneStrings(s.state.Tabs),
		Active:      s.state.Active,
		OpenHistory: cloneStrings(s.state.OpenHistory),
		Settings:    s.state.Settings,
		Recent:      cloneRecent(s.recent),
		UpdatedAt:   s.state.UpdatedAt,
	}
}

func (s *Store) Update(update Update) (Snapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	previousActive := s.state.Active
	s.state.Tabs = sanitizePaths(update.Tabs, maxTabs)
	s.state.Active = cleanRelative(update.Active)
	if s.state.Active != "" && !contains(s.state.Tabs, s.state.Active) {
		s.state.Active = ""
	}
	if s.state.Active == "" && len(s.state.Tabs) > 0 {
		s.state.Active = s.state.Tabs[0]
	}
	s.state.Settings = sanitizeSettings(update.Settings)
	if s.state.Active != "" && s.state.Active != previousActive {
		s.state.OpenHistory = prependUnique(s.state.OpenHistory, s.state.Active, maxHistory)
	}
	s.state.UpdatedAt = time.Now().UTC()
	if err := s.persist(); err != nil {
		return Snapshot{}, err
	}
	return s.snapshotLocked(), nil
}

func (s *Store) Rename(from, to string) (Snapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	from = cleanRelative(from)
	to = cleanRelative(to)
	replace := func(value string) string {
		if value == from {
			return to
		}
		if strings.HasPrefix(value, from+"/") {
			return to + strings.TrimPrefix(value, from)
		}
		return value
	}
	for index, value := range s.state.Tabs {
		s.state.Tabs[index] = replace(value)
	}
	for index, value := range s.state.OpenHistory {
		s.state.OpenHistory[index] = replace(value)
	}
	s.state.Active = replace(s.state.Active)
	s.state.Settings.ComparePath = replace(s.state.Settings.ComparePath)
	s.state.Settings.SecondaryPath = replace(s.state.Settings.SecondaryPath)
	s.state.Tabs = unique(s.state.Tabs)
	s.state.OpenHistory = unique(s.state.OpenHistory)
	s.state.UpdatedAt = time.Now().UTC()
	if err := s.persist(); err != nil {
		return Snapshot{}, err
	}
	return s.snapshotLocked(), nil
}

func (s *Store) RemovePrefix(relative string) (Snapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	relative = cleanRelative(relative)
	removed := func(value string) bool {
		return value == relative || strings.HasPrefix(value, relative+"/")
	}
	tabs := s.state.Tabs[:0]
	for _, value := range s.state.Tabs {
		if !removed(value) {
			tabs = append(tabs, value)
		}
	}
	s.state.Tabs = tabs
	history := s.state.OpenHistory[:0]
	for _, value := range s.state.OpenHistory {
		if !removed(value) {
			history = append(history, value)
		}
	}
	s.state.OpenHistory = history
	if removed(s.state.Active) {
		s.state.Active = ""
		if len(s.state.Tabs) > 0 {
			s.state.Active = s.state.Tabs[0]
		}
	}
	if removed(s.state.Settings.ComparePath) {
		s.state.Settings.ComparePath = ""
	}
	if removed(s.state.Settings.SecondaryPath) {
		s.state.Settings.SecondaryPath = ""
		s.state.Settings.EditorSplit = false
	}
	s.state.UpdatedAt = time.Now().UTC()
	if err := s.persist(); err != nil {
		return Snapshot{}, err
	}
	return s.snapshotLocked(), nil
}

func (s *Store) snapshotLocked() Snapshot {
	return Snapshot{
		Workspace:   s.workspace,
		Tabs:        cloneStrings(s.state.Tabs),
		Active:      s.state.Active,
		OpenHistory: cloneStrings(s.state.OpenHistory),
		Settings:    s.state.Settings,
		Recent:      cloneRecent(s.recent),
		UpdatedAt:   s.state.UpdatedAt,
	}
}

func (s *Store) sanitize() {
	s.state.Version = 1
	s.state.Tabs = sanitizePaths(s.state.Tabs, maxTabs)
	s.state.OpenHistory = sanitizePaths(s.state.OpenHistory, maxHistory)
	s.state.Active = cleanRelative(s.state.Active)
	if s.state.Active != "" && !contains(s.state.Tabs, s.state.Active) {
		s.state.Active = ""
	}
	if s.state.Active == "" && len(s.state.Tabs) > 0 {
		s.state.Active = s.state.Tabs[0]
	}
	s.state.Settings = sanitizeSettings(s.state.Settings)
}

func sanitizeSettings(settings Settings) Settings {
	switch settings.MarkdownLayout {
	case "editor", "split", "preview":
	default:
		settings.MarkdownLayout = "editor"
	}
	settings.ComparePath = cleanRelative(settings.ComparePath)
	switch settings.CompareLayout {
	case "split", "inline":
	default:
		settings.CompareLayout = "split"
	}
	if settings.TerminalHeight < 100 || settings.TerminalHeight > 1200 {
		settings.TerminalHeight = 245
	}
	if settings.SidebarWidth < 160 || settings.SidebarWidth > 800 {
		settings.SidebarWidth = 300
	}
	settings.SecondaryPath = cleanRelative(settings.SecondaryPath)
	if settings.WelcomeClosed {
		settings.WelcomeActive = false
	}
	return settings
}

func sanitizePaths(values []string, limit int) []string {
	result := make([]string, 0, min(len(values), limit))
	for _, value := range values {
		value = cleanRelative(value)
		if value != "" && !contains(result, value) {
			result = append(result, value)
		}
		if len(result) == limit {
			break
		}
	}
	return result
}

func cleanRelative(value string) string {
	value = strings.ReplaceAll(strings.TrimSpace(value), "\\", "/")
	if value == "" || strings.HasPrefix(value, "/") {
		return ""
	}
	cleaned := path.Clean(value)
	if cleaned == "." || cleaned == ".." || strings.HasPrefix(cleaned, "../") {
		return ""
	}
	return cleaned
}

func prependUnique(values []string, value string, limit int) []string {
	result := make([]string, 0, min(len(values)+1, limit))
	result = append(result, value)
	for _, existing := range values {
		if existing != value && len(result) < limit {
			result = append(result, existing)
		}
	}
	return result
}

func unique(values []string) []string {
	result := values[:0]
	seen := make(map[string]struct{}, len(values))
	for _, value := range values {
		if _, exists := seen[value]; exists {
			continue
		}
		seen[value] = struct{}{}
		result = append(result, value)
	}
	return result
}

func contains(values []string, target string) bool {
	for _, value := range values {
		if value == target {
			return true
		}
	}
	return false
}

func cloneStrings(values []string) []string {
	result := make([]string, len(values))
	copy(result, values)
	return result
}

func cloneRecent(values []RecentWorkspace) []RecentWorkspace {
	result := make([]RecentWorkspace, len(values))
	copy(result, values)
	return result
}

func (s *Store) updateRecent() {
	if s.volatile {
		return
	}
	entry := RecentWorkspace{
		Path:       s.workspace,
		Name:       filepath.Base(s.workspace),
		LastOpened: time.Now().UTC(),
	}
	s.recent = prependRecent(s.recent, entry, 10)
	_ = writeJSONAtomic(s.recentPath, struct {
		Workspaces []RecentWorkspace `json:"workspaces"`
	}{Workspaces: s.recent})
}

func (s *Store) loadRecent() error {
	var value struct {
		Workspaces []RecentWorkspace `json:"workspaces"`
	}
	data, err := os.ReadFile(s.recentPath)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if err := json.Unmarshal(data, &value); err != nil {
		return nil
	}
	s.recent = value.Workspaces
	return nil
}

func prependRecent(values []RecentWorkspace, entry RecentWorkspace, limit int) []RecentWorkspace {
	result := []RecentWorkspace{entry}
	for _, existing := range values {
		if existing.Path != entry.Path && len(result) < limit {
			result = append(result, existing)
		}
	}
	return result
}

func (s *Store) persist() error {
	s.state.UpdatedAt = time.Now().UTC()
	if s.volatile {
		return nil
	}
	return writeJSONAtomic(s.path, s.state)
}

func writeJSONAtomic(target string, value any) error {
	data, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	temp, err := os.CreateTemp(filepath.Dir(target), ".sonnet-session-*")
	if err != nil {
		return err
	}
	name := temp.Name()
	defer os.Remove(name)
	if err := temp.Chmod(0o600); err != nil {
		temp.Close()
		return err
	}
	if _, err := temp.Write(data); err != nil {
		temp.Close()
		return err
	}
	if err := temp.Close(); err != nil {
		return err
	}
	return os.Rename(name, target)
}
