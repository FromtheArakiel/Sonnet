//go:build !windows

package terminal

import (
	"os"
	"syscall"

	"github.com/aymanbagabas/go-pty"
)

func configureCommand(command *pty.Cmd) {
	command.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
}

func killProcessTree(process *os.Process) {
	if process == nil {
		return
	}
	_ = syscall.Kill(-process.Pid, syscall.SIGKILL)
	_ = process.Kill()
}
