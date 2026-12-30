package terminal

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

type Profile struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Path    string `json:"path"`
	Default bool   `json:"default"`
	args    []string
}

func (p Profile) command() (string, []string) {
	return p.Path, append([]string(nil), p.args...)
}

func discoverProfiles(configured string) []Profile {
	profiles := make([]Profile, 0, 4)
	if configured != "" {
		profiles = append(profiles, Profile{
			ID:      "configured",
			Name:    profileName(configured),
			Path:    configured,
			Default: true,
			args:    profileArguments(configured, runtime.GOOS),
		})
	}
	if runtime.GOOS == "windows" {
		cmd := os.Getenv("COMSPEC")
		if cmd == "" {
			cmd = findExecutable("cmd.exe")
		}
		profiles = appendUniqueProfile(profiles, "cmd", "Command Prompt", cmd, nil, len(profiles) == 0)
		profiles = appendUniqueProfile(profiles, "powershell", "Windows PowerShell", findExecutable("powershell.exe", "pwsh.exe"), nil, len(profiles) == 0)
		return profiles
	}

	bash := findExecutable("bash")
	if bash != "" {
		profiles = appendUniqueProfile(profiles, "bash", "Bash", bash, []string{"-l"}, len(profiles) == 0)
	}
	if len(profiles) == 0 {
		fallback := os.Getenv("SHELL")
		if fallback == "" {
			fallback = findExecutable("sh")
		}
		if fallback == "" {
			fallback = "/bin/sh"
		}
		profiles = append(profiles, Profile{
			ID:      "shell",
			Name:    profileName(fallback),
			Path:    fallback,
			Default: true,
			args:    []string{"-l"},
		})
	}
	return profiles
}

func appendUniqueProfile(profiles []Profile, id, name, executable string, args []string, defaultProfile bool) []Profile {
	if executable == "" {
		return profiles
	}
	for _, profile := range profiles {
		if strings.EqualFold(profile.Path, executable) {
			return profiles
		}
	}
	return append(profiles, Profile{
		ID:      id,
		Name:    name,
		Path:    executable,
		Default: defaultProfile,
		args:    args,
	})
}

func findExecutable(names ...string) string {
	for _, name := range names {
		if path, err := exec.LookPath(name); err == nil {
			return path
		}
	}
	return ""
}

func profileName(executable string) string {
	base := strings.ToLower(strings.TrimSuffix(filepath.Base(executable), filepath.Ext(executable)))
	switch base {
	case "powershell", "pwsh":
		return "PowerShell"
	case "cmd":
		return "Command Prompt"
	case "bash":
		return "Bash"
	case "zsh":
		return "Zsh"
	case "sh":
		return "Shell"
	default:
		if base == "" {
			return "Custom Shell"
		}
		return executable
	}
}

func profileArguments(executable, operatingSystem string) []string {
	if operatingSystem == "windows" {
		return nil
	}
	return []string{"-l"}
}
