package webassets

import (
	"embed"
	"fmt"
	"io/fs"
)

//go:embed all:dist
var files embed.FS

func Read(name string) ([]byte, error) {
	return files.ReadFile("dist/" + name)
}

func Open(name string) (fs.File, error) {
	return files.Open("dist/" + name)
}

func MustRead(name string) []byte {
	data, err := Read(name)
	if err != nil {
		panic(fmt.Sprintf("embedded web asset %q: %v", name, err))
	}
	return data
}
