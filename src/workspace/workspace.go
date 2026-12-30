package workspace

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
)

const maxTextFileSize = 16 << 20
const maxAssetFileSize = 64 << 20

var (
	ErrOutsideRoot         = errors.New("path is outside the workspace")
	ErrTooLarge            = errors.New("file is larger than 16 MiB")
	ErrConflict            = errors.New("file changed since it was read")
	ErrAlreadyExists       = errors.New("target already exists")
	ErrInvalidMove         = errors.New("invalid move target")
	ErrBinary              = errors.New("binary files cannot be edited as text")
	ErrUnsupportedEncoding = errors.New("unsupported text encoding")
)

type Entry struct {
	Name     string  `json:"name"`
	Path     string  `json:"path"`
	IsDir    bool    `json:"isDir"`
	Hidden   bool    `json:"hidden"`
	Size     int64   `json:"size,omitempty"`
	Children []Entry `json:"children,omitempty"`
}

type Document struct {
	Path       string `json:"path"`
	Content    string `json:"content"`
	Revision   string `json:"revision"`
	Encoding   string `json:"encoding"`
	LineEnding string `json:"lineEnding"`
	Binary     bool   `json:"binary"`
	Size       int64  `json:"size"`
}

type FileInfo struct {
	Path       string `json:"path"`
	Revision   string `json:"revision"`
	Encoding   string `json:"encoding"`
	LineEnding string `json:"lineEnding"`
	Binary     bool   `json:"binary"`
	Size       int64  `json:"size"`
	ModifiedAt int64  `json:"modifiedAt"`
}

type TextFormat struct {
	Encoding   string
	LineEnding string
}

// Workspace owns the root and all path validation. Relative paths crossing the
// HTTP boundary always use slash separators.
type Workspace struct {
	root     string
	realRoot string
	mu       sync.RWMutex
}

func Open(root string) (*Workspace, error) {
	absolute, err := filepath.Abs(root)
	if err != nil {
		return nil, fmt.Errorf("resolve workspace: %w", err)
	}
	info, err := os.Stat(absolute)
	if err != nil {
		return nil, fmt.Errorf("open workspace: %w", err)
	}
	if !info.IsDir() {
		return nil, fmt.Errorf("workspace is not a directory: %s", absolute)
	}
	realRoot, err := filepath.EvalSymlinks(absolute)
	if err != nil {
		return nil, fmt.Errorf("resolve workspace links: %w", err)
	}
	return &Workspace{root: absolute, realRoot: realRoot}, nil
}

func (w *Workspace) Root() string {
	return w.root
}

func (w *Workspace) List(relative string) ([]Entry, error) {
	w.mu.RLock()
	defer w.mu.RUnlock()
	target, err := w.existing(relative)
	if err != nil {
		return nil, err
	}
	items, err := os.ReadDir(target)
	if err != nil {
		return nil, err
	}
	entries := make([]Entry, 0, len(items))
	for _, item := range items {
		info, infoErr := item.Info()
		if infoErr != nil {
			continue
		}
		path := filepath.ToSlash(filepath.Join(relative, item.Name()))
		entries = append(entries, Entry{
			Name:   item.Name(),
			Path:   path,
			IsDir:  item.IsDir(),
			Hidden: strings.HasPrefix(item.Name(), "."),
			Size:   info.Size(),
		})
	}
	sort.Slice(entries, func(i, j int) bool {
		if entries[i].IsDir != entries[j].IsDir {
			return entries[i].IsDir
		}
		return strings.ToLower(entries[i].Name) < strings.ToLower(entries[j].Name)
	})
	return entries, nil
}

func (w *Workspace) Read(relative string) (Document, error) {
	w.mu.RLock()
	defer w.mu.RUnlock()
	target, err := w.existing(relative)
	if err != nil {
		return Document{}, err
	}
	info, err := os.Stat(target)
	if err != nil {
		return Document{}, err
	}
	if info.IsDir() {
		return Document{}, fmt.Errorf("%s is a directory", relative)
	}
	if info.Size() > maxTextFileSize {
		return Document{}, ErrTooLarge
	}
	data, err := os.ReadFile(target)
	if err != nil {
		return Document{}, err
	}
	decoded, err := decodeText(data)
	if err != nil {
		return Document{}, err
	}
	return Document{
		Path:       filepath.ToSlash(relative),
		Content:    normalizeLineEndings(decoded.Content),
		Revision:   revision(data),
		Encoding:   decoded.Encoding,
		LineEnding: decoded.LineEnding,
		Binary:     decoded.Binary,
		Size:       info.Size(),
	}, nil
}

func (w *Workspace) Stat(relative string) (FileInfo, error) {
	w.mu.RLock()
	defer w.mu.RUnlock()
	target, err := w.existing(relative)
	if err != nil {
		return FileInfo{}, err
	}
	info, err := os.Stat(target)
	if err != nil {
		return FileInfo{}, err
	}
	if info.IsDir() {
		return FileInfo{}, fmt.Errorf("%s is a directory", relative)
	}
	if info.Size() > maxTextFileSize {
		return FileInfo{}, ErrTooLarge
	}
	data, err := os.ReadFile(target)
	if err != nil {
		return FileInfo{}, err
	}
	decoded, err := decodeText(data)
	if err != nil {
		return FileInfo{}, err
	}
	return FileInfo{
		Path:       filepath.ToSlash(relative),
		Revision:   revision(data),
		Encoding:   decoded.Encoding,
		LineEnding: decoded.LineEnding,
		Binary:     decoded.Binary,
		Size:       info.Size(),
		ModifiedAt: info.ModTime().UnixMilli(),
	}, nil
}

func (w *Workspace) IsFile(relative string) (bool, error) {
	w.mu.RLock()
	defer w.mu.RUnlock()
	target, err := w.existing(relative)
	if err != nil {
		return false, err
	}
	info, err := os.Stat(target)
	if err != nil {
		return false, err
	}
	return !info.IsDir(), nil
}

func (w *Workspace) ReadAsset(relative string) ([]byte, error) {
	w.mu.RLock()
	defer w.mu.RUnlock()
	target, err := w.existing(relative)
	if err != nil {
		return nil, err
	}
	info, err := os.Stat(target)
	if err != nil {
		return nil, err
	}
	if info.IsDir() {
		return nil, fmt.Errorf("%s is a directory", relative)
	}
	if info.Size() > maxAssetFileSize {
		return nil, ErrTooLarge
	}
	return os.ReadFile(target)
}

// Write creates missing files and checks the revision for existing ones. An
// empty revision is accepted for a new file and rejected if the file exists.
func (w *Workspace) Write(relative, content, expectedRevision string, requestedFormat ...TextFormat) (Document, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if len(content) > maxTextFileSize {
		return Document{}, ErrTooLarge
	}
	target, err := w.creatable(relative)
	if err != nil {
		return Document{}, err
	}
	current, readErr := os.ReadFile(target)
	exists := readErr == nil
	if readErr != nil && !errors.Is(readErr, fs.ErrNotExist) {
		return Document{}, readErr
	}
	currentRevision := ""
	format := TextFormat{Encoding: "utf-8", LineEnding: "lf"}
	mode := fs.FileMode(0o644)
	if exists {
		currentRevision = revision(current)
		currentDecoded, decodeErr := decodeText(current)
		if decodeErr != nil {
			return Document{}, decodeErr
		}
		if currentDecoded.Binary {
			return Document{}, ErrBinary
		}
		format = TextFormat{Encoding: currentDecoded.Encoding, LineEnding: currentDecoded.LineEnding}
		if info, statErr := os.Stat(target); statErr == nil {
			mode = info.Mode().Perm()
		}
	}
	if currentRevision != expectedRevision {
		return Document{}, ErrConflict
	}
	if len(requestedFormat) > 0 {
		if requestedFormat[0].Encoding != "" {
			format.Encoding = normalizeEncoding(requestedFormat[0].Encoding)
		}
		if requestedFormat[0].LineEnding != "" {
			format.LineEnding = normalizeLineEnding(requestedFormat[0].LineEnding)
		}
	}
	encoded, err := encodeText(content, format)
	if err != nil {
		return Document{}, err
	}
	if len(encoded) > maxTextFileSize {
		return Document{}, ErrTooLarge
	}
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return Document{}, err
	}
	if err := atomicWrite(target, encoded, mode); err != nil {
		return Document{}, err
	}
	decoded, err := decodeText(encoded)
	if err != nil {
		return Document{}, err
	}
	return Document{
		Path:       filepath.ToSlash(relative),
		Content:    normalizeLineEndings(decoded.Content),
		Revision:   revision(encoded),
		Encoding:   decoded.Encoding,
		LineEnding: decoded.LineEnding,
		Size:       int64(len(encoded)),
	}, nil
}

func (w *Workspace) Mkdir(relative string) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	target, err := w.creatable(relative)
	if err != nil {
		return err
	}
	return os.MkdirAll(target, 0o755)
}

func (w *Workspace) Delete(relative string) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if strings.TrimSpace(relative) == "" || relative == "." {
		return errors.New("cannot delete the workspace root")
	}
	if _, err := w.existing(relative); err != nil {
		return err
	}
	target, err := w.owned(relative)
	if err != nil {
		return err
	}
	return os.RemoveAll(target)
}

func (w *Workspace) Move(from, to string, overwrite bool) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if _, err := w.existing(from); err != nil {
		return err
	}
	source, err := w.owned(from)
	if err != nil {
		return err
	}
	target, err := w.creatable(to)
	if err != nil {
		return err
	}
	if source == target {
		return nil
	}
	sourceInfo, err := os.Lstat(source)
	if err != nil {
		return err
	}
	if sourceInfo.IsDir() && isWithin(source, target) {
		return ErrInvalidMove
	}
	if targetInfo, statErr := os.Stat(target); statErr == nil {
		if os.SameFile(sourceInfo, targetInfo) {
			// A case-only rename on a case-insensitive filesystem.
		} else if !overwrite {
			return ErrAlreadyExists
		} else if targetInfo.IsDir() {
			return ErrAlreadyExists
		} else if err := os.Remove(target); err != nil {
			return err
		}
	} else if !errors.Is(statErr, fs.ErrNotExist) {
		return statErr
	}
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return err
	}
	return os.Rename(source, target)
}

func (w *Workspace) owned(relative string) (string, error) {
	clean, err := cleanRelative(relative)
	if err != nil {
		return "", err
	}
	target := filepath.Join(w.root, clean)
	if !isWithin(w.root, target) {
		return "", ErrOutsideRoot
	}
	return target, nil
}

func (w *Workspace) existing(relative string) (string, error) {
	clean, err := cleanRelative(relative)
	if err != nil {
		return "", err
	}
	target := filepath.Join(w.root, clean)
	realTarget, err := filepath.EvalSymlinks(target)
	if err != nil {
		return "", err
	}
	if !isWithin(w.realRoot, realTarget) {
		return "", ErrOutsideRoot
	}
	return realTarget, nil
}

func (w *Workspace) creatable(relative string) (string, error) {
	clean, err := cleanRelative(relative)
	if err != nil {
		return "", err
	}
	if clean == "." {
		return "", errors.New("a file path is required")
	}
	target := filepath.Join(w.root, clean)
	existingParent := filepath.Dir(target)
	for {
		realParent, statErr := filepath.EvalSymlinks(existingParent)
		if statErr == nil {
			if !isWithin(w.realRoot, realParent) {
				return "", ErrOutsideRoot
			}
			missingPath, relErr := filepath.Rel(existingParent, target)
			if relErr != nil {
				return "", relErr
			}
			resolved := filepath.Join(realParent, missingPath)
			if !isWithin(w.realRoot, resolved) {
				return "", ErrOutsideRoot
			}
			return resolved, nil
		}
		if !errors.Is(statErr, fs.ErrNotExist) {
			return "", statErr
		}
		next := filepath.Dir(existingParent)
		if next == existingParent {
			return "", ErrOutsideRoot
		}
		existingParent = next
	}
}

func cleanRelative(relative string) (string, error) {
	if strings.ContainsRune(relative, '\x00') {
		return "", errors.New("path contains a null byte")
	}
	if strings.HasPrefix(relative, "/") || strings.HasPrefix(relative, `\`) {
		return "", ErrOutsideRoot
	}
	relative = filepath.FromSlash(relative)
	clean := filepath.Clean(relative)
	if filepath.IsAbs(clean) || filepath.VolumeName(clean) != "" ||
		clean == ".." || strings.HasPrefix(clean, ".."+string(filepath.Separator)) {
		return "", ErrOutsideRoot
	}
	return clean, nil
}

func isWithin(root, target string) bool {
	relative, err := filepath.Rel(root, target)
	if err != nil {
		return false
	}
	return relative == "." || (relative != ".." && !strings.HasPrefix(relative, ".."+string(filepath.Separator)))
}

func revision(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func atomicWrite(target string, data []byte, mode fs.FileMode) error {
	file, err := os.CreateTemp(filepath.Dir(target), ".sonnet-*")
	if err != nil {
		return err
	}
	name := file.Name()
	defer os.Remove(name)
	if err := file.Chmod(mode); err != nil {
		file.Close()
		return err
	}
	if _, err := file.Write(data); err != nil {
		file.Close()
		return err
	}
	if err := file.Sync(); err != nil {
		file.Close()
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	// Go's Windows and Unix rename implementations replace an existing target
	// through the platform primitive. Returning the error keeps a failed
	// replacement from degrading into a partially written in-place save.
	return os.Rename(name, target)
}
