package cli

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"syscall"
	"time"

	"sonnet/src/daemon"
	"sonnet/src/server"
	"sonnet/src/version"
	"sonnet/src/workspace"
)

const usage = `Sonnet - lightweight browser text editor

Usage:
  sonnet start [--workspace <dir>] [--addr <host:port>] [--shell <path>] [--no-open]
  sonnet stop
  sonnet status
  sonnet version
`

func Run(args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		fmt.Fprint(stderr, usage)
		return 2
	}
	switch args[0] {
	case "start":
		return start(args[1:], stdout, stderr)
	case "stop":
		return stop(stdout, stderr)
	case "status":
		return status(stdout)
	case "version":
		fmt.Fprintln(stdout, version.Version)
		return 0
	case "serve":
		return serve(args[1:], stderr)
	case "help", "-h", "--help":
		fmt.Fprint(stdout, usage)
		return 0
	default:
		fmt.Fprintf(stderr, "unknown command %q\n\n%s", args[0], usage)
		return 2
	}
}

func start(args []string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("start", flag.ContinueOnError)
	flags.SetOutput(stderr)
	selectedWorkspace := flags.String("workspace", "", "folder to open; omit to start without a workspace")
	address := flags.String("addr", daemon.DefaultAddress, "loopback listen address")
	noOpen := flags.Bool("no-open", false, "do not open the browser")
	shell := flags.String("shell", os.Getenv("SONNET_SHELL"), "shell executable for terminals")
	if err := flags.Parse(args); err != nil {
		return 2
	}
	if err := daemon.ValidateAddress(*address); err != nil {
		fmt.Fprintln(stderr, err)
		return 2
	}
	absoluteWorkspace := ""
	if *selectedWorkspace != "" {
		var err error
		absoluteWorkspace, err = filepath.Abs(*selectedWorkspace)
		if err != nil {
			fmt.Fprintf(stderr, "resolve workspace: %v\n", err)
			return 1
		}
		if _, err := workspace.Open(absoluteWorkspace); err != nil {
			fmt.Fprintln(stderr, err)
			return 1
		}
	}
	paths, err := daemon.ResolvePaths()
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	executable, err := os.Executable()
	if err != nil {
		fmt.Fprintf(stderr, "locate executable: %v\n", err)
		return 1
	}
	state, err := daemon.Launch(executable, absoluteWorkspace, *address, *shell, paths)
	if errors.Is(err, daemon.ErrAlreadyRunning) {
		fmt.Fprintf(stdout, "Sonnet is already running at %s\n", state.URL)
		return 0
	}
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	fmt.Fprintf(stdout, "Sonnet started at %s\n", state.URL)
	if state.Workspace != "" {
		fmt.Fprintf(stdout, "Workspace: %s\n", state.Workspace)
	}
	if !*noOpen {
		if err := openBrowser(state.URL); err != nil {
			fmt.Fprintf(stderr, "started, but could not open the browser: %v\n", err)
		}
	}
	return 0
}

func stop(stdout, stderr io.Writer) int {
	paths, err := daemon.ResolvePaths()
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	state, err := daemon.ReadState(paths.State)
	if errors.Is(err, daemon.ErrNotRunning) {
		fmt.Fprintln(stdout, "Sonnet is not running.")
		return 0
	}
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	if _, healthErr := daemon.HealthOf(state); healthErr != nil {
		daemon.RemoveOwnedState(paths.State, state.Token)
		fmt.Fprintln(stdout, "Removed stale daemon state.")
		return 0
	}
	if err := daemon.RequestStop(state); err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	daemon.RemoveOwnedState(paths.State, state.Token)
	fmt.Fprintln(stdout, "Sonnet stopped.")
	return 0
}

func status(stdout io.Writer) int {
	paths, err := daemon.ResolvePaths()
	if err != nil {
		fmt.Fprintln(stdout, err)
		return 1
	}
	state, err := daemon.ReadState(paths.State)
	if err != nil {
		fmt.Fprintln(stdout, "Sonnet is not running.")
		return 1
	}
	health, err := daemon.HealthOf(state)
	if err != nil {
		fmt.Fprintf(stdout, "Sonnet state is stale (pid %d).\n", state.PID)
		return 1
	}
	fmt.Fprintf(stdout, "Sonnet %s is running at %s (pid %d)\n",
		health.Version, state.URL, health.PID)
	if state.Workspace != "" {
		fmt.Fprintf(stdout, "Workspace: %s\n", state.Workspace)
	}
	return 0
}

func serve(args []string, stderr io.Writer) int {
	flags := flag.NewFlagSet("serve", flag.ContinueOnError)
	flags.SetOutput(stderr)
	statePath := flags.String("state", "", "private daemon state path")
	address := flags.String("addr", daemon.DefaultAddress, "listen address")
	root := flags.String("workspace", "", "workspace root")
	shell := flags.String("shell", os.Getenv("SONNET_SHELL"), "shell executable for terminals")
	if err := flags.Parse(args); err != nil {
		return 2
	}
	token := daemon.TokenFromEnvironment()
	if token == "" {
		fmt.Fprintln(stderr, "serve is an internal command and requires a daemon token")
		return 2
	}
	if err := daemon.ValidateAddress(*address); err != nil {
		fmt.Fprintln(stderr, err)
		return 2
	}
	var ws *workspace.Workspace
	if *root != "" {
		var err error
		ws, err = workspace.Open(*root)
		if err != nil {
			fmt.Fprintln(stderr, err)
			return 1
		}
	}
	if *statePath == "" {
		fmt.Fprintln(stderr, "--state is required")
		return 2
	}
	defer daemon.RemoveOwnedState(*statePath, token)

	listener, err := net.Listen("tcp", *address)
	if err != nil {
		fmt.Fprintf(stderr, "listen on %s: %v\n", *address, err)
		return 1
	}
	app, err := server.New(server.Config{
		Workspace: ws,
		Token:     token,
		Version:   version.Version,
		StateDir:  filepath.Dir(*statePath),
		Shell:     *shell,
	})
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	if err := app.Serve(ctx, listener); err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	return 0
}

func openBrowser(url string) error {
	var command *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		command = exec.Command("rundll32", "url.dll,FileProtocolHandler", url)
	case "linux":
		command = exec.Command("xdg-open", url)
	default:
		return errors.New("browser launch is only implemented for Windows and Linux")
	}
	if err := command.Start(); err != nil {
		return err
	}
	go func() {
		time.Sleep(10 * time.Second)
		_ = command.Wait()
	}()
	return nil
}
