ifeq ($(OS),Windows_NT)
EXE := .exe
NPM := npm.cmd
else
EXE :=
NPM := npm
endif

PREFIX ?= bin
BINARY := $(PREFIX)/sonnet$(EXE)
WEB_MODULES := modules/web

.PHONY: deps web build build-linux build-windows test clean run

deps:
	go mod download
	$(NPM) --prefix $(WEB_MODULES) ci

web:
	$(NPM) --prefix $(WEB_MODULES) run build:web

build: web
	go build -trimpath -ldflags="-s -w" -o $(BINARY) ./src/cmd/sonnet

build-linux: web
	GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o $(PREFIX)/sonnet-linux-amd64 ./src/cmd/sonnet

build-windows: web
	GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o $(PREFIX)/sonnet-windows-amd64.exe ./src/cmd/sonnet

test: web
	go test ./...
	go vet ./...
	$(NPM) --prefix $(WEB_MODULES) run check:web

run: build
	$(BINARY) start

clean:
	go clean
	rm -rf "$(PREFIX)" src/web/dist
