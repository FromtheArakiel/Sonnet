import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";

export class TerminalSession {
  constructor(host, token, shellId = "") {
    this.host = host;
    this.token = token;
    this.shellId = shellId;
    this.socket = null;
    this.resizeObserver = null;
    this.reconnectTimer = null;
    this.reconnectAttempt = 0;
    this.disposed = false;
    this.encoder = new TextEncoder();
    this.terminal = new Terminal({
      cursorBlink: true,
      fontFamily: '"Cascadia Mono", Consolas, "Courier New", monospace',
      fontSize: 13,
      lineHeight: 1.2,
      scrollback: 5000,
      theme: {
        background: "#181818",
        foreground: "#cccccc",
        cursor: "#aeafad",
        selectionBackground: "#264f78",
        black: "#000000",
        red: "#cd3131",
        green: "#0dbc79",
        yellow: "#e5e510",
        blue: "#2472c8",
        magenta: "#bc3fbc",
        cyan: "#11a8cd",
        white: "#e5e5e5",
        brightBlack: "#666666",
        brightRed: "#f14c4c",
        brightGreen: "#23d18b",
        brightYellow: "#f5f543",
        brightBlue: "#3b8eea",
        brightMagenta: "#d670d6",
        brightCyan: "#29b8db",
        brightWhite: "#e5e5e5",
      },
    });
    this.fitAddon = new FitAddon();
    this.terminal.loadAddon(this.fitAddon);
    this.terminal.onData((data) => {
      if (this.socket?.readyState === WebSocket.OPEN) {
        this.socket.send(this.encoder.encode(data));
      }
    });
    this.terminal.onResize(({ cols, rows }) => this.sendResize(cols, rows));
  }

  mount() {
    if (!this.host.querySelector(".xterm")) {
      this.terminal.open(this.host);
      this.resizeObserver = new ResizeObserver(() => this.fit());
      this.resizeObserver.observe(this.host);
      this.connect();
    }
    requestAnimationFrame(() => {
      this.fit();
      this.terminal.focus();
    });
  }

  connect() {
    if (this.disposed) {
      return;
    }
    clearTimeout(this.reconnectTimer);
    const scheme = location.protocol === "https:" ? "wss:" : "ws:";
    const url =
      `${scheme}//${location.host}/ws/terminal?token=${encodeURIComponent(this.token)}` +
      (this.shellId ? `&shell=${encodeURIComponent(this.shellId)}` : "");
    const socket = new WebSocket(url);
    socket.binaryType = "arraybuffer";
    this.socket = socket;

    socket.addEventListener("open", () => {
      if (this.socket !== socket) {
        socket.close();
        return;
      }
      this.reconnectAttempt = 0;
      this.sendResize(this.terminal.cols, this.terminal.rows);
    });
    socket.addEventListener("message", (event) => {
      if (this.socket !== socket) {
        return;
      }
      if (typeof event.data === "string") {
        this.terminal.write(event.data);
      } else {
        this.terminal.write(new Uint8Array(event.data));
      }
    });
    socket.addEventListener("close", () => {
      if (this.socket !== socket || this.disposed) {
        return;
      }
      this.socket = null;
      const delay = Math.min(500 * 2 ** this.reconnectAttempt, 10_000);
      this.reconnectAttempt++;
      this.terminal.write(`\r\n\x1b[90m[连接已断开，${Math.round(delay / 1000)} 秒后重连]\x1b[0m\r\n`);
      this.reconnectTimer = setTimeout(() => this.connect(), delay);
    });
    socket.addEventListener("error", () => {
      // The close event owns retry scheduling.
    });
  }

  sendResize(cols, rows) {
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify({ type: "resize", cols, rows }));
    }
  }

  fit() {
    if (this.host.clientWidth > 0 && this.host.clientHeight > 0) {
      this.fitAddon.fit();
    }
  }

  dispose() {
    this.disposed = true;
    clearTimeout(this.reconnectTimer);
    this.resizeObserver?.disconnect();
    this.socket?.close();
    this.socket = null;
    this.terminal.dispose();
  }
}
