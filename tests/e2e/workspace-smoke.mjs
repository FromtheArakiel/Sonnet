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

const expression = `(async () => {
  const waitFor = async (predicate, timeout = 8000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (predicate()) return true;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return false;
  };
  const report = {};
  report.compareShell = !document.querySelector("#diff-shell").hidden;
  report.compareDom = document.querySelector("#diff-editor").children.length > 0;
  report.compare = report.compareShell && report.compareDom;

  document.querySelector("#search-activity").click();
  const search = document.querySelector("#search-input");
  search.value = "SONNET";
  document.querySelector("#search-form").requestSubmit();
  report.search = await waitFor(() => document.querySelectorAll("#search-results .search-file").length > 0);

  window.dispatchEvent(new KeyboardEvent("keydown", { key: "p", ctrlKey: true, bubbles: true }));
  report.quickOpen = await waitFor(() =>
    !document.querySelector("#quick-open").hidden &&
    document.querySelectorAll("#quick-open-results button").length > 0
  );

  document.querySelector("#terminal-activity").click();
  report.terminal = await waitFor(() =>
    document.querySelectorAll("#terminal-tabs .terminal-tab").length === 1 &&
    Boolean(document.querySelector(".terminal-instance .xterm"))
  );
  return JSON.stringify(report);
})()`;
const result = await call("Runtime.evaluate", {
  expression,
  awaitPromise: true,
  returnByValue: true,
});
console.log(result.result.result.value);
socket.close();
