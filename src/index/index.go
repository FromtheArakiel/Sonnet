package index

import (
	"bytes"
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"sonnet/src/filewatch"
	"sonnet/src/workspace"
)

const (
	maxSearchFileSize = 16 << 20
	maxMatchesPerFile = 20
)

type File struct {
	Path       string    `json:"path"`
	Size       int64     `json:"size"`
	ModifiedAt time.Time `json:"modifiedAt"`
	searchPath string
}

type SearchOptions struct {
	Query         string `json:"query"`
	Regex         bool   `json:"regex"`
	CaseSensitive bool   `json:"caseSensitive"`
	MaxResults    int    `json:"maxResults"`
	MaxFiles      int    `json:"maxFiles"`
}

type Match struct {
	Line   int    `json:"line"`
	Column int    `json:"column"`
	Text   string `json:"text"`
}

type SearchResult struct {
	Path    string  `json:"path"`
	Matches []Match `json:"matches"`
}

type scoredFile struct {
	file  File
	score int
}

func ValidateOptions(options SearchOptions) error {
	_, err := newMatcher(options)
	return err
}

type Index struct {
	root   string
	ignore *workspace.IgnoreMatcher
	mu     sync.RWMutex
	files  map[string]File
}

func New(root string, ignore *workspace.IgnoreMatcher) (*Index, error) {
	index := &Index{
		root:   root,
		ignore: ignore,
		files:  make(map[string]File),
	}
	if err := index.rescan(); err != nil {
		return nil, err
	}
	return index, nil
}

func (i *Index) Len() int {
	i.mu.RLock()
	defer i.mu.RUnlock()
	return len(i.files)
}

func (i *Index) Match(query string, limit int) []File {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	terms := strings.Fields(strings.ToLower(strings.TrimSpace(query)))
	best := make([]scoredFile, 0, limit)
	i.mu.RLock()
	for _, file := range i.files {
		score := matchScore(file.searchPath, terms)
		if score < 0 {
			continue
		}
		candidate := scoredFile{file: file, score: score}
		if len(best) < limit {
			best = append(best, candidate)
			sortScored(best)
			continue
		}
		last := best[len(best)-1]
		if candidate.score < last.score ||
			(candidate.score == last.score && file.Path > last.file.Path) {
			continue
		}
		best[len(best)-1] = candidate
		sortScored(best)
	}
	i.mu.RUnlock()
	result := make([]File, len(best))
	for position := range best {
		result[position] = best[position].file
	}
	return result
}

func (i *Index) Search(ctx context.Context, options SearchOptions, emit func(SearchResult) error) error {
	if options.Query == "" {
		return errors.New("search query is required")
	}
	if options.MaxResults <= 0 || options.MaxResults > 5000 {
		options.MaxResults = 500
	}
	if options.MaxFiles <= 0 || options.MaxFiles > 100_000 {
		options.MaxFiles = 10_000
	}
	searchContext, cancel := context.WithCancel(ctx)
	defer cancel()
	locate, err := newMatcher(options)
	if err != nil {
		return err
	}

	type searchJob struct {
		file File
	}
	type searchOutput struct {
		result SearchResult
		err    error
	}
	paths := i.snapshot()
	if len(paths) > options.MaxFiles {
		paths = paths[:options.MaxFiles]
	}
	workers := min(max(runtime.GOMAXPROCS(0), 1), 8)
	jobs := make(chan searchJob, workers*2)
	outputs := make(chan searchOutput, workers*2)
	var workersDone sync.WaitGroup
	var resultCount atomic.Int64

	for worker := 0; worker < workers; worker++ {
		workersDone.Add(1)
		go func() {
			defer workersDone.Done()
			for job := range jobs {
				if searchContext.Err() != nil {
					return
				}
				matches, err := searchFile(filepath.Join(i.root, filepath.FromSlash(job.file.Path)), locate)
				if err != nil {
					continue
				}
				if len(matches) == 0 {
					continue
				}
				outputs <- searchOutput{result: SearchResult{Path: job.file.Path, Matches: matches}}
			}
		}()
	}
	go func() {
		defer close(jobs)
		for _, file := range paths {
			select {
			case <-searchContext.Done():
				return
			case jobs <- searchJob{file: file}:
			}
		}
	}()
	go func() {
		workersDone.Wait()
		close(outputs)
	}()

	for output := range outputs {
		if output.err != nil {
			continue
		}
		if err := emit(output.result); err != nil {
			cancel()
			return err
		}
		if resultCount.Add(1) >= int64(options.MaxResults) {
			cancel()
			return nil
		}
	}
	return searchContext.Err()
}

func (i *Index) Apply(event filewatch.Event) {
	relative := filepath.ToSlash(filepath.Clean(filepath.FromSlash(event.Path)))
	if relative == "." || strings.HasPrefix(relative, "../") || filepath.IsAbs(relative) {
		return
	}
	switch event.Operation {
	case "removed", "renamed":
		i.remove(relative)
	case "created", "written":
		info, err := os.Stat(filepath.Join(i.root, filepath.FromSlash(relative)))
		if err != nil {
			i.remove(relative)
			return
		}
		if info.IsDir() {
			i.scanSubtree(relative)
			return
		}
		if i.ignore != nil && i.ignore.Ignore(relative, false) {
			i.remove(relative)
			return
		}
		i.mu.Lock()
		i.files[relative] = indexedFile(relative, info.Size(), info.ModTime())
		i.mu.Unlock()
	}
}

func (i *Index) rescan() error {
	files := make(map[string]File)
	err := filepath.WalkDir(i.root, func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return nil
		}
		relative, err := filepath.Rel(i.root, path)
		if err != nil {
			return nil
		}
		relative = filepath.ToSlash(relative)
		if relative == "." {
			return nil
		}
		if entry.IsDir() {
			if i.ignore != nil && i.ignore.Ignore(relative, true) {
				return filepath.SkipDir
			}
			return nil
		}
		if i.ignore != nil && i.ignore.Ignore(relative, false) {
			return nil
		}
		info, err := entry.Info()
		if err != nil {
			return nil
		}
		files[relative] = indexedFile(relative, info.Size(), info.ModTime())
		return nil
	})
	if err != nil {
		return err
	}
	i.mu.Lock()
	i.files = files
	i.mu.Unlock()
	return nil
}

func (i *Index) scanSubtree(relative string) {
	root := filepath.Join(i.root, filepath.FromSlash(relative))
	_ = filepath.WalkDir(root, func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return nil
		}
		item, err := filepath.Rel(i.root, path)
		if err != nil {
			return nil
		}
		item = filepath.ToSlash(item)
		if entry.IsDir() {
			if i.ignore != nil && i.ignore.Ignore(item, true) {
				return filepath.SkipDir
			}
			return nil
		}
		if i.ignore != nil && i.ignore.Ignore(item, false) {
			return nil
		}
		info, err := entry.Info()
		if err != nil {
			return nil
		}
		i.mu.Lock()
		i.files[item] = indexedFile(item, info.Size(), info.ModTime())
		i.mu.Unlock()
		return nil
	})
}

func (i *Index) remove(relative string) {
	i.mu.Lock()
	defer i.mu.Unlock()
	delete(i.files, relative)
	prefix := relative + "/"
	for path := range i.files {
		if strings.HasPrefix(path, prefix) {
			delete(i.files, path)
		}
	}
}

func (i *Index) snapshot() []File {
	i.mu.RLock()
	files := make([]File, 0, len(i.files))
	for _, file := range i.files {
		files = append(files, file)
	}
	i.mu.RUnlock()
	sort.Slice(files, func(left, right int) bool {
		return files[left].Path < files[right].Path
	})
	return files
}

func searchFile(path string, locate func([]byte) int) ([]Match, error) {
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if info.IsDir() || info.Size() == 0 || info.Size() > maxSearchFileSize {
		return nil, nil
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	if isBinary(data) {
		return nil, nil
	}
	matches := make([]Match, 0, 4)
	lineNumber := 0
	for len(data) > 0 && len(matches) < maxMatchesPerFile {
		lineNumber++
		end := bytes.IndexByte(data, '\n')
		line := data
		if end >= 0 {
			line = data[:end]
			data = data[end+1:]
		} else {
			data = nil
		}
		line = bytes.TrimSuffix(line, []byte{'\r'})
		location := locate(line)
		if location < 0 {
			continue
		}
		if location >= len(line) {
			location = len(line)
		}
		column := location + 1
		if column > 1<<20 {
			column = 1 << 20
		}
		matches = append(matches, Match{
			Line:   lineNumber,
			Column: column,
			Text:   previewLine(line, location),
		})
	}
	return matches, nil
}

func newMatcher(options SearchOptions) (func([]byte) int, error) {
	if options.Regex {
		expression := options.Query
		if !options.CaseSensitive {
			expression = "(?i)" + expression
		}
		compiled, err := regexp.Compile(expression)
		if err != nil {
			return nil, err
		}
		return func(line []byte) int {
			location := compiled.FindIndex(line)
			if location == nil {
				return -1
			}
			return location[0]
		}, nil
	}
	if options.CaseSensitive {
		needle := []byte(options.Query)
		return func(line []byte) int { return bytes.Index(line, needle) }, nil
	}
	original := []byte(options.Query)
	needle := bytes.ToLower(original)
	if isASCII(needle) {
		return func(line []byte) int { return indexFoldASCII(line, needle) }, nil
	}
	compiled, err := regexp.Compile("(?i)" + regexp.QuoteMeta(options.Query))
	if err != nil {
		return nil, err
	}
	return func(line []byte) int {
		location := compiled.FindIndex(line)
		if location == nil {
			return -1
		}
		return location[0]
	}, nil
}

func indexFoldASCII(haystack, lowerNeedle []byte) int {
	if len(lowerNeedle) == 0 {
		return 0
	}
	last := len(haystack) - len(lowerNeedle)
	for start := 0; start <= last; start++ {
		if foldASCII(haystack[start]) != lowerNeedle[0] {
			continue
		}
		matched := true
		for offset := 1; offset < len(lowerNeedle); offset++ {
			if foldASCII(haystack[start+offset]) != lowerNeedle[offset] {
				matched = false
				break
			}
		}
		if matched {
			return start
		}
	}
	return -1
}

func foldASCII(value byte) byte {
	if value >= 'A' && value <= 'Z' {
		return value + ('a' - 'A')
	}
	return value
}

func isASCII(value []byte) bool {
	for _, character := range value {
		if character >= utf8.RuneSelf {
			return false
		}
	}
	return true
}

func previewLine(line []byte, location int) string {
	const limit = 240
	start := max(location-80, 0)
	end := min(start+limit, len(line))
	if end-start < limit && end == len(line) {
		start = max(end-limit, 0)
	}
	text := strings.TrimSpace(string(line[start:end]))
	if start > 0 {
		text = "…" + text
	}
	if end < len(line) {
		text += "…"
	}
	return text
}

func isBinary(data []byte) bool {
	sample := data
	if len(sample) > 8192 {
		sample = sample[:8192]
	}
	return bytes.IndexByte(sample, 0) >= 0
}

func matchScore(path string, terms []string) int {
	if len(terms) == 0 {
		return 0
	}
	for _, term := range terms {
		if !strings.Contains(path, term) {
			return -1
		}
	}
	base := path
	if slash := strings.LastIndexByte(path, '/'); slash >= 0 {
		base = path[slash+1:]
	}
	query := strings.Join(terms, " ")
	score := len(path)
	switch {
	case base == query:
		score = 100_000
	case strings.HasPrefix(base, query):
		score = 50_000 - len(path)
	case strings.Contains(base, terms[0]):
		score = 20_000 - len(path)
	default:
		score = 10_000 - len(path)
	}
	return score
}

func sortScored(values []scoredFile) {
	slices.SortFunc(values, func(left, right scoredFile) int {
		if left.score != right.score {
			if left.score < right.score {
				return 1
			}
			return -1
		}
		return strings.Compare(left.file.Path, right.file.Path)
	})
}

func indexedFile(path string, size int64, modified time.Time) File {
	return File{
		Path:       path,
		Size:       size,
		ModifiedAt: modified,
		searchPath: strings.ToLower(path),
	}
}
