import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const port = process.argv[2] || "9223";
const output = process.argv[3];
const clickFile = process.argv[4] || "";
const waitMilliseconds = Number(process.argv[5] || 4000);
if (!output) {
  throw new Error("Usage: node tests/e2e/capture-ui.mjs <debug-port> <output.png> [file-to-click] [wait-ms]");
}

const pages = await fetch(`http://127.0.0.1:${port}/json`).then((response) => response.json());
const page =
  pages.find((entry) => entry.type === "page" && entry.url.startsWith("http://127.0.0.1")) ||
  pages.find((entry) => entry.type === "page" && entry.url.startsWith("https://")) ||
  pages.find((entry) => entry.type === "page");
if (!page) {
  throw new Error("No browser page is attached to the debugging port");
}
const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener("open", resolve, { once: true });
  socket.addEventListener("error", reject, { once: true });
});

let sequence = 0;
const pending = new Map();
const listeners = new Map();
const errors = [];
socket.addEventListener("message", (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) {
    const waiter = pending.get(message.id);
    pending.delete(message.id);
    waiter(message);
    return;
  }
  if (message.method === "Runtime.exceptionThrown") {
    errors.push({
      type: "exception",
      text: message.params.exceptionDetails.text,
      url: message.params.exceptionDetails.url,
      line: message.params.exceptionDetails.lineNumber,
    });
  }
  if (message.method === "Log.entryAdded" && message.params.entry.level === "error") {
    errors.push({
      type: "log",
      text: message.params.entry.text,
      url: message.params.entry.url,
    });
  }
  for (const listener of listeners.get(message.method) || []) {
    listener(message.params);
  }
});

function call(method, params = {}) {
  const id = ++sequence;
  socket.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve) => pending.set(id, resolve));
}

function waitEvent(method, timeout = 15_000) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, timeout);
    const listener = (params) => {
      clearTimeout(timer);
      const values = listeners.get(method) || [];
      listeners.set(
        method,
        values.filter((candidate) => candidate !== listener),
      );
      resolve(params);
    };
    listeners.set(method, [...(listeners.get(method) || []), listener]);
  });
}

await call("Runtime.enable");
await call("Log.enable");
await call("Page.enable");
await call("Emulation.setDeviceMetricsOverride", {
  width: 1440,
  height: 900,
  deviceScaleFactor: 1,
  mobile: false,
});

await new Promise((resolve) => setTimeout(resolve, waitMilliseconds));

let inspection = null;
if (clickFile && page.url.startsWith("http://127.0.0.1")) {
  const expression = `(async () => {
    const row = [...document.querySelectorAll(".tree-row")].find((item) => item.dataset.path === ${JSON.stringify(clickFile)});
    if (!row) return JSON.stringify({ clicked: false, reason: "tree row not found" });
    row.click();
    await new Promise((resolve) => setTimeout(resolve, 1500));
    return JSON.stringify({
      clicked: true,
      activeTab: document.querySelector(".tab.active .tab-name")?.textContent || "",
      activeFile: document.querySelector("#active-file")?.textContent || "",
      editorHidden: document.querySelector("#editor").hidden,
      welcomeHidden: document.querySelector("#welcome").hidden,
      monaco: Boolean(document.querySelector("#editor .monaco-editor")),
      status: document.querySelector("#status-message")?.textContent || "",
      languageStatus: document.querySelector("#editor-status")?.textContent || "",
      saveDisabled: document.querySelector("#save-button").disabled
    });
  })()`;
  const result = await call("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  inspection = JSON.parse(result.result.result.value);
}

const screenshot = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
const target = path.resolve(output);
await mkdir(path.dirname(target), { recursive: true });
await writeFile(target, Buffer.from(screenshot.result.data, "base64"));
console.log(JSON.stringify({ url: page.url, output: target, inspection, errors }, null, 2));
socket.close();
