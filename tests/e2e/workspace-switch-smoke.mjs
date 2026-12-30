const port = process.argv[2] || "9223";
const initialWorkspace = process.argv[3] || "";
const pages = await fetch(`http://127.0.0.1:${port}/json`).then((response) => response.json());
const page = pages.find((entry) => entry.type === "page" && entry.url.startsWith("http://127.0.0.1"));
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
  const waitFor = async (predicate, timeout = 10000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (predicate()) return true;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return false;
  };
  const original = ${JSON.stringify(initialWorkspace)} || document.querySelector("#welcome-workspace-path").textContent;
  const separator = original.includes("\\\\") ? "\\\\" : "/";
  const runFileCommand = async (command, path) => {
    document.querySelector('.menubar [data-menu="file"]').click();
    await waitFor(() => !document.querySelector("#menubar-popover").hidden);
    document.querySelector('#menubar-popover [data-command="' + command + '"]').click();
    await waitFor(() => !document.querySelector(".dialog-layer").hidden && !document.querySelector("#dialog-field").hidden);
    document.querySelector("#dialog-input").value = path;
    document.querySelector("#dialog-confirm").click();
  };

  await runFileCommand("file.openFolder", original + separator + "docs");
  const folderOpened = await waitFor(() =>
    document.querySelector("#workspace-caption").textContent === "docs" &&
    [...document.querySelectorAll(".tree-row")].some((row) => row.dataset.path === "development-plan.md")
  );

  await runFileCommand("file.open", original + separator + "go.mod");
  const fileOpened = await waitFor(() =>
    document.querySelector(".tab.active .tab-name")?.textContent === "go.mod" &&
    !document.querySelector("#editor").hidden
  );
  return JSON.stringify({
    folderOpened,
    fileOpened,
    workspace: document.querySelector("#welcome-workspace-path").textContent,
    activeTab: document.querySelector(".tab.active .tab-name")?.textContent || "",
    monaco: Boolean(document.querySelector("#editor .monaco-editor"))
  });
})()`;
const result = await call("Runtime.evaluate", {
  expression,
  awaitPromise: true,
  returnByValue: true,
});
console.log(result.result.result.value);
socket.close();
