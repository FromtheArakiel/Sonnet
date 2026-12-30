import * as monaco from "monaco-editor";
import { TerminalSession } from "./terminal.js";
import { ProjectSearch } from "./search.js";
import { QuickOpen } from "./quick-open.js";
import "katex/dist/katex.min.css";
import "highlight.js/styles/github-dark-dimmed.css";
import "./styles.css";

globalThis.MonacoEnvironment = {
  getWorker(_moduleId, label) {
    if (label === "json") {
      return new Worker(new URL("./workers/json.js", import.meta.url), { type: "module" });
    }
    if (label === "css" || label === "scss" || label === "less") {
      return new Worker(new URL("./workers/css.js", import.meta.url), { type: "module" });
    }
    if (label === "html" || label === "handlebars" || label === "razor") {
      return new Worker(new URL("./workers/html.js", import.meta.url), { type: "module" });
    }
    if (label === "typescript" || label === "javascript") {
      return new Worker(new URL("./workers/typescript.js", import.meta.url), { type: "module" });
    }
    return new Worker(new URL("./workers/editor.js", import.meta.url), { type: "module" });
  },
};

class ApiError extends Error {
  constructor(message, status, payload) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.payload = payload;
  }
}

function requiredElement(selector) {
  const value = document.querySelector(selector);
  if (!(value instanceof HTMLElement)) {
    throw new Error(`Missing interface element: ${selector}`);
  }
  return value;
}

function requiredButton(selector) {
  const value = document.querySelector(selector);
  if (!(value instanceof HTMLButtonElement)) {
    throw new Error(`Missing interface button: ${selector}`);
  }
  return value;
}

const elements = {
  workspaceName: requiredElement("#workspace-name"),
  workspaceCaption: requiredElement("#workspace-caption"),
  recentWorkspaces: requiredElement("#recent-workspaces"),
  welcomeWorkspacePath: requiredElement("#welcome-workspace-path"),
  tree: requiredElement("#tree"),
  explorerActivity: requiredButton("#explorer-activity"),
  searchActivity: requiredButton("#search-activity"),
  explorerView: requiredElement("#explorer-view"),
  searchView: requiredElement("#search-view"),
  welcome: requiredElement("#welcome"),
  editor: requiredElement("#editor"),
  editors: requiredElement(".editors"),
  previewShell: requiredElement("#preview-shell"),
  preview: requiredElement("#preview"),
  toc: requiredElement("#markdown-toc"),
  tabbar: requiredElement("#tabbar"),
  saveButton: requiredButton("#save-button"),
  previewButton: requiredButton("#preview-button"),
  compareButton: requiredButton("#compare-button"),
  renameEntry: requiredButton("#rename-entry"),
  deleteEntry: requiredButton("#delete-entry"),
  terminalPanel: requiredElement("#terminal-panel"),
  terminalTabs: requiredElement("#terminal-tabs"),
  terminalHosts: requiredElement("#terminal-hosts"),
  addTerminal: requiredButton("#add-terminal"),
  statusMessage: requiredElement("#status-message"),
  editorStatus: requiredElement("#editor-status"),
  externalNotice: requiredElement("#external-notice"),
  externalMessage: requiredElement("#external-message"),
  reloadExternal: requiredButton("#reload-external"),
  overwriteExternal: requiredButton("#overwrite-external"),
  dismissExternal: requiredButton("#dismiss-external"),
  diffShell: requiredElement("#diff-shell"),
  diffEditor: requiredElement("#diff-editor"),
  compareLabel: requiredElement("#compare-label"),
  exitCompare: requiredButton("#exit-compare"),
  quickOpenInput: /** @type {HTMLInputElement} */ (requiredElement("#quick-open-input")),
  quickOpenResults: requiredElement("#quick-open-results"),
};
const scrollSync = /** @type {HTMLInputElement} */ (requiredElement("#scroll-sync"));
const compareLayout = /** @type {HTMLSelectElement} */ (requiredElement("#compare-layout"));

let session;
let editorState = {
  tabs: [],
  active: "",
  openHistory: [],
  settings: {
    markdownLayout: "editor",
    scrollSync: true,
    comparePath: "",
    compareLayout: "split",
    terminalHeight: 245,
  },
  recent: [],
};
let currentDocument = null;
let editor;
let previewRenderer;
let previewRendererPromise;
let diffEditor;
let compareDocument;
let quickOpen;
let projectSearch;
let terminalSessions = [];
let activeTerminalId = 0;
let nextTerminalId = 1;
let terminalResizeTimer;
let selectedPath = "";
let draggedPath = "";
let cursorStatus = "";
let externalConflict = null;
let syncingScroll = false;
let treeRefreshTimer;
let diskSyncTimer;
let previewTimer;
const expandedPaths = new Set();
const directoryPanes = new WeakMap();
const dirty = () =>
  Boolean(currentDocument && currentDocument.model.getAlternativeVersionId() !== currentDocument.savedVersion);

async function request(path, options = {}) {
  const headers = new Headers(options.headers);
  if (session?.token) {
    headers.set("Authorization", `Bearer ${session.token}`);
  }
  if (options.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(path, { ...options, headers });
  if (response.status === 204) {
    return null;
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new ApiError(payload.error || `请求失败 (${response.status})`, response.status, payload);
  }
  return payload;
}

async function initialize() {
  session = await fetch("/api/session").then(async (response) => {
    if (!response.ok) {
      throw new Error("无法读取 Sonnet 会话");
    }
    return response.json();
  });
  editorState = {
    ...session.editor,
    tabs: Array.isArray(session.editor?.tabs) ? session.editor.tabs : [],
    openHistory: Array.isArray(session.editor?.openHistory) ? session.editor.openHistory : [],
    recent: Array.isArray(session.editor?.recent) ? session.editor.recent : [],
    settings: session.editor?.settings || editorState.settings,
  };
  elements.workspaceName.textContent = `${session.name} — Sonnet`;
  elements.workspaceCaption.textContent = session.name;
  elements.workspaceCaption.title = session.workspace;
  elements.welcomeWorkspacePath.textContent = session.workspace;
  elements.statusMessage.textContent = `Sonnet ${session.version} · ${session.workspace}`;
  compareLayout.value = editorState.settings.compareLayout || "split";
  applyTerminalHeight();
  quickOpen = new QuickOpen(
    elements.quickOpenInput,
    elements.quickOpenResults,
    async (query, signal) => {
      const result = await request(`/api/files/index?q=${encodeURIComponent(query)}&limit=60`, { signal });
      return result.files;
    },
    (filePath) => void openDocument(filePath),
  );
  projectSearch = new ProjectSearch(elements.searchView, () => session.token, (filePath, line) => {
    void openFileAtLine(filePath, line);
  });
  const recent = editorState.recent
    ?.filter((entry) => entry.path !== session.workspace)
    .slice(0, 3)
    .map((entry) => entry.name);
  elements.recentWorkspaces.textContent = recent?.length ? `最近工作区：${recent.join(" · ")}` : "";
  scrollSync.checked = editorState.settings.scrollSync !== false;
  bindEvents();
  await loadTree();
  subscribeEvents();
  renderTabs();
  if (editorState.active) {
    await openDocument(editorState.active, null, false);
  }
  if (editorState.active && editorState.settings.comparePath) {
    await enterCompare(editorState.settings.comparePath, false);
  }
}

async function persistEditorState(update) {
  const next = {
    tabs: update.tabs ?? editorState.tabs,
    active: update.active ?? editorState.active,
    settings: update.settings ?? editorState.settings,
  };
  editorState = await request("/api/editor/session", {
    method: "PUT",
    body: JSON.stringify(next),
  });
  renderTabs();
  return editorState;
}

function renderTabs() {
  elements.tabbar.replaceChildren();
  if (!editorState.tabs.length) {
    const placeholder = document.createElement("div");
    placeholder.className = "tab-placeholder";
    placeholder.textContent = "未打开文件";
    elements.tabbar.append(placeholder);
    return;
  }
  for (const filePath of editorState.tabs) {
    const tab = document.createElement("div");
    tab.className = `tab${filePath === editorState.active ? " active" : ""}`;
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", String(filePath === editorState.active));
    tab.title = filePath;
    tab.tabIndex = 0;

    const dot = document.createElement("span");
    dot.className = `tab-dot${dirty() && currentDocument?.path === filePath ? " dirty" : ""}`;
    const name = document.createElement("span");
    name.className = "tab-name";
    name.textContent = filePath.split("/").pop() || filePath;
    const close = document.createElement("button");
    close.type = "button";
    close.className = "tab-close";
    close.title = "关闭";
    close.setAttribute("aria-label", `关闭 ${filePath}`);
    close.textContent = "×";
    close.addEventListener("click", (event) => {
      event.stopPropagation();
      void closeTab(filePath);
    });
    tab.addEventListener("click", () => void openDocument(filePath));
    tab.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        void openDocument(filePath);
      }
    });
    tab.addEventListener("auxclick", (event) => {
      if (event.button === 1) {
        void closeTab(filePath);
      }
    });
    tab.append(dot, name, close);
    elements.tabbar.append(tab);
  }
}

async function closeTab(filePath) {
  if (currentDocument?.path === filePath && dirty() && !confirm(`“${filePath}”有未保存的更改，仍要关闭吗？`)) {
    return;
  }
  const tabs = editorState.tabs.filter((value) => value !== filePath);
  let active = editorState.active;
  if (active === filePath) {
    const index = editorState.tabs.indexOf(filePath);
    active = tabs[Math.min(index, tabs.length - 1)] || "";
  }
  try {
    await persistEditorState({ tabs, active });
    if (currentDocument?.path === filePath) {
      clearCurrentDocument();
    }
    if (active) {
      await openDocument(active, null, false);
    }
  } catch (error) {
    setStatus(errorMessage(error), true);
  }
}

async function openDocument(filePath, row = null, persist = true) {
  if (currentDocument?.path === filePath) {
    if (compareDocument) {
      await exitCompare();
    }
    editor?.focus();
    return;
  }
  if (dirty() && !confirm(`“${currentDocument.path}”有未保存的更改，仍要打开其他文件吗？`)) {
    return;
  }
  try {
    const documentValue = await request(`/api/files?path=${encodeURIComponent(filePath)}`);
    if (documentValue.binary) {
      setStatus(`“${filePath}”是二进制文件，不能在文本编辑器中打开`, true);
      return;
    }
    ensureEditor();
    clearCurrentDocument();
    const uri = monaco.Uri.parse(`sonnet:///workspace/${encodeFilePath(documentValue.path)}`);
    const model = monaco.editor.createModel(documentValue.content, undefined, uri);
    currentDocument = {
      path: documentValue.path,
      revision: documentValue.revision,
      savedVersion: model.getAlternativeVersionId(),
      encoding: documentValue.encoding,
      lineEnding: documentValue.lineEnding,
      model,
    };
    editor.setModel(model);
    editor.updateOptions({ readOnly: false });

    selectedPath = documentValue.path;
    if (row) {
      selectedPath = documentValue.path;
    }
    updateTreeSelection();
    elements.welcome.hidden = true;
    elements.saveButton.disabled = false;
    elements.compareButton.disabled = false;
    const markdown = isMarkdown(documentValue.path);
    elements.previewButton.disabled = !markdown;
    hideExternalNotice();
    updateDirtyState();
    applyMarkdownLayout();
    await maybeRenderMarkdown();
    if (persist) {
      const tabs = editorState.tabs.includes(documentValue.path)
        ? editorState.tabs
        : [...editorState.tabs, documentValue.path];
      await persistEditorState({ tabs, active: documentValue.path });
    }
    editor.focus();
  } catch (error) {
    setStatus(errorMessage(error), true);
  }
}

function clearCurrentDocument() {
  disposeCompareView();
  const oldModel = currentDocument?.model;
  currentDocument = null;
  externalConflict = null;
  elements.externalNotice.hidden = true;
  if (editor) {
    editor.setModel(null);
  }
  oldModel?.dispose();
  elements.editor.hidden = true;
  elements.editor.style.display = "";
  elements.previewShell.hidden = true;
  elements.welcome.hidden = false;
  elements.saveButton.disabled = true;
  elements.compareButton.disabled = true;
  elements.previewButton.disabled = true;
  updateDirtyState();
  updateFormatStatus();
}

function encodeFilePath(value) {
  return value.split("/").map(encodeURIComponent).join("/");
}

function ensureEditor() {
  if (editor) {
    return;
  }
  editor = monaco.editor.create(elements.editor, {
    model: null,
    theme: "vs-dark",
    automaticLayout: true,
    fontFamily: '"Cascadia Mono", Consolas, "Courier New", monospace',
    fontSize: 14,
    lineHeight: 22,
    minimap: { enabled: true, scale: 1 },
    padding: { top: 8 },
    scrollBeyondLastLine: false,
    smoothScrolling: true,
    bracketPairColorization: { enabled: true },
    guides: { bracketPairs: "active", indentation: true },
    suggest: { showSnippets: true },
  });
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void saveDocument());
  editor.onDidChangeModelContent(() => {
    if (!currentDocument) {
      return;
    }
    updateDirtyState();
    if (isMarkdown(currentDocument.path)) {
      clearTimeout(previewTimer);
      previewTimer = setTimeout(() => void maybeRenderMarkdown(), 140);
    }
  });
  editor.onDidChangeCursorPosition(({ position }) => {
    cursorStatus = `行 ${position.lineNumber}，列 ${position.column}`;
    updateFormatStatus();
  });
  editor.onDidScrollChange(() => {
    if (!syncingScroll && editorState.settings.scrollSync && previewShellVisible()) {
      syncEditorToPreview();
    }
  });
}

function ensureDiffEditor() {
  if (diffEditor) {
    return;
  }
  diffEditor = monaco.editor.createDiffEditor(elements.diffEditor, {
    theme: "vs-dark",
    automaticLayout: true,
    originalEditable: false,
    readOnly: true,
    renderSideBySide: (editorState.settings.compareLayout || "split") === "split",
    renderSideBySideInlineBreakpoint: 0,
    enableSplitViewResizing: true,
    renderOverviewRuler: true,
    ignoreTrimWhitespace: false,
    diffCodeLens: true,
    scrollBeyondLastLine: false,
    fontFamily: '"Cascadia Mono", Consolas, "Courier New", monospace',
    fontSize: 14,
  });
}

async function enterCompare(filePath, persist = true) {
  if (!currentDocument || !filePath || filePath === currentDocument.path) {
    return;
  }
  try {
    const documentValue = await request(`/api/files?path=${encodeURIComponent(filePath)}`);
    if (documentValue.binary) {
      setStatus("二进制文件不能加入文本比较", true);
      return;
    }
    disposeCompareView();
    ensureDiffEditor();
    const uri = monaco.Uri.parse(`sonnet-compare:///workspace/${encodeFilePath(documentValue.path)}`);
    const model = monaco.editor.createModel(documentValue.content, undefined, uri);
    compareDocument = { path: documentValue.path, revision: documentValue.revision, model };
    diffEditor.setModel({ original: model, modified: currentDocument.model });
    diffEditor.updateOptions({
      renderSideBySide: (editorState.settings.compareLayout || "split") === "split",
    });
    elements.editor.hidden = true;
    elements.previewShell.hidden = true;
    elements.diffShell.hidden = false;
    elements.compareLabel.textContent = `${documentValue.path} ↔ ${currentDocument.path}`;
    elements.compareButton.textContent = "退出比较";
    elements.previewButton.disabled = true;
    if (persist) {
      await persistEditorState({
        settings: {
          ...editorState.settings,
          comparePath: documentValue.path,
        },
      });
    }
  } catch (error) {
    setStatus(errorMessage(error), true);
  }
}

function disposeCompareView() {
  if (diffEditor) {
    diffEditor.setModel(null);
  }
  compareDocument?.model.dispose();
  compareDocument = null;
  elements.diffShell.hidden = true;
  elements.compareButton.textContent = "比较";
  if (currentDocument) {
    elements.previewButton.disabled = !isMarkdown(currentDocument.path);
  }
}

async function exitCompare(persist = true) {
  if (!compareDocument) {
    return;
  }
  disposeCompareView();
  applyMarkdownLayout();
  if (persist) {
    try {
      await persistEditorState({
        settings: { ...editorState.settings, comparePath: "" },
      });
    } catch (error) {
      setStatus(errorMessage(error), true);
    }
  }
  editor?.focus();
}

async function chooseCompareTarget() {
  if (!currentDocument) {
    return;
  }
  if (compareDocument) {
    await exitCompare();
    return;
  }
  const candidate = prompt("输入要比较的工作区文件路径", "");
  if (candidate?.trim()) {
    await enterCompare(candidate.trim().replaceAll("\\", "/"));
  }
}

async function saveDocument(overrideRevision = null) {
  if (!currentDocument) {
    return;
  }
  const content = currentDocument.model.getValue();
  const savingVersion = currentDocument.model.getAlternativeVersionId();
  try {
    const saved = await request("/api/files", {
      method: "PUT",
      body: JSON.stringify({
        path: currentDocument.path,
        content,
        revision: overrideRevision ?? currentDocument.revision,
        encoding: currentDocument.encoding,
        lineEnding: currentDocument.lineEnding,
      }),
    });
    currentDocument.revision = saved.revision;
    currentDocument.savedVersion = savingVersion;
    currentDocument.encoding = saved.encoding;
    currentDocument.lineEnding = saved.lineEnding;
    hideExternalNotice();
    updateDirtyState();
    updateFormatStatus();
    await maybeRenderMarkdown();
    setStatus(`已保存 ${saved.path}`);
  } catch (error) {
    if (error instanceof ApiError && error.status === 409 && error.payload.metadata) {
      showExternalConflict(error.payload.metadata, false);
      return;
    }
    setStatus(errorMessage(error), true);
  }
}

function updateDirtyState() {
  elements.saveButton.textContent = dirty() ? "保存 *" : "保存";
  renderTabs();
}

function updateFormatStatus() {
  if (!currentDocument) {
    elements.editorStatus.textContent = "";
    return;
  }
  const format = `${currentDocument.encoding.toUpperCase()} · ${currentDocument.lineEnding.toUpperCase()}`;
  elements.editorStatus.textContent = [cursorStatus, format].filter(Boolean).join("  |  ");
}

function isMarkdown(filePath) {
  return /\.mdx?$/i.test(filePath);
}

function previewShellVisible() {
  return Boolean(currentDocument && !elements.previewShell.hidden && editorState.settings.markdownLayout !== "editor");
}

function applyMarkdownLayout() {
  if (!currentDocument) {
    return;
  }
  if (compareDocument) {
    return;
  }
  if (!isMarkdown(currentDocument.path)) {
    elements.editor.hidden = false;
    elements.editor.style.display = "";
    elements.previewShell.hidden = true;
    elements.editors.classList.remove("split");
    elements.previewButton.textContent = "预览";
    return;
  }
  const layout = editorState.settings.markdownLayout || "editor";
  elements.editors.classList.toggle("split", layout === "split");
  elements.editor.hidden = layout === "preview";
  elements.editor.style.display = "";
  elements.previewShell.hidden = layout === "editor";
    elements.previewButton.textContent = layout === "editor" ? "分栏预览" : layout === "split" ? "纯预览" : "返回源码";
}

async function cyclePreviewLayout() {
  if (!currentDocument || !isMarkdown(currentDocument.path)) {
    return;
  }
  const order = ["editor", "split", "preview"];
  const current = editorState.settings.markdownLayout || "editor";
  const layout = order[(order.indexOf(current) + 1) % order.length];
  try {
    await persistEditorState({
      settings: { ...editorState.settings, markdownLayout: layout },
    });
    applyMarkdownLayout();
    await maybeRenderMarkdown();
    if (layout !== "preview") {
      editor.focus();
    }
  } catch (error) {
    setStatus(errorMessage(error), true);
  }
}

async function ensurePreviewRenderer() {
  if (previewRenderer) {
    return previewRenderer;
  }
  previewRendererPromise ||= import("./markdown-preview.js");
  const module = await previewRendererPromise;
  previewRenderer = new module.MarkdownPreview(elements.preview, elements.toc, {
    resolveAsset: (filePath) =>
      `/api/workspace/image?token=${encodeURIComponent(session.token)}&path=${encodeURIComponent(filePath)}`,
    openLocal: (filePath) => void openDocument(filePath),
  });
  return previewRenderer;
}

async function maybeRenderMarkdown() {
  if (!currentDocument || !isMarkdown(currentDocument.path) || !previewShellVisible()) {
    return;
  }
  try {
    const renderer = await ensurePreviewRenderer();
    await renderer.render(currentDocument.model.getValue(), currentDocument.path);
  } catch (error) {
    elements.preview.textContent = `Markdown 渲染失败：${errorMessage(error)}`;
  }
}

function syncEditorToPreview() {
  if (!editor || !currentDocument) {
    return;
  }
  const visibleLine = (editor.getVisibleRanges()[0]?.startLineNumber || 1) - 1;
  let selected = null;
  for (const block of elements.preview.querySelectorAll("[data-source-line]")) {
    if (Number(block.getAttribute("data-source-line")) <= visibleLine) {
      selected = block;
    } else {
      break;
    }
  }
  if (!selected) {
    return;
  }
  syncingScroll = true;
  const delta = selected.getBoundingClientRect().top - elements.previewShell.getBoundingClientRect().top - 42;
  elements.previewShell.scrollTo({ top: elements.previewShell.scrollTop + delta, behavior: "auto" });
  setTimeout(() => {
    syncingScroll = false;
  }, 40);
}

function syncPreviewToEditor() {
  if (!editor || !currentDocument || !editorState.settings.scrollSync || syncingScroll) {
    return;
  }
  const shellTop = elements.previewShell.getBoundingClientRect().top + 40;
  const blocks = elements.preview.querySelectorAll("[data-source-line]");
  for (const block of blocks) {
    if (block.getBoundingClientRect().bottom >= shellTop) {
      const line = Number(block.getAttribute("data-source-line")) + 1;
      syncingScroll = true;
      editor.revealLineInCenterIfOutsideViewport(line, monaco.editor.ScrollType.Smooth);
      setTimeout(() => {
        syncingScroll = false;
      }, 50);
      break;
    }
  }
}

async function loadTree() {
  elements.tree.replaceChildren();
  try {
    const children = await createTreeEntries("", 0);
    if (!children.length) {
      const empty = document.createElement("div");
      empty.className = "tree-empty";
      empty.textContent = "此文件夹为空";
      elements.tree.append(empty);
    } else {
      elements.tree.append(...children);
    }
    updateTreeSelection();
  } catch (error) {
    setStatus(errorMessage(error), true);
  }
}

async function createTreeEntries(relativePath, depth) {
  const result = await request(`/api/workspace/tree?path=${encodeURIComponent(relativePath)}`);
  const fragment = [];
  for (const entry of result.entries) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "tree-row";
    row.dataset.path = entry.path;
    row.dataset.dir = String(entry.isDir);
    row.draggable = true;
    row.style.paddingLeft = `${7 + depth * 13}px`;
    row.title = entry.path;

    const chevron = document.createElement("span");
    chevron.className = "tree-chevron";
    const icon = document.createElement("span");
    icon.className = "tree-icon";
    icon.textContent = entry.isDir ? "▱" : "◇";
    const name = document.createElement("span");
    name.className = "tree-name";
    name.textContent = entry.name;
    row.append(chevron, icon, name);
    fragment.push(row);
    bindTreeRow(row, entry);

    if (entry.isDir) {
      const children = document.createElement("div");
      children.className = "tree-children";
      children.style.display = "none";
      fragment.push(children);
      const pane = {
        children,
        chevron,
        loaded: false,
        loading: false,
        depth,
        entry,
      };
      directoryPanes.set(row, pane);
      if (expandedPaths.has(entry.path)) {
        pane.children.style.display = "block";
        pane.children.classList.add("open");
        chevron.textContent = "⌄";
        pane.loaded = true;
        const nested = await createTreeEntries(entry.path, depth + 1);
        children.append(...nested);
      } else {
        chevron.textContent = "›";
      }
    }
  }
  return fragment;
}

function bindTreeRow(row, entry) {
  row.addEventListener("click", async () => {
    selectedPath = entry.path;
    updateTreeSelection();
    if (!entry.isDir) {
      await openDocument(entry.path, row);
      return;
    }
    const pane = directoryPanes.get(row);
    if (!pane) {
      return;
    }
    const opening = expandedPaths.has(entry.path);
    if (opening) {
      expandedPaths.delete(entry.path);
      pane.children.classList.remove("open");
      pane.children.style.display = "none";
      pane.chevron.textContent = "›";
    } else {
      expandedPaths.add(entry.path);
      pane.children.classList.add("open");
      pane.children.style.display = "block";
      pane.chevron.textContent = "⌄";
      if (!pane.loaded && !pane.loading) {
        pane.loading = true;
        try {
          const nested = await createTreeEntries(entry.path, pane.depth + 1);
          pane.children.append(...nested);
          pane.loaded = true;
        } finally {
          pane.loading = false;
        }
      }
    }
  });
  row.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    selectedPath = entry.path;
    updateTreeSelection();
    showContextMenu(event.clientX, event.clientY);
  });
  row.addEventListener("dragstart", (event) => {
    draggedPath = entry.path;
    event.dataTransfer?.setData("text/plain", entry.path);
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "move";
    }
  });
  row.addEventListener("dragover", (event) => {
    if (entry.isDir && draggedPath && draggedPath !== entry.path) {
      event.preventDefault();
      row.classList.add("drop-target");
    }
  });
  row.addEventListener("dragleave", () => row.classList.remove("drop-target"));
  row.addEventListener("drop", (event) => {
    if (!entry.isDir) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    row.classList.remove("drop-target");
    const source = event.dataTransfer?.getData("text/plain") || draggedPath;
    draggedPath = "";
    if (source && source !== entry.path) {
      void movePath(source, `${entry.path}/${source.split("/").pop()}`);
    }
  });
}

function updateTreeSelection() {
  for (const row of elements.tree.querySelectorAll(".tree-row")) {
    const value = /** @type {HTMLElement} */ (row).dataset.path || "";
    row.classList.toggle("selected", value === selectedPath);
  }
  elements.renameEntry.disabled = !selectedPath;
  elements.deleteEntry.disabled = !selectedPath;
}

function selectedDirectory() {
  if (!selectedPath) {
    return "";
  }
  const row = [...elements.tree.querySelectorAll(".tree-row")].find(
    (candidate) => /** @type {HTMLElement} */ (candidate).dataset.path === selectedPath,
  );
  if (row instanceof HTMLElement && row.dataset.dir === "true") {
    return selectedPath;
  }
  return selectedPath.includes("/") ? selectedPath.slice(0, selectedPath.lastIndexOf("/")) : "";
}

function selectedIsFile() {
  const row = [...elements.tree.querySelectorAll(".tree-row")].find(
    (candidate) => /** @type {HTMLElement} */ (candidate).dataset.path === selectedPath,
  );
  return row instanceof HTMLElement && row.dataset.dir === "false";
}

function showContextMenu(x, y) {
  document.querySelector(".context-menu")?.remove();
  const menu = document.createElement("div");
  menu.className = "context-menu";
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;
  const rename = document.createElement("button");
  rename.type = "button";
  rename.textContent = "重命名";
  rename.addEventListener("click", () => {
    menu.remove();
    void renameSelection();
  });
  const remove = document.createElement("button");
  remove.type = "button";
  remove.textContent = "删除";
  remove.addEventListener("click", () => {
    menu.remove();
    void deleteSelection();
  });
  menu.append(rename, remove);
  if (currentDocument && selectedIsFile() && selectedPath !== currentDocument.path) {
    const compare = document.createElement("button");
    compare.type = "button";
    compare.textContent = "与当前文件比较";
    compare.addEventListener("click", () => {
      menu.remove();
      void enterCompare(selectedPath);
    });
    menu.append(compare);
  }
  document.body.append(menu);
  setTimeout(() => document.addEventListener("click", () => menu.remove(), { once: true }), 0);
}

async function createEntry(kind) {
  const base = selectedDirectory();
  const placeholder = kind === "file" ? "例如：today.md" : "例如：notes";
  const value = prompt(
    `${kind === "file" ? "新建文件" : "新建文件夹"}${base ? `（位于 ${base}）` : "（工作区相对路径）"}`,
    placeholder,
  );
  if (!value?.trim()) {
    return;
  }
  const entered = value.trim().replaceAll("\\", "/");
  const relative = base && !entered.includes("/") ? `${base}/${entered}` : entered;
  try {
    if (kind === "file") {
      const created = await request("/api/files", {
        method: "PUT",
        body: JSON.stringify({ path: relative, content: "", revision: "" }),
      });
      await loadTree();
      await openDocument(created.path);
    } else {
      await request("/api/directories", {
        method: "POST",
        body: JSON.stringify({ path: relative }),
      });
      expandedPaths.add(relative);
      await loadTree();
    }
  } catch (error) {
    setStatus(errorMessage(error), true);
  }
}

async function renameSelection() {
  if (!selectedPath) {
    return;
  }
  const value = prompt("新路径（工作区相对路径）", selectedPath);
  if (!value?.trim()) {
    return;
  }
  await movePath(selectedPath, value.trim().replaceAll("\\", "/"));
}

async function deleteSelection() {
  if (!selectedPath) {
    return;
  }
  const target = selectedPath;
  if (!confirm(`确定删除“${target}”吗？文件夹中的内容也会被删除。`)) {
    return;
  }
  try {
    const result = await request(`/api/files?path=${encodeURIComponent(target)}`, { method: "DELETE" });
    editorState = result.editor;
    if (currentDocument && (currentDocument.path === target || currentDocument.path.startsWith(`${target}/`))) {
      clearCurrentDocument();
    } else if (compareDocument && (compareDocument.path === target || compareDocument.path.startsWith(`${target}/`))) {
      disposeCompareView();
      applyMarkdownLayout();
    }
    selectedPath = "";
    expandedPaths.forEach((value) => {
      if (value === target || value.startsWith(`${target}/`)) {
        expandedPaths.delete(value);
      }
    });
    renderTabs();
    await loadTree();
    if (editorState.active) {
      await openDocument(editorState.active, null, false);
    }
    setStatus(`已删除 ${target}`);
  } catch (error) {
    setStatus(errorMessage(error), true);
  }
}

async function movePath(from, to, overwrite = false) {
  if (!from || !to || from === to) {
    return;
  }
  if (!confirm(`将“${from}”移动到“${to}”？`)) {
    return;
  }
  try {
    const result = await request("/api/files/move", {
      method: "POST",
      body: JSON.stringify({ from, to, overwrite }),
    });
    editorState = result.editor;
    const comparedBeforeMove = compareDocument?.path;
    if (currentDocument) {
      currentDocument.path = mapMovedPath(currentDocument.path, from, to);
    }
    selectedPath = mapMovedPath(selectedPath, from, to);
    for (const expanded of [...expandedPaths]) {
      if (expanded === from || expanded.startsWith(`${from}/`)) {
        expandedPaths.delete(expanded);
        expandedPaths.add(mapMovedPath(expanded, from, to));
      }
    }
    renderTabs();
    await loadTree();
    if (comparedBeforeMove) {
      const movedCompare = mapMovedPath(comparedBeforeMove, from, to);
      if (currentDocument && movedCompare !== currentDocument.path) {
        await enterCompare(movedCompare, false);
      } else {
        disposeCompareView();
        applyMarkdownLayout();
      }
    }
    setStatus(`已移动到 ${to}`);
  } catch (error) {
    if (error instanceof ApiError && error.status === 409 && !overwrite && confirm("目标已存在，是否覆盖目标文件？")) {
      await movePath(from, to, true);
      return;
    }
    setStatus(errorMessage(error), true);
  }
}

function mapMovedPath(value, from, to) {
  if (value === from) {
    return to;
  }
  return value.startsWith(`${from}/`) ? to + value.slice(from.length) : value;
}

function subscribeEvents() {
  const source = new EventSource(`/api/events?token=${encodeURIComponent(session.token)}`);
  source.addEventListener("file", (event) => {
    let change = null;
    try {
      change = JSON.parse(/** @type {MessageEvent} */ (event).data);
    } catch {
      return;
    }
    clearTimeout(treeRefreshTimer);
    treeRefreshTimer = setTimeout(() => void loadTree(), 220);
    if (currentDocument && (currentDocument.path === change.path || currentDocument.path.startsWith(`${change.path}/`))) {
      clearTimeout(diskSyncTimer);
      diskSyncTimer = setTimeout(() => void synchronizeDiskState(), 180);
    }
    if (compareDocument && compareDocument.path === change.path) {
      clearTimeout(diskSyncTimer);
      diskSyncTimer = setTimeout(() => void enterCompare(compareDocument?.path, false), 180);
    }
  });
  source.addEventListener("error", () => {
    setStatus("文件事件流已断开，正在重连…");
  });
}

async function synchronizeDiskState() {
  if (!currentDocument) {
    return;
  }
  try {
    const metadata = await request(`/api/files/metadata?path=${encodeURIComponent(currentDocument.path)}`);
    if (metadata.revision !== currentDocument.revision) {
      if (dirty()) {
        showExternalConflict(metadata, false);
      } else {
        const documentValue = await request(`/api/files?path=${encodeURIComponent(currentDocument.path)}`);
        replaceCurrentContent(documentValue);
        setStatus("检测到外部修改，已重新载入");
      }
    }
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      showExternalConflict(null, true);
    }
  }
}

function replaceCurrentContent(documentValue) {
  if (!currentDocument) {
    return;
  }
  if (compareDocument) {
    disposeCompareView();
  }
  const viewState = editor.getViewState();
  currentDocument.model.setValue(documentValue.content);
  currentDocument.revision = documentValue.revision;
  currentDocument.savedVersion = currentDocument.model.getAlternativeVersionId();
  currentDocument.encoding = documentValue.encoding;
  currentDocument.lineEnding = documentValue.lineEnding;
  if (viewState) {
    editor.restoreViewState(viewState);
  }
  updateDirtyState();
  updateFormatStatus();
  void maybeRenderMarkdown();
}

function showExternalConflict(metadata, deleted) {
  externalConflict = { metadata, deleted };
  elements.externalMessage.textContent = deleted
    ? `磁盘上的“${currentDocument.path}”已被删除，当前编辑内容仍在内存中。`
    : `“${currentDocument.path}”在磁盘上已变化，保存前需要选择处理方式。`;
  elements.reloadExternal.disabled = deleted;
  elements.reloadExternal.textContent = deleted ? "文件已删除" : "重新载入";
  elements.overwriteExternal.textContent = deleted ? "重新创建" : "覆盖磁盘";
  elements.externalNotice.hidden = false;
}

function hideExternalNotice() {
  externalConflict = null;
  elements.externalNotice.hidden = true;
}

async function reloadExternalConflict() {
  if (!currentDocument || !externalConflict || externalConflict.deleted) {
    return;
  }
  try {
    const documentValue = await request(`/api/files?path=${encodeURIComponent(currentDocument.path)}`);
    replaceCurrentContent(documentValue);
    hideExternalNotice();
    setStatus("已载入磁盘版本");
  } catch (error) {
    setStatus(errorMessage(error), true);
  }
}

async function overwriteExternalConflict() {
  if (!externalConflict) {
    return;
  }
  const revision = externalConflict.deleted ? "" : externalConflict.metadata.revision;
  await saveDocument(revision);
}

function switchSidebar(view) {
  const searching = view === "search";
  elements.explorerView.hidden = searching;
  elements.searchView.hidden = !searching;
  elements.explorerActivity.classList.toggle("active", !searching);
  elements.searchActivity.classList.toggle("active", searching);
  if (searching) {
    projectSearch?.focus();
  } else {
    projectSearch?.cancel();
  }
}

async function openFileAtLine(filePath, line) {
  await openDocument(filePath);
  if (currentDocument?.path !== filePath || !editor) {
    return;
  }
  editor.setPosition({ lineNumber: line, column: 1 });
  editor.revealLineInCenter(line);
  editor.focus();
}

function applyTerminalHeight() {
  const height = Math.max(100, Math.min(1200, Number(editorState.settings.terminalHeight) || 245));
  elements.terminalPanel.style.height = `${height}px`;
}

function createTerminal() {
  const id = nextTerminalId++;
  const host = document.createElement("div");
  host.className = "terminal-instance";
  host.dataset.terminalId = String(id);
  elements.terminalHosts.append(host);
  const terminalSession = new TerminalSession(host, session.token);
  terminalSessions.push({ id, label: `终端 ${id}`, host, terminalSession });
  activeTerminalId = id;
  renderTerminalTabs();
  activateTerminal(id);
  return terminalSessions.at(-1);
}

function activateTerminal(id) {
  const selected = terminalSessions.find((terminal) => terminal.id === id);
  if (!selected) {
    return;
  }
  activeTerminalId = id;
  for (const terminal of terminalSessions) {
    terminal.host.hidden = terminal.id !== id;
  }
  renderTerminalTabs();
  selected.terminalSession.mount();
}

function disposeTerminal(id) {
  const index = terminalSessions.findIndex((terminal) => terminal.id === id);
  if (index < 0) {
    return;
  }
  const [removed] = terminalSessions.splice(index, 1);
  removed.terminalSession.dispose();
  removed.host.remove();
  if (activeTerminalId === id) {
    activeTerminalId = terminalSessions[Math.min(index, terminalSessions.length - 1)]?.id || 0;
  }
  if (activeTerminalId) {
    activateTerminal(activeTerminalId);
  } else {
    renderTerminalTabs();
  }
}

function renderTerminalTabs() {
  elements.terminalTabs.replaceChildren();
  for (const terminal of terminalSessions) {
    const tab = document.createElement("div");
    tab.className = `terminal-tab${terminal.id === activeTerminalId ? " active" : ""}`;
    const select = document.createElement("button");
    select.type = "button";
    select.textContent = terminal.label;
    select.addEventListener("click", () => activateTerminal(terminal.id));
    const close = document.createElement("button");
    close.type = "button";
    close.className = "terminal-tab-close";
    close.title = `关闭${terminal.label}`;
    close.textContent = "×";
    close.addEventListener("click", (event) => {
      event.stopPropagation();
      disposeTerminal(terminal.id);
    });
    tab.append(select, close);
    elements.terminalTabs.append(tab);
  }
}

function toggleTerminal() {
  elements.terminalPanel.hidden = !elements.terminalPanel.hidden;
  document.querySelector("#terminal-activity").classList.toggle("active", !elements.terminalPanel.hidden);
  if (!elements.terminalPanel.hidden) {
    if (!terminalSessions.length) {
      createTerminal();
    } else {
      activateTerminal(activeTerminalId || terminalSessions[0].id);
    }
  }
}

function closeTerminalPanel() {
  elements.terminalPanel.hidden = true;
  document.querySelector("#terminal-activity").classList.remove("active");
}

function bindEvents() {
  elements.saveButton.addEventListener("click", () => void saveDocument());
  elements.previewButton.addEventListener("click", () => void cyclePreviewLayout());
  elements.compareButton.addEventListener("click", () => void chooseCompareTarget());
  elements.exitCompare.addEventListener("click", () => void exitCompare());
  compareLayout.addEventListener("change", () => {
    const layout = compareLayout.value === "inline" ? "inline" : "split";
    diffEditor?.updateOptions({ renderSideBySide: layout === "split" });
    void persistEditorState({
      settings: { ...editorState.settings, compareLayout: layout },
    }).catch((error) => setStatus(errorMessage(error), true));
  });
  elements.explorerActivity.addEventListener("click", () => switchSidebar("explorer"));
  elements.searchActivity.addEventListener("click", () => switchSidebar("search"));
  document.querySelectorAll("[data-welcome-action]").forEach((button) => {
    button.addEventListener("click", () => {
      switch (button.getAttribute("data-welcome-action")) {
        case "quick-open":
          void quickOpen.show();
          break;
        case "search":
          switchSidebar("search");
          break;
        case "terminal":
          toggleTerminal();
          break;
        case "new-file":
          void createEntry("file");
          break;
      }
    });
  });
  document.querySelector("#new-file").addEventListener("click", () => void createEntry("file"));
  document.querySelector("#new-folder").addEventListener("click", () => void createEntry("folder"));
  document.querySelector("#refresh-tree").addEventListener("click", () => void loadTree());
  elements.renameEntry.addEventListener("click", () => void renameSelection());
  elements.deleteEntry.addEventListener("click", () => void deleteSelection());
  elements.reloadExternal.addEventListener("click", () => void reloadExternalConflict());
  elements.overwriteExternal.addEventListener("click", () => void overwriteExternalConflict());
  elements.dismissExternal.addEventListener("click", hideExternalNotice);
  scrollSync.addEventListener("change", () => {
    void persistEditorState({
      settings: { ...editorState.settings, scrollSync: scrollSync.checked },
    }).catch((error) => setStatus(errorMessage(error), true));
  });
  elements.previewShell.addEventListener("scroll", syncPreviewToEditor, { passive: true });
  elements.tree.addEventListener("dragover", (event) => {
    if (draggedPath) {
      event.preventDefault();
      elements.tree.classList.add("root-drop-target");
    }
  });
  elements.tree.addEventListener("dragleave", () => elements.tree.classList.remove("root-drop-target"));
  elements.tree.addEventListener("drop", (event) => {
    event.preventDefault();
    elements.tree.classList.remove("root-drop-target");
    const source = draggedPath;
    draggedPath = "";
    if (source) {
      void movePath(source, source.split("/").pop());
    }
  });
  document.querySelector("#terminal-activity").addEventListener("click", toggleTerminal);
  elements.addTerminal.addEventListener("click", createTerminal);
  document.querySelector("#close-terminal").addEventListener("click", closeTerminalPanel);
  elements.quickOpenInput.closest(".quick-open")?.addEventListener("click", (event) => {
    if (event.target === event.currentTarget) {
      quickOpen.hide();
    }
  });
  const terminalResizeObserver = new ResizeObserver(() => {
    if (elements.terminalPanel.hidden || !editorState.settings) {
      return;
    }
    clearTimeout(terminalResizeTimer);
    terminalResizeTimer = setTimeout(() => {
      const height = Math.round(elements.terminalPanel.getBoundingClientRect().height);
      if (height >= 100 && Math.abs(height - editorState.settings.terminalHeight) > 2) {
        void persistEditorState({
          settings: { ...editorState.settings, terminalHeight: height },
        }).catch((error) => setStatus(errorMessage(error), true));
      }
    }, 250);
  });
  terminalResizeObserver.observe(elements.terminalPanel);
  window.addEventListener("resize", applyTerminalHeight);
  window.addEventListener("keydown", (event) => {
    const modifier = event.ctrlKey || event.metaKey;
    if (modifier && !event.shiftKey && event.key.toLowerCase() === "p") {
      event.preventDefault();
      void quickOpen.show();
      return;
    }
    if (modifier && event.shiftKey && event.key.toLowerCase() === "f") {
      event.preventDefault();
      switchSidebar("search");
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key === "`") {
      event.preventDefault();
      toggleTerminal();
    }
    if (event.key === "F2" && selectedPath && document.activeElement?.closest(".sidebar")) {
      event.preventDefault();
      void renameSelection();
    }
    if (event.key === "Delete" && selectedPath && document.activeElement?.closest(".sidebar")) {
      event.preventDefault();
      void deleteSelection();
    }
  });
  window.addEventListener("beforeunload", (event) => {
    if (dirty()) {
      event.preventDefault();
      event.returnValue = "";
    }
  });
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function setStatus(message, error = false) {
  elements.statusMessage.textContent = message;
  elements.statusMessage.style.background = error ? "#8b1e1e" : "";
}

initialize().catch((error) => setStatus(errorMessage(error), true));
