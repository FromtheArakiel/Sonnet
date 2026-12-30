const port = process.argv[2] || "9223";
const pages = await fetch(`http://127.0.0.1:${port}/json`).then((response) => response.json());
const page = pages.find((entry) => entry.type === "page" && entry.url.startsWith("http://127.0.0.1:481"));
if (!page) {
  throw new Error("No Sonnet page is attached to the browser debugging port");
}

const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener("open", resolve, { once: true });
  socket.addEventListener("error", reject, { once: true });
});

let sequence = 0;
const pending = new Map();
socket.addEventListener("message", (event) => {
  const message = JSON.parse(event.data);
  const waiter = pending.get(message.id);
  if (waiter) {
    pending.delete(message.id);
    waiter(message);
  }
});

function call(method, params = {}) {
  const id = ++sequence;
  socket.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve) => pending.set(id, resolve));
}

const reportExpression = `JSON.stringify({
  heading: Boolean(document.querySelector("#preview h2#formula")),
  katex: Boolean(document.querySelector("#preview .katex")),
  highlight: Boolean(document.querySelector("#preview .hljs-keyword")),
  mermaid: Boolean(document.querySelector("#preview .mermaid-diagram svg")),
  table: Boolean(document.querySelector("#preview table")),
  task: Boolean(document.querySelector("#preview .task-list-item")),
  localImage: (() => {
    const image = document.querySelector('#preview img[src*="/api/workspace/image"]');
    return Boolean(image && image.complete && image.naturalWidth > 0);
  })(),
  safeHtml: !document.querySelector("#preview script") && !document.querySelector("#preview [onerror]"),
  safeLinks: ![...document.querySelectorAll("#preview a")].some((link) => (link.getAttribute("href") || "").startsWith("javascript:")),
  xssExecuted: Boolean(window.__sonnet_xss),
  status: document.querySelector("#status-message")?.textContent || ""
})`;

let report = null;
const deadline = Date.now() + 20_000;
while (Date.now() < deadline) {
  const result = await call("Runtime.evaluate", {
    expression: reportExpression,
    returnByValue: true,
  });
  report = JSON.parse(result.result.result.value);
  if (report.mermaid && report.localImage) {
    break;
  }
  await new Promise((resolve) => setTimeout(resolve, 400));
}
console.log(JSON.stringify(report, null, 2));
socket.close();
