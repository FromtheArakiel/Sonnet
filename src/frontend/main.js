import * as monaco from "monaco-editor";
import "@vscode/codicons/dist/codicon.css";
import { ProjectSearch } from "./search.js";
import { QuickOpen } from "./quick-open.js";
import { CommandPalette } from "./command-palette.js";
import { Dialogs } from "./dialogs.js";
import { registerGradleGroovy } from "./gradle-language.js";
import { fileIconName, languageName } from "./file-types.js";
import { buildCommandList, menuDefinitions } from "./menu-config.js";
import { TerminalController } from "./terminal-controller.js";
import { executeWorkbenchCommand } from "./workbench-commands.js";
import { WorkbenchLayout } from "./workbench-layout.js";
import { ExplorerController } from "./explorer-controller.js";
import { MenubarController } from "./menubar-controller.js";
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
registerGradleGroovy(monaco);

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
  sidebar: requiredElement(".sidebar"),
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
  commandPalette: requiredElement("#command-palette"),
  commandPaletteInput: /** @type {HTMLInputElement} */ (requiredElement("#command-palette-input")),
  commandPaletteResults: requiredElement("#command-palette-results"),
  menubarPopover: requiredElement("#menubar-popover"),
  breadcrumbs: requiredElement("#breadcrumbs"),
  terminalCurrentProfile: requiredElement("#terminal-current-profile"),
  maximizePanel: requiredButton("#maximize-panel"),
  killTerminal: requiredButton("#kill-terminal"),
  toastRegion: requiredElement("#toast-region"),
  splitEditorButton: requiredButton("#split-editor-button"),
  splitEditorShell: requiredElement("#split-editor-shell"),
  splitTabbar: requiredElement("#split-tabbar"),
  splitEditor: requiredElement("#split-editor"),
  workspaceSectionToggle: requiredButton("#workspace-section-toggle"),
  sidebarResizer: requiredElement("#sidebar-resizer"),
  panelResizer: requiredElement("#panel-resizer"),
  app: requiredElement("#app"),
};
const scrollSync = /** @type {HTMLInputElement} */ (requiredElement("#scroll-sync"));
const compareLayout = /** @type {HTMLSelectElement} */ (requiredElement("#compare-layout"));
const dialogs = new Dialogs();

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
    panelVisible: false,
    sidebarWidth: 300,
    editorSplit: false,
    secondaryPath: "",
    welcomeClosed: false,
    welcomeActive: true,
    workspaceCollapsed: false,
  },
  recent: [],
};
let currentDocument = null;
let editor;
const paneEditors = [undefined, undefined];
const paneDocuments = [null, null];
let activePane = 0;
let splitEnabled = false;
let previewRenderer;
let previewRendererPromise;
let diffEditor;
let compareDocument;
let quickOpen;
let projectSearch;
let terminalController;
let commandPalette;
let workbenchLayout;
let wordWrapEnabled = false;
let editorFontSize = 14;
let menubarController;
let cursorStatus = "";
let externalConflict = null;
let syncingScroll = false;
let treeRefreshTimer;
let diskSyncTimer;
let previewTimer;
let explorerController;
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

function normalizeEditorState(value) {
  return {
    ...value,
    tabs: Array.isArray(value?.tabs) ? value.tabs : [],
    openHistory: Array.isArray(value?.openHistory) ? value.openHistory : [],
    recent: Array.isArray(value?.recent) ? value.recent : [],
    settings: { ...editorState.settings, ...(value?.settings || {}) },
  };
}

function renderRecentWorkspaces() {
  const recent = editorState.recent
    ?.filter((entry) => entry.path !== session.workspace)
    .slice(0, 3)
    .map((entry) => entry.name);
  elements.recentWorkspaces.textContent = recent?.length ? `最近工作区：${recent.join(" · ")}` : "";
}

async function loadWorkspaceTree() {
  if (!session.workspace) {
    elements.tree.replaceChildren();
    const empty = document.createElement("div");
    empty.className = "workspace-empty";
    const message = document.createElement("p");
    message.textContent = "尚未打开文件夹";
    const open = document.createElement("button");
    open.type = "button";
    open.textContent = "打开文件夹";
    open.addEventListener("click", () => void openLocalWorkspaceEntry("folder"));
    empty.append(message, open);
    elements.tree.append(empty);
    return;
  }
  await explorerController.load();
}

async function initialize() {
  session = await fetch("/api/session").then(async (response) => {
    if (!response.ok) {
      throw new Error("无法读取 Sonnet 会话");
    }
    return response.json();
  });
  terminalController = new TerminalController({
    hosts: elements.terminalHosts,
    tabs: elements.terminalTabs,
    currentProfile: elements.terminalCurrentProfile,
    addButton: elements.addTerminal,
    killButton: elements.killTerminal,
    dialogs,
    getToken: () => session.token,
    reveal: () => showTerminalPanel(false, false),
    onStatus: setStatus,
  });
  try {
    terminalController.setProfiles((await request("/api/terminal/shells")).shells || []);
  } catch {
    terminalController.setProfiles([]);
  }
  workbenchLayout = new WorkbenchLayout({
    app: elements.app,
    panel: elements.terminalPanel,
    sidebar: elements.sidebar,
    sidebarResizer: elements.sidebarResizer,
    panelResizer: elements.panelResizer,
    maximizeButton: elements.maximizePanel,
    getSettings: () => editorState.settings,
    updateSettings: (patch, persist) => {
      editorState.settings = { ...editorState.settings, ...patch };
      if (persist) {
        void persistEditorState({ settings: editorState.settings }).catch((error) =>
          setStatus(errorMessage(error), true),
        );
      }
    },
    ensureTerminalContent: () => terminalController.ensureActive(),
  });
  editorState = normalizeEditorState(session.editor);
  elements.workspaceName.textContent = session.name ? `${session.name} — Sonnet` : "Sonnet";
  elements.workspaceCaption.textContent = session.name || "未打开文件夹";
  elements.workspaceCaption.title = session.workspace || "";
  elements.welcomeWorkspacePath.textContent = session.workspace || "尚未打开文件夹，请从文件菜单选择打开文件夹或打开文件。";
  elements.statusMessage.textContent = session.workspace
    ? `Sonnet ${session.version} · ${session.workspace}`
    : `Sonnet ${session.version} · 无工作区`;
  compareLayout.value = editorState.settings.compareLayout || "split";
  applySidebarWidth();
  applyTerminalHeight();
  quickOpen = new QuickOpen(
    elements.quickOpenInput,
    elements.quickOpenResults,
    async (query, signal) => {
      if (!session.workspace) {
        quickOpen.hide();
        void openLocalWorkspaceEntry("folder");
        return [];
      }
      const result = await request(`/api/files/index?q=${encodeURIComponent(query)}&limit=60`, { signal });
      return result.files;
    },
    (filePath) => void openDocument(filePath),
  );
  projectSearch = new ProjectSearch(elements.searchView, () => session.token, (filePath, line) => {
    void openFileAtLine(filePath, line);
  });
  commandPalette = new CommandPalette(
    elements.commandPalette,
    elements.commandPaletteInput,
    elements.commandPaletteResults,
    (command) => void executeCommand(command.id),
  );
  menubarController = new MenubarController(
    elements.menubarPopover,
    (command) => void executeCommand(command),
  );
  explorerController = new ExplorerController({
    tree: elements.tree,
    request,
    onOpenFile: (path, row) => openDocument(path, row),
    onRename: () => void renameSelection(),
    onDelete: () => void deleteSelection(),
    onMove: (from, to) => void movePath(from, to),
    canCompare: (entry) => Boolean(currentDocument && !entry.isDir && entry.path !== currentDocument.path),
    onCompare: (path) => void enterCompare(path),
    onError: (error) => setStatus(errorMessage(error), true),
  });
  renderRecentWorkspaces();
  scrollSync.checked = editorState.settings.scrollSync !== false;
  applyWorkspaceCollapse(editorState.settings.workspaceCollapsed);
  bindEvents();
  await loadWorkspaceTree();
  subscribeEvents();
  renderTabs();
  if (editorState.active && !(editorState.settings.welcomeActive && !editorState.settings.welcomeClosed)) {
    await openDocument(editorState.active, null, false);
  }
  if (
    editorState.settings.editorSplit &&
    editorState.settings.secondaryPath &&
    currentDocument
  ) {
    await enableEditorSplit(editorState.settings.secondaryPath, false);
    await switchActivePane(0);
  }
  if (editorState.active && editorState.settings.comparePath) {
    await enterCompare(editorState.settings.comparePath, false);
  }
  if (editorState.settings.panelVisible) {
    showTerminalPanel(false);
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
  if (!editorState.settings.welcomeClosed) {
    const welcomeTab = document.createElement("div");
    const welcomeActive = editorState.settings.welcomeActive && !editorState.settings.welcomeClosed;
    welcomeTab.className = `tab welcome-tab${welcomeActive ? " active" : ""}`;
    welcomeTab.setAttribute("role", "tab");
    welcomeTab.setAttribute("aria-selected", String(welcomeActive));
    welcomeTab.tabIndex = 0;
    const logo = document.createElement("img");
    logo.className = "tab-file-icon tab-sonnet-icon";
    logo.src = "/favicon.svg";
    logo.alt = "";
    const name = document.createElement("span");
    name.className = "tab-name";
    name.textContent = "欢迎";
    const close = document.createElement("button");
    close.type = "button";
    close.className = "tab-close";
    close.title = "关闭欢迎页";
    close.textContent = "×";
    close.addEventListener("click", (event) => {
      event.stopPropagation();
      void closeWelcomeTab();
    });
    welcomeTab.addEventListener("click", () => void activateWelcomeTab());
    welcomeTab.append(logo, name, close);
    elements.tabbar.append(welcomeTab);
  }
  const visibleTabs = splitEnabled && paneDocuments[0]
    ? [paneDocuments[0].path]
    : editorState.tabs;
  if (!visibleTabs.length && editorState.settings.welcomeClosed) {
    const placeholder = document.createElement("div");
    placeholder.className = "tab-placeholder";
    placeholder.textContent = "未打开文件";
    elements.tabbar.append(placeholder);
  }
  for (const filePath of visibleTabs) {
    const tab = document.createElement("div");
    const active = splitEnabled
      ? filePath === paneDocuments[0]?.path
      : !editorState.settings.welcomeActive &&
        filePath === (currentDocument?.path || editorState.active);
    tab.className = `tab${active ? " active" : ""}`;
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", String(filePath === editorState.active));
    tab.title = filePath;
    tab.tabIndex = 0;

    const dot = document.createElement("span");
    const fileDirty = paneDocuments.some(
      (documentValue) =>
        documentValue?.path === filePath &&
        documentValue.model.getAlternativeVersionId() !== documentValue.savedVersion,
    );
    dot.className = `tab-dot${fileDirty ? " dirty" : ""}`;
    const icon = document.createElement("span");
    icon.className = `tab-file-icon codicon ${fileIconName(filePath.split("/").pop() || "")}`;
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
    tab.append(icon, name, dot, close);
    elements.tabbar.append(tab);
  }
  renderSplitTabbar();
}

function renderSplitTabbar() {
  elements.splitTabbar.replaceChildren();
  if (!splitEnabled) {
    elements.splitTabbar.hidden = true;
    return;
  }
  elements.splitTabbar.hidden = false;
  const documentValue = paneDocuments[1];
  if (!documentValue) {
    const empty = document.createElement("div");
    empty.className = "split-tab-placeholder";
    empty.textContent = "拆分编辑器";
    elements.splitTabbar.append(empty);
    return;
  }
  const tab = document.createElement("div");
  tab.className = `split-tab${activePane === 1 ? " active" : ""}`;
  const icon = document.createElement("span");
  icon.className = `tab-file-icon codicon ${fileIconName(documentValue.path.split("/").pop() || "")}`;
  const name = document.createElement("span");
  name.className = "tab-name";
  name.textContent = documentValue.path.split("/").pop() || documentValue.path;
  const dirty = document.createElement("span");
  const paneDirty =
    documentValue.model.getAlternativeVersionId() !== documentValue.savedVersion;
  dirty.className = `tab-dot${paneDirty ? " dirty" : ""}`;
  const close = document.createElement("button");
  close.type = "button";
  close.className = "tab-close";
  close.textContent = "×";
  close.title = "关闭拆分编辑器";
  close.addEventListener("click", () => void disableEditorSplit());
  tab.addEventListener("click", () => void switchActivePane(1));
  tab.append(icon, name, dirty, close);
  elements.splitTabbar.append(tab);
}

function updateWelcomeVisibility() {
  const show = Boolean(
    editorState.settings.welcomeActive &&
    !editorState.settings.welcomeClosed &&
    !currentDocument,
  );
  elements.welcome.hidden = !show;
  if (show) {
    elements.editor.hidden = true;
    elements.previewShell.hidden = true;
    elements.diffShell.hidden = true;
    elements.splitEditorShell.hidden = true;
  }
}

async function activateWelcomeTab() {
  if (editorState.settings.welcomeClosed) {
    return;
  }
  if (compareDocument) {
    await exitCompare(false);
  }
  editorState.settings.welcomeActive = true;
  elements.welcome.hidden = false;
  elements.editor.hidden = true;
  elements.previewShell.hidden = true;
  elements.diffShell.hidden = true;
  elements.splitEditorShell.hidden = true;
  try {
    await persistEditorState({
      settings: { ...editorState.settings, welcomeActive: true },
    });
  } catch (error) {
    setStatus(errorMessage(error), true);
  }
}

async function closeWelcomeTab() {
  editorState.settings.welcomeClosed = true;
  editorState.settings.welcomeActive = false;
  try {
    await persistEditorState({
      settings: {
        ...editorState.settings,
        welcomeClosed: true,
        welcomeActive: false,
      },
    });
  } catch (error) {
    setStatus(errorMessage(error), true);
  }
  if (currentDocument) {
    applyMarkdownLayout();
    editor?.focus();
  } else {
    elements.welcome.hidden = true;
    if (editorState.active) {
      await openDocument(editorState.active, null, false);
    }
  }
}

async function closeTab(filePath) {
  if (currentDocument?.path === filePath && dirty()) {
    const confirmed = await dialogs.confirm({
      title: "关闭编辑器",
      message: `“${filePath}”有未保存的更改。关闭后这些更改将丢失。`,
      confirmLabel: "不保存并关闭",
      danger: true,
    });
    if (!confirmed) {
      return;
    }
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
      if (splitEnabled && activePane === 1) {
        clearPaneDocument(1);
        await disableEditorSplit(false);
      } else {
        clearCurrentDocument();
        if (splitEnabled && paneDocuments[1]) {
          await switchActivePane(1);
        }
      }
    }
    if (active) {
      await openDocument(active, null, false);
    }
  } catch (error) {
    setStatus(errorMessage(error), true);
  }
}

async function openDocument(filePath, row = null, persist = true, paneOverride = null) {
  const targetPane = paneOverride ?? (splitEnabled ? activePane : 0);
  const paneDocument = paneDocuments[targetPane];
  if (paneDocument?.path === filePath) {
    await switchActivePane(targetPane);
    if (editorState.settings.welcomeActive) {
      editorState.settings.welcomeActive = false;
      elements.welcome.hidden = true;
      applyMarkdownLayout();
      if (persist) {
        await persistEditorState({
          settings: { ...editorState.settings, welcomeActive: false },
        }).catch((error) => setStatus(errorMessage(error), true));
      }
    }
    if (compareDocument) {
      await exitCompare();
    }
    editor?.focus();
    return;
  }
  const paneIsDirty =
    paneDocument &&
    paneDocument.model.getAlternativeVersionId() !== paneDocument.savedVersion;
  if (paneIsDirty) {
    const confirmed = await dialogs.confirm({
      title: "切换编辑器",
      message: `“${paneDocument.path}”有未保存的更改，仍要打开其他文件吗？`,
      confirmLabel: "放弃并打开",
      danger: true,
    });
    if (!confirmed) {
      return;
    }
  }
  try {
    const documentValue = await request(`/api/files?path=${encodeURIComponent(filePath)}`);
    if (documentValue.binary) {
      setStatus(`“${filePath}”是二进制文件，不能在文本编辑器中打开`, true);
      return;
    }
    const instance = ensureEditor(targetPane);
    const previous = paneDocuments[targetPane];
    instance.setModel(null);
    previous?.model.dispose();
    paneDocuments[targetPane] = null;
    activePane = targetPane;
    editor = instance;
    const uriRoot = targetPane === 1 ? "split" : "workspace";
    const model = monaco.editor.createModel(
      documentValue.content,
      undefined,
      monaco.Uri.parse(`sonnet:///${uriRoot}/${encodeFilePath(documentValue.path)}`),
    );
    currentDocument = {
      path: documentValue.path,
      revision: documentValue.revision,
      savedVersion: model.getAlternativeVersionId(),
      encoding: documentValue.encoding,
      lineEnding: documentValue.lineEnding,
      model,
    };
    paneDocuments[targetPane] = currentDocument;
    editor.setModel(model);
    editor.updateOptions({ readOnly: false });

    explorerController?.select(documentValue.path);
    elements.welcome.hidden = true;
    editorState.settings.welcomeActive = false;
    elements.editor.hidden = false;
    elements.splitEditorShell.hidden = !splitEnabled;
    elements.editor.style.display = "";
    elements.saveButton.disabled = false;
    elements.compareButton.disabled = false;
    const markdown = isMarkdown(documentValue.path);
    elements.previewButton.disabled = !markdown || splitEnabled;
    hideExternalNotice();
    updateDirtyState();
    applyMarkdownLayout();
    renderBreadcrumbs();
    await maybeRenderMarkdown();
    if (persist) {
      const tabs = editorState.tabs.includes(documentValue.path)
        ? editorState.tabs
        : [...editorState.tabs, documentValue.path];
      await persistEditorState({
        tabs,
        active: documentValue.path,
        settings: {
          ...editorState.settings,
          welcomeActive: false,
          secondaryPath:
            splitEnabled && activePane === 1
              ? documentValue.path
              : editorState.settings.secondaryPath,
        },
      });
    }
    editor.focus();
  } catch (error) {
    setStatus(errorMessage(error), true);
  }
}

function clearPaneDocument(pane = activePane) {
  const oldDocument = paneDocuments[pane];
  const instance = paneEditors[pane];
  instance?.setModel(null);
  oldDocument?.model.dispose();
  paneDocuments[pane] = null;
  if (activePane === pane) {
    currentDocument = null;
  }
}

function clearCurrentDocument() {
  disposeCompareView();
  clearPaneDocument(activePane);
  currentDocument = null;
  externalConflict = null;
  elements.externalNotice.hidden = true;
  elements.editor.hidden = true;
  elements.editor.style.display = "";
  elements.previewShell.hidden = true;
  if (!editorState.tabs.length && !editorState.settings.welcomeClosed) {
    editorState.settings.welcomeActive = true;
  }
  elements.saveButton.disabled = true;
  elements.compareButton.disabled = true;
  elements.previewButton.disabled = true;
  updateDirtyState();
  updateFormatStatus();
  renderBreadcrumbs();
  updateWelcomeVisibility();
}

function clearAllDocuments() {
  disposeCompareView();
  for (let pane = 0; pane < paneDocuments.length; pane++) {
    clearPaneDocument(pane);
  }
  currentDocument = null;
  activePane = 0;
  splitEnabled = false;
  editorState.settings.editorSplit = false;
  editorState.settings.secondaryPath = "";
  editor = paneEditors[0];
  elements.editor.hidden = true;
  elements.splitEditorShell.hidden = true;
  elements.editors.classList.remove("editor-pane-split");
  elements.splitEditorButton.classList.remove("checked");
  elements.previewShell.hidden = true;
  elements.diffShell.hidden = true;
}

function encodeFilePath(value) {
  return value.split("/").map(encodeURIComponent).join("/");
}

function ensureEditor(pane = activePane) {
  if (paneEditors[pane]) {
    if (pane === activePane) {
      editor = paneEditors[pane];
    }
    return paneEditors[pane];
  }
  const container = pane === 0 ? elements.editor : elements.splitEditor;
  const instance = monaco.editor.create(container, {
    model: null,
    theme: "vs-dark",
    automaticLayout: true,
    fontFamily: '"Cascadia Mono", Consolas, "Courier New", monospace',
    lineHeight: 22,
    minimap: { enabled: true, scale: 1 },
    padding: { top: 8 },
    scrollBeyondLastLine: false,
    smoothScrolling: true,
    bracketPairColorization: { enabled: true },
    guides: { bracketPairs: "active", indentation: true },
    suggest: { showSnippets: true },
    wordWrap: wordWrapEnabled ? "on" : "off",
    fontSize: editorFontSize,
  });
  paneEditors[pane] = instance;
  if (pane === activePane) {
    editor = instance;
  }
  instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void saveDocument());
  instance.onDidChangeModelContent(() => {
    if (!paneDocuments[pane]) {
      return;
    }
    if (activePane === pane) {
      updateDirtyState();
    } else {
      renderTabs();
    }
    if (activePane === pane && isMarkdown(paneDocuments[pane].path)) {
      clearTimeout(previewTimer);
      previewTimer = setTimeout(() => void maybeRenderMarkdown(), 140);
    }
  });
  instance.onDidChangeCursorPosition(({ position }) => {
    if (activePane === pane) {
      cursorStatus = `行 ${position.lineNumber}，列 ${position.column}`;
      updateFormatStatus();
    }
  });
  instance.onDidScrollChange(() => {
    if (activePane === pane && !syncingScroll && editorState.settings.scrollSync && previewShellVisible()) {
      syncEditorToPreview();
    }
  });
  instance.onDidFocusEditorWidget(() => switchActivePane(pane));
  return instance;
}

async function switchActivePane(pane) {
  if (!paneEditors[pane] || (pane === 1 && !splitEnabled)) {
    return;
  }
  activePane = pane;
  editor = paneEditors[pane];
  currentDocument = paneDocuments[pane];
  elements.editor.classList.toggle("active-pane", pane === 0);
  elements.splitEditor.classList.toggle("active-pane", pane === 1);
  renderTabs();
  if (currentDocument) {
    editorState.settings.welcomeActive = false;
    elements.welcome.hidden = true;
    explorerController?.select(currentDocument.path);
    cursorStatus = "";
    updateDirtyState();
    updateFormatStatus();
    renderBreadcrumbs();
    applyMarkdownLayout();
  }
}

async function enableEditorSplit(secondaryPath = "", persist = true) {
  if (splitEnabled || !currentDocument) {
    return;
  }
  if (compareDocument) {
    await exitCompare(false);
  }
  const targetPath = secondaryPath || currentDocument.path;
  splitEnabled = true;
  elements.editors.classList.add("editor-pane-split");
  elements.splitEditorShell.hidden = false;
  elements.splitEditorButton.classList.add("checked");
  elements.splitEditorButton.title = "关闭拆分编辑器";
  ensureEditor(1);
  await openDocument(targetPath, null, false, 1);
  if (persist) {
    await persistEditorState({
      settings: {
        ...editorState.settings,
        editorSplit: true,
        secondaryPath: targetPath,
      },
    }).catch((error) => setStatus(errorMessage(error), true));
  }
}

async function disableEditorSplit(persist = true) {
  if (!splitEnabled) {
    return;
  }
  const secondary = paneDocuments[1];
  if (
    secondary &&
    secondary.model.getAlternativeVersionId() !== secondary.savedVersion
  ) {
    const confirmed = await dialogs.confirm({
      title: "关闭拆分编辑器",
      message: `右侧“${secondary.path}”有未保存的更改，关闭后会丢失。`,
      confirmLabel: "不保存并关闭",
      danger: true,
    });
    if (!confirmed) {
      return;
    }
  }
  clearPaneDocument(1);
  splitEnabled = false;
  activePane = 0;
  currentDocument = paneDocuments[0];
  editor = paneEditors[0];
  elements.editors.classList.remove("editor-pane-split");
  elements.splitEditorShell.hidden = true;
  elements.splitEditorButton.classList.remove("checked");
  elements.splitEditorButton.title = "拆分编辑器";
  applyMarkdownLayout();
  updateDirtyState();
  updateFormatStatus();
  renderBreadcrumbs();
  editor?.focus();
  if (persist) {
    await persistEditorState({
      settings: {
        ...editorState.settings,
        editorSplit: false,
        secondaryPath: "",
      },
    }).catch((error) => setStatus(errorMessage(error), true));
  }
}

async function toggleEditorSplit() {
  if (splitEnabled) {
    await disableEditorSplit();
  } else {
    await enableEditorSplit();
  }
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
    elements.splitEditorShell.hidden = true;
    elements.compareLabel.textContent = `${documentValue.path} ↔ ${currentDocument.path}`;
    elements.compareButton.title = "退出比较";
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
  elements.compareButton.title = "比较文件";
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
  const candidate = await dialogs.prompt({
    title: "选择比较文件",
    label: "工作区相对路径",
    placeholder: "例如：docs/guide.md",
    confirmLabel: "开始比较",
  });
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
  elements.saveButton.classList.toggle("dirty", dirty());
  elements.saveButton.title = dirty() ? "保存当前文件（有未保存更改）" : "保存 (Ctrl+S)";
  renderTabs();
}

function updateFormatStatus() {
  if (!currentDocument) {
    elements.editorStatus.replaceChildren();
    return;
  }
  elements.editorStatus.replaceChildren();
  const add = (text, title, extraClass = "") => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `status-item ${extraClass}`.trim();
    button.textContent = text;
    button.title = title;
    button.addEventListener("click", () => void dialogs.unsupported(title));
    elements.editorStatus.append(button);
  };
  if (cursorStatus) {
    add(cursorStatus.replace("行 ", "Ln ").replace("，列 ", ", Col "), "转到行/列");
  }
  add("空格: 2", "选择缩进");
  add(currentDocument.encoding.toUpperCase(), "选择编码");
  add(currentDocument.lineEnding.toUpperCase(), "选择行尾序列");
  add(languageName(currentDocument.path), "选择语言模式");
}

function isMarkdown(filePath) {
  return /\.mdx?$/i.test(filePath);
}

function renderBreadcrumbs() {
  elements.breadcrumbs.replaceChildren();
  const addItem = (text, icon = "") => {
    const item = document.createElement("span");
    item.className = "breadcrumb-item";
    if (icon) {
      const codicon = document.createElement("span");
      codicon.className = `codicon ${icon}`;
      item.append(codicon);
    }
    const label = document.createElement("span");
    label.textContent = text;
    item.append(label);
    elements.breadcrumbs.append(item);
  };
  addItem(session?.name || "工作区", "codicon-folder-opened");
  if (!currentDocument) {
    const hint = document.createElement("span");
    hint.className = "breadcrumb-hint";
    hint.textContent = "暂无打开的编辑器";
    elements.breadcrumbs.append(hint);
    return;
  }
  const parts = currentDocument.path.split("/");
  for (let index = 0; index < parts.length; index++) {
    addItem(parts[index], index === parts.length - 1 ? "codicon-symbol-file" : "codicon-folder");
  }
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
  if (splitEnabled) {
    elements.editors.classList.remove("split");
    elements.editor.hidden = false;
    elements.editor.style.display = "";
    elements.previewShell.hidden = true;
    elements.splitEditorShell.hidden = false;
    elements.previewButton.disabled = true;
    return;
  }
  if (!isMarkdown(currentDocument.path)) {
    elements.editor.hidden = false;
    elements.editor.style.display = "";
    elements.previewShell.hidden = true;
    elements.editors.classList.remove("split");
    elements.previewButton.title = "Markdown 预览";
    return;
  }
  const layout = editorState.settings.markdownLayout || "editor";
  elements.editors.classList.toggle("split", layout === "split");
  elements.editor.hidden = layout === "preview";
  elements.editor.style.display = "";
  elements.previewShell.hidden = layout === "editor";
  elements.previewButton.title =
    layout === "editor" ? "打开 Markdown 分栏预览" : layout === "split" ? "切换到纯预览" : "返回 Markdown 源码";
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

async function createEntry(kind) {
  const base = explorerController.selectedDirectory();
  const placeholder = kind === "file" ? "例如：today.md" : "例如：notes";
  const value = await dialogs.prompt({
    title: kind === "file" ? "新建文件" : "新建文件夹",
    label: base ? `位置：${base}` : "工作区相对路径",
    placeholder,
    confirmLabel: "创建",
  });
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
      await loadWorkspaceTree();
      await openDocument(created.path);
    } else {
      await request("/api/directories", {
        method: "POST",
        body: JSON.stringify({ path: relative }),
      });
      explorerController.expandedPaths.add(relative);
      await loadWorkspaceTree();
    }
  } catch (error) {
    setStatus(errorMessage(error), true);
  }
}

async function renameSelection() {
  if (!explorerController.selectedPath) {
    return;
  }
  const value = await dialogs.prompt({
    title: "重命名",
    label: "新路径（工作区相对路径）",
    value: explorerController.selectedPath,
    confirmLabel: "重命名",
  });
  if (!value?.trim()) {
    return;
  }
  await movePath(explorerController.selectedPath, value.trim().replaceAll("\\", "/"));
}

async function deleteSelection() {
  if (!explorerController.selectedPath) {
    return;
  }
  const target = explorerController.selectedPath;
  const confirmed = await dialogs.confirm({
    title: "删除文件",
    message: `确定删除“${target}”吗？文件夹中的内容也会被删除。`,
    confirmLabel: "删除",
    danger: true,
  });
  if (!confirmed) {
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
    explorerController.removePath(target);
    renderTabs();
    await loadWorkspaceTree();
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
  const confirmed = await dialogs.confirm({
    title: "移动文件",
    message: `将“${from}”移动到“${to}”？`,
    confirmLabel: "移动",
  });
  if (!confirmed) {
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
      currentDocument.path = explorerController.mapMovedPath(currentDocument.path, from, to);
    }
    explorerController.applyPathMove(from, to);
    renderTabs();
    await loadWorkspaceTree();
    if (comparedBeforeMove) {
      const movedCompare = explorerController.mapMovedPath(comparedBeforeMove, from, to);
      if (currentDocument && movedCompare !== currentDocument.path) {
        await enterCompare(movedCompare, false);
      } else {
        disposeCompareView();
        applyMarkdownLayout();
      }
    }
    setStatus(`已移动到 ${to}`);
  } catch (error) {
    if (error instanceof ApiError && error.status === 409 && !overwrite) {
      const replace = await dialogs.confirm({
        title: "目标已存在",
        message: `“${to}”已经存在，是否覆盖目标文件？`,
        confirmLabel: "覆盖",
        danger: true,
      });
      if (replace) {
        await movePath(from, to, true);
        return;
      }
    }
    setStatus(errorMessage(error), true);
  }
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
    treeRefreshTimer = setTimeout(() => void loadWorkspaceTree(), 220);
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

function applyWorkspaceCollapse(collapsed, persist = false) {
  editorState.settings.workspaceCollapsed = Boolean(collapsed);
  elements.tree.hidden = editorState.settings.workspaceCollapsed;
  elements.explorerView.classList.toggle("workspace-collapsed", editorState.settings.workspaceCollapsed);
  elements.workspaceSectionToggle.setAttribute("aria-expanded", String(!editorState.settings.workspaceCollapsed));
  const chevron = elements.workspaceSectionToggle.querySelector(".codicon");
  chevron?.classList.toggle("codicon-chevron-down", !editorState.settings.workspaceCollapsed);
  chevron?.classList.toggle("codicon-chevron-right", editorState.settings.workspaceCollapsed);
  if (persist) {
    void persistEditorState({
      settings: {
        ...editorState.settings,
        workspaceCollapsed: editorState.settings.workspaceCollapsed,
      },
    }).catch((error) => setStatus(errorMessage(error), true));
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
  workbenchLayout?.applyPanelHeight();
}

function applySidebarWidth() {
  workbenchLayout?.applySidebarWidth();
}

function showTerminalPanel(animate = true, persist = true) {
  workbenchLayout.showPanel(animate, persist);
}

function hideTerminalPanel(animate = true, persist = true) {
  workbenchLayout.hidePanel(animate, persist);
}

function toggleTerminal() {
  workbenchLayout.togglePanel();
}

function closeTerminalPanel() {
  workbenchLayout.hidePanel();
}

function toggleMaximizePanel() {
  workbenchLayout.toggleMaximizePanel();
}

function toggleSidebar() {
  workbenchLayout.toggleSidebar();
  editor?.layout();
}
function setPanelTab(tab) {
  if (tab !== "terminal") {
    const labels = {
      problems: "问题",
      output: "输出",
      debug: "调试控制台",
      ports: "端口",
    };
    void dialogs.unsupported(labels[tab] || "面板");
    return;
  }
  showTerminalPanel();
  for (const button of elements.terminalPanel.querySelectorAll("[data-panel-tab]")) {
    button.classList.toggle("active", button.getAttribute("data-panel-tab") === "terminal");
  }
}

function toggleWordWrap() {
  wordWrapEnabled = !wordWrapEnabled;
  editor?.updateOptions({ wordWrap: wordWrapEnabled ? "on" : "off" });
  setStatus(`自动换行：${wordWrapEnabled ? "已启用" : "已关闭"}`);
}

function changeEditorFontSize(delta) {
  if (delta === 0) {
    editorFontSize = 14;
  } else {
    editorFontSize = Math.max(9, Math.min(32, editorFontSize + delta));
  }
  editor?.updateOptions({ fontSize: editorFontSize });
  setStatus(`编辑器字号：${editorFontSize}px`);
}

async function closeActiveEditor() {
  if (editorState.settings.welcomeActive && !editorState.settings.welcomeClosed) {
    await closeWelcomeTab();
  } else if (currentDocument) {
    await closeTab(currentDocument.path);
  }
}

function cycleEditorTab(direction) {
  if (editorState.tabs.length < 2) {
    return;
  }
  const current = Math.max(editorState.tabs.indexOf(currentDocument?.path || editorState.active), 0);
  const next = (current + direction + editorState.tabs.length) % editorState.tabs.length;
  void openDocument(editorState.tabs[next]);
}

function triggerEditorAction(actionId) {
  if (!editor) {
    return;
  }
  editor.focus();
  editor.trigger("sonnet-menu", actionId, null);
}

function showCommandPalette() {
  commandPalette.show(buildCommandList());
}

async function showWelcomePage() {
  if (dirty()) {
    const confirmed = await dialogs.confirm({
      title: "打开欢迎页",
      message: `“${currentDocument.path}”有未保存的更改，仍要离开编辑器吗？`,
      confirmLabel: "打开欢迎页",
      danger: true,
    });
    if (!confirmed) {
      return;
    }
  }
  clearAllDocuments();
  editorState.settings.welcomeClosed = false;
  editorState.settings.welcomeActive = true;
  elements.welcome.hidden = false;
  await persistEditorState({
    settings: {
      ...editorState.settings,
      welcomeClosed: false,
      welcomeActive: true,
      editorSplit: false,
      secondaryPath: "",
    },
  }).catch((error) => setStatus(errorMessage(error), true));
  renderTabs();
  updateWelcomeVisibility();
}

async function openLocalWorkspaceEntry(kind) {
  if (dirty()) {
    const confirmed = await dialogs.confirm({
      title: kind === "folder" ? "打开文件夹" : "打开文件",
      message: `“${currentDocument.path}”有未保存的更改，切换工作区会关闭当前编辑器。`,
      confirmLabel: "放弃更改并继续",
      danger: true,
    });
    if (!confirmed) {
      return;
    }
  }
  const separator = session.workspace.includes("\\") ? "\\" : "/";
  const defaultPath = kind === "folder" ? session.workspace : `${session.workspace}${separator}`;
  const selected = await dialogs.prompt({
    title: kind === "folder" ? "打开文件夹" : "打开本地文件",
    message:
      kind === "folder"
        ? "输入本机文件夹的绝对路径。Sonnet 会在当前窗口内切换工作区。"
        : "输入本机文件的绝对路径。Sonnet 会打开它所在的文件夹并载入该文件。",
    label: "本地路径",
    value: defaultPath,
    placeholder: kind === "folder" ? "C:\\projects\\notes" : "C:\\projects\\notes\\README.md",
    confirmLabel: "打开",
  });
  if (!selected?.trim()) {
    return;
  }
  try {
    const result = await request("/api/workspace/open", {
      method: "POST",
      body: JSON.stringify({ path: selected.trim() }),
    });
    clearAllDocuments();
    projectSearch?.cancel();
    terminalController.disposeAll();
    session.workspace = result.workspace;
    session.name = result.name;
    editorState = normalizeEditorState(result.editor);
    editorState.settings.editorSplit = false;
    editorState.settings.secondaryPath = "";
    explorerController.clear();
    elements.workspaceName.textContent = `${session.name} — Sonnet`;
    elements.workspaceCaption.textContent = session.name;
    elements.workspaceCaption.title = session.workspace;
    elements.welcomeWorkspacePath.textContent = session.workspace;
    elements.statusMessage.textContent = `Sonnet ${session.version} · ${session.workspace}`;
    scrollSync.checked = editorState.settings.scrollSync !== false;
    compareLayout.value = editorState.settings.compareLayout || "split";
    applyTerminalHeight();
    renderRecentWorkspaces();
    renderTabs();
    await loadWorkspaceTree();
    const target = result.openedFile || editorState.active;
    if (target) {
      await openDocument(target, null, false);
    }
    setStatus(result.openedFile ? `已打开文件 ${result.openedFile}` : `已打开文件夹 ${result.workspace}`);
  } catch (error) {
    setStatus(errorMessage(error), true);
  }
}

async function executeCommand(commandId) {
  await executeWorkbenchCommand(commandId, {
    dialogs,
    session,
    createEntry,
    openLocalWorkspaceEntry,
    quickOpen,
    showCommandPalette,
    saveDocument,
    closeActiveEditor,
    triggerEditorAction,
    switchSidebar,
    toggleSidebar,
    sidebarVisible: () => workbenchLayout.isSidebarVisible(),
    toggleTerminal,
    toggleWordWrap,
    terminalController,
    showWelcomePage,
  });
}
function bindEvents() {
  elements.saveButton.addEventListener("click", () => void saveDocument());
  elements.previewButton.addEventListener("click", () => void cyclePreviewLayout());
  elements.splitEditorButton.addEventListener("click", () => void toggleEditorSplit());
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
  elements.workspaceSectionToggle.addEventListener("click", () => {
    applyWorkspaceCollapse(!editorState.settings.workspaceCollapsed, true);
  });
  document.querySelectorAll("[data-welcome-action]").forEach((button) => {
    button.addEventListener("click", () => {
      switch (button.getAttribute("data-welcome-action")) {
        case "quick-open":
          void quickOpen.show();
          break;
        case "open-folder":
          void openLocalWorkspaceEntry("folder");
          break;
        case "open-file":
          void openLocalWorkspaceEntry("file");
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
  document.querySelector("#refresh-tree").addEventListener("click", () => void loadWorkspaceTree());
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
  document.querySelector("#close-terminal").addEventListener("click", closeTerminalPanel);
  elements.maximizePanel.addEventListener("click", toggleMaximizePanel);
  for (const tab of elements.terminalPanel.querySelectorAll("[data-panel-tab]")) {
    tab.addEventListener("click", () => setPanelTab(tab.getAttribute("data-panel-tab") || ""));
  }
  elements.quickOpenInput.closest(".quick-open")?.addEventListener("click", (event) => {
    if (event.target === event.currentTarget) {
      quickOpen.hide();
    }
  });
  elements.commandPalette.addEventListener("click", (event) => {
    if (event.target === event.currentTarget) {
      commandPalette.hide();
    }
  });
  elements.workspaceName.addEventListener("click", showCommandPalette);
  for (const button of document.querySelectorAll("[data-unsupported]")) {
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      void dialogs.unsupported(button.getAttribute("data-unsupported") || "此功能");
    });
  }
  for (const button of document.querySelectorAll("[data-window-action]")) {
    button.addEventListener("click", async () => {
      const action = button.getAttribute("data-window-action");
      if (action === "maximize") {
        try {
          if (document.fullscreenElement) {
            await document.exitFullscreen();
          } else {
            await document.documentElement.requestFullscreen();
          }
        } catch {
          await dialogs.unsupported("窗口最大化");
        }
      } else {
        await dialogs.unsupported(action === "minimize" ? "最小化窗口" : "关闭窗口");
      }
    });
  }
  window.addEventListener("keydown", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest(".dialog-layer")) {
      return;
    }
    const modifier = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (event.key === "F1") {
      event.preventDefault();
      showCommandPalette();
      return;
    }
    if (modifier && event.shiftKey && key === "p") {
      event.preventDefault();
      showCommandPalette();
      return;
    }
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
    if (modifier && !event.shiftKey && key === "b") {
      event.preventDefault();
      toggleSidebar();
      return;
    }
    if (modifier && !event.shiftKey && key === "j") {
      event.preventDefault();
      toggleTerminal();
      return;
    }
    if (modifier && event.shiftKey && event.key === "`") {
      event.preventDefault();
      terminalController.create();
      setPanelTab("terminal");
      return;
    }
    if (modifier && event.key === "`") {
      event.preventDefault();
      toggleTerminal();
      return;
    }
    if (modifier && !event.shiftKey && key === "w") {
      event.preventDefault();
      void closeActiveEditor();
      return;
    }
    if (modifier && event.key === "Tab") {
      event.preventDefault();
      cycleEditorTab(event.shiftKey ? -1 : 1);
      return;
    }
    if (modifier && (event.key === "PageDown" || event.key === "PageUp")) {
      event.preventDefault();
      cycleEditorTab(event.key === "PageDown" ? 1 : -1);
      return;
    }
    if (modifier && !event.shiftKey && key === "n") {
      event.preventDefault();
      void createEntry("file");
      return;
    }
    if (modifier && event.shiftKey && key === "s") {
      event.preventDefault();
      void saveDocument();
      return;
    }
    if (modifier && !event.shiftKey && key === "g") {
      event.preventDefault();
      triggerEditorAction("editor.action.gotoLine");
      return;
    }
    if (modifier && !event.altKey && ["=", "+", "-", "0"].includes(event.key)) {
      event.preventDefault();
      changeEditorFontSize(event.key === "0" ? 0 : event.key === "-" ? -1 : 1);
      return;
    }
    if (event.altKey && key === "z") {
      event.preventDefault();
      toggleWordWrap();
      return;
    }
    if (event.key === "Escape") {
      menubarController.close();
      quickOpen.hide();
      commandPalette.hide();
      return;
    }
    if (event.key === "F2" && explorerController.selectedPath && document.activeElement?.closest(".sidebar")) {
      event.preventDefault();
      void renameSelection();
    }
    if (event.key === "Delete" && explorerController.selectedPath && document.activeElement?.closest(".sidebar")) {
      event.preventDefault();
      void deleteSelection();
    }
  });
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function setStatus(message, error = false) {
  elements.statusMessage.textContent = message;
  elements.statusMessage.style.background = "";
  if (error) {
    showToast(message, "error");
  }
}

function showToast(message, kind = "info") {
  const toast = document.createElement("div");
  toast.className = `toast ${kind}`;
  const icon = document.createElement("span");
  icon.className = `codicon ${kind === "error" ? "codicon-error" : "codicon-info"}`;
  const text = document.createElement("span");
  text.textContent = message;
  const close = document.createElement("button");
  close.type = "button";
  close.className = "codicon codicon-close";
  close.title = "关闭通知";
  const remove = () => toast.remove();
  close.addEventListener("click", remove);
  toast.append(icon, text, close);
  elements.toastRegion.append(toast);
  while (elements.toastRegion.children.length > 4) {
    elements.toastRegion.firstElementChild?.remove();
  }
  setTimeout(remove, kind === "error" ? 7000 : 4000);
}

initialize().catch((error) => setStatus(errorMessage(error), true));
