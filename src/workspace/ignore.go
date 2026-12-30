package workspace

import (
	"bufio"
	"errors"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
)

type ignoreRule struct {
	expression *regexp.Regexp
	negated    bool
	directory  bool
	segments   bool
}

// IgnoreMatcher is used by recursive scanners and the filesystem watcher. The
// interactive tree remains explicit and can still show an ignored directory.
type IgnoreMatcher struct {
	rules []ignoreRule
}

func NewIgnoreMatcher(root string) (*IgnoreMatcher, error) {
	matcher := &IgnoreMatcher{}
	matcher.add(".git", true, false)
	matcher.add("node_modules", true, false)
	matcher.add(".sonnet", true, false)

	file, err := os.Open(filepath.Join(root, ".sonnetignore"))
	if errors.Is(err, os.ErrNotExist) {
		return matcher, nil
	}
	if err != nil {
		return nil, err
	}
	defer file.Close()

	scanner := bufio.NewScanner(file)
	scanner.Buffer(make([]byte, 1024), 64<<10)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		negated := strings.HasPrefix(line, "!")
		if negated {
			line = strings.TrimSpace(strings.TrimPrefix(line, "!"))
		}
		directory := strings.HasSuffix(line, "/")
		line = strings.Trim(line, "/")
		if line != "" {
			matcher.add(line, directory, negated)
		}
	}
	if err := scanner.Err(); err != nil {
		return nil, err
	}
	return matcher, nil
}

func (m *IgnoreMatcher) Ignore(relative string, isDir bool) bool {
	relative = path.Clean(filepath.ToSlash(relative))
	if relative == "." || relative == "" {
		return false
	}
	ignored := false
	for _, rule := range m.rules {
		if rule.directory && !isDir {
			continue
		}
		if rule.segments {
			for _, segment := range strings.Split(relative, "/") {
				if rule.expression.MatchString(segment) {
					ignored = !rule.negated
					break
				}
			}
			continue
		}
		if rule.expression.MatchString(relative) {
			ignored = !rule.negated
		}
	}
	return ignored
}

func (m *IgnoreMatcher) add(expression string, directory, negated bool) {
	expression = strings.TrimPrefix(filepath.ToSlash(expression), "/")
	segments := !strings.Contains(expression, "/")
	m.rules = append(m.rules, ignoreRule{
		expression: regexp.MustCompile("^" + globExpression(expression) + "$"),
		negated:    negated,
		directory:  directory,
		segments:   segments,
	})
}

func globExpression(value string) string {
	runes := []rune(value)
	var result strings.Builder
	for index := 0; index < len(runes); index++ {
		switch runes[index] {
		case '*':
			if index+1 < len(runes) && runes[index+1] == '*' {
				index++
				if index+1 < len(runes) && runes[index+1] == '/' {
					index++
					result.WriteString("(?:.*/)?")
				} else {
					result.WriteString(".*")
				}
			} else {
				result.WriteString("[^/]*")
			}
		case '?':
			result.WriteString("[^/]")
		default:
			result.WriteString(regexp.QuoteMeta(string(runes[index])))
		}
	}
	return result.String()
}
