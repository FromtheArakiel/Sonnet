package server

import (
	"os"
)

var osNotExist = os.ErrNotExist

func processID() int {
	return os.Getpid()
}
