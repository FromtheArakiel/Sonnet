//go:build windows

package terminal

import (
	"os"
	"os/exec"
	"strconv"
	"syscall"

	"github.com/aymanbagabas/go-pty"
)

func configureCommand(command *pty.Cmd) {
	const createNewProcessGroup = 0x00000200
	command.SysProcAttr = &syscall.SysProcAttr{
		CreationFlags: createNewProcessGroup,
		HideWindow:    true,
	}
}

func killProcessTree(process *os.Process) {
	if process == nil {
		return
	}
	command := exec.Command("taskkill", "/PID", strconv.Itoa(process.Pid), "/T", "/F")
	command.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	_ = command.Run()
	_ = process.Kill()
}
