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
  report.welcomeTab = Boolean(document.querySelector(".welcome-tab")) &&
    document.querySelector(".welcome-tab img")?.getAttribute("src") === "/favicon.svg";
  report.layoutSashes = Boolean(document.querySelector("#sidebar-resizer")) &&
    Boolean(document.querySelector("#panel-resizer"));
  document.querySelector("#workspace-section-toggle").click();
  report.workspaceCollapsed =
    document.querySelector("#tree").hidden &&
    document.querySelector("#workspace-section-toggle").getAttribute("aria-expanded") === "false";
  document.querySelector("#workspace-section-toggle").click();
  document.querySelector('.menubar [data-menu="file"]').click();
  report.menu = !document.querySelector("#menubar-popover").hidden &&
    document.querySelectorAll("#menubar-popover button").length >= 8;

  document.querySelector('[data-unsupported="源代码管理"]').click();
  report.unsupportedDialog = await waitFor(() =>
    !document.querySelector(".dialog-layer").hidden &&
    document.querySelector("#dialog-title").textContent === "服务不支持"
  );
  document.querySelector(".dialog-x").click();

  document.querySelector("#new-file").click();
  report.customPrompt = await waitFor(() =>
    !document.querySelector(".dialog-layer").hidden &&
    !document.querySelector("#dialog-field").hidden
  );
  document.querySelector(".dialog-x").click();

  document.querySelector("#add-terminal").click();
  report.terminalProfilePicker = await waitFor(() =>
    !document.querySelector(".dialog-layer").hidden &&
    document.querySelectorAll(".dialog-pick-item").length >= 1
  );
  report.terminalProfiles = [...document.querySelectorAll(".dialog-pick-item strong")].map((item) => item.textContent);
  document.querySelector(".dialog-x").click();

  window.dispatchEvent(new KeyboardEvent("keydown", { key: "P", ctrlKey: true, shiftKey: true, bubbles: true }));
  report.commandPalette = await waitFor(() =>
    !document.querySelector("#command-palette").hidden &&
    document.querySelectorAll("#command-palette-results button").length > 0
  );
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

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
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

  const goModRow = [...document.querySelectorAll(".tree-row")].find((row) => row.dataset.path === "go.mod");
  goModRow?.click();
  report.fileTabIcon = await waitFor(() =>
    Boolean(document.querySelector("#tabbar .tab.active .tab-file-icon.codicon"))
  );

  const names = (root) =>
    [...root.querySelectorAll(".tab .tab-name")].map((item) => item.textContent);
  const activeName = (root) =>
    root.querySelector(".tab.active .tab-name")?.textContent || "";
  const tabNamed = (root, name) =>
    [...root.querySelectorAll(".tab")].find(
      (tab) => tab.querySelector(".tab-name")?.textContent === name,
    );
  const left = document.querySelector("#tabbar");
  const right = document.querySelector("#split-tabbar");

  tabNamed(left, "欢迎")?.querySelector(".tab-close")?.click();
  report.initialWelcomeClosed = await waitFor(() =>
    !names(left).includes("欢迎") && activeName(left) === "go.mod"
  );

  document.querySelector("#split-editor-button").click();
  report.splitEditor = await waitFor(() =>
    !document.querySelector("#split-editor-shell").hidden &&
    document.querySelectorAll(".editors .monaco-editor").length >= 2 &&
    activeName(left) === "go.mod" &&
    activeName(right) === "go.mod"
  );
  report.afterSplitState = { left: names(left), right: names(right) };

  const goSumRow = [...document.querySelectorAll(".tree-row")].find((row) => row.dataset.path === "go.sum");
  goSumRow?.click();
  report.splitDifferentFiles = await waitFor(() =>
    activeName(left) === "go.mod" &&
    activeName(right) === "go.sum"
  );
  report.afterGoSumState = {
    row: Boolean(goSumRow),
    left: names(left),
    right: names(right),
    leftActive: activeName(left),
    rightActive: activeName(right),
  };

  const tsconfigRow = [...document.querySelectorAll(".tree-row")].find((row) => row.dataset.path === "tsconfig.json");
  tsconfigRow?.click();
  report.rightGroupKeepsTabs = await waitFor(() =>
    activeName(right) === "tsconfig.json" &&
    ["go.mod", "go.sum", "tsconfig.json"].every((name) => names(right).includes(name))
  );

  tabNamed(left, "go.mod")?.click();
  report.leftTabDoesNotReplaceRight = await waitFor(() =>
    activeName(left) === "go.mod" &&
    activeName(right) === "tsconfig.json" &&
    ["go.mod", "go.sum", "tsconfig.json"].every((name) => names(right).includes(name))
  );

  tabNamed(right, "go.sum")?.click();
  report.rightTabDoesNotReplaceLeft = await waitFor(() =>
    activeName(right) === "go.sum" && activeName(left) === "go.mod"
  );

  document.querySelector("#split-editor-button").click();
  report.splitDoesNotToggleGroups = await waitFor(() =>
    !document.querySelector("#split-editor-shell").hidden &&
    names(right).length === 3
  );

  document.querySelector('.menubar [data-menu="help"]').click();
  await waitFor(() => !document.querySelector("#menubar-popover").hidden);
  document.querySelector('#menubar-popover [data-command="help.welcome"]').click();
  report.welcomeBelongsToActiveGroup = await waitFor(() =>
    activeName(right) === "欢迎" &&
    document.querySelector("#welcome").parentElement?.id === "split-editor-shell" &&
    !document.querySelector("#editor").hidden
  );

  tabNamed(right, "欢迎")?.querySelector(".tab-close")?.click();
  report.closeRightTabStaysInRightGroup = await waitFor(() =>
    activeName(right) === "go.sum" &&
    !names(right).includes("欢迎") &&
    activeName(left) === "go.mod"
  );

  tabNamed(right, "go.sum")?.querySelector(".tab-close")?.click();
  await waitFor(() => activeName(right) === "tsconfig.json" && names(right).length === 2);
  tabNamed(right, "tsconfig.json")?.querySelector(".tab-close")?.click();
  await waitFor(() => activeName(right) === "go.mod" && names(right).length === 1);
  tabNamed(right, "go.mod")?.querySelector(".tab-close")?.click();
  report.emptyRightGroupRemoved = await waitFor(() =>
    document.querySelector("#split-editor-shell").hidden &&
    activeName(left) === "go.mod" &&
    names(left).length >= 1
  );

  document.querySelector('.menubar [data-menu="terminal"]').click();
  await waitFor(() => !document.querySelector("#menubar-popover").hidden);
  document.querySelector('#menubar-popover [data-command="terminal.new"]').click();
  report.terminal = await waitFor(() =>
    !document.querySelector("#terminal-panel").hidden &&
    document.querySelectorAll("#terminal-tabs .terminal-tab").length >= 1 &&
    Boolean(document.querySelector(".terminal-instance .xterm"))
  );
  report.profileSelectRemoved = !document.querySelector("#terminal-shell-select");

  document.querySelector('.menubar [data-menu="help"]').click();
  await waitFor(() => !document.querySelector("#menubar-popover").hidden);
  document.querySelector('#menubar-popover [data-command="help.welcome"]').click();
  report.welcomeCommand = await waitFor(() =>
    Boolean(document.querySelector("#tabbar .welcome-tab.active")) &&
    !document.querySelector("#welcome").hidden &&
    document.querySelector("#editor").hidden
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
