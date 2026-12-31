import * as monaco from "monaco-editor";
import "@vscode/codicons/dist/codicon.css";
import { ProjectSearch } from "./search.js";
import { QuickOpen } from "./quick-open.js";
import { CommandPalette } from "./command-palette.js";
import { Dialogs } from "./dialogs.js";
import { registerGradleGroovy } from "./gradle-language.js";
import { fileIconName, languageId, languageName } from "./file-types.js";
import { buildCommandList, menuDefinitions } from "./menu-config.js";
import { TerminalController } from "./terminal-controller.js";
import { executeWorkbenchCommand } from "./workbench-commands.js";
import { WorkbenchLayout } from "./workbench-layout.js";
import { ExplorerController } from "./explorer-controller.js";
import { MenubarController } from "./menubar-controller.js";
import {
  EditorGroups,
  WELCOME_INPUT,
  normalizeEditorGroups,
} from "./editor-groups.js";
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
  splitBreadcrumbs: requiredElement("#split-breadcrumbs"),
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
  groups: [{ id: "group-1", tabs: [WELCOME_INPUT], active: WELCOME_INPUT, mru: [WELCOME_INPUT] }],
  activeGroup: "group-1",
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
let editorGroups;
const groupRuntimes = new Map();
const documentModels = new Map();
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
/** @type {Promise<typeof editorState>} */
let editorStatePersistQueue = Promise.resolve(editorState);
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
  const legacyTabs = Array.isArray(value?.tabs) ? value.tabs : [];
  let groups = Array.isArray(value?.groups) && value.groups.length
    ? value.groups
    : [{
        id: "group-1",
        tabs: legacyTabs.length ? legacyTabs : (value?.settings?.welcomeClosed === false ? [WELCOME_INPUT] : []),
        active: value?.active || (legacyTabs.length ? legacyTabs[0] : ""),
        mru: [],
      }];
  const normalized = normalizeEditorGroups(groups, value?.activeGroup, 2);
  const activeModel =
    normalized.groups.find((group) => group.id === normalized.activeGroup) ||
    normalized.groups[0];
  return {
    ...value,
    tabs: activeModel.tabs,
    active: activeModel.active,
    groups: normalized.groups,
    activeGroup: normalized.activeGroup,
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
  editorGroups = new EditorGroups(
    editorState.groups,
    editorState.activeGroup,
    2,
  );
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
    onOpenFile: (path) => openDocument(path),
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
  await restoreEditorGroups();
  if (currentDocument && editorState.settings.comparePath) {
    await enterCompare(editorState.settings.comparePath, false);
  }
  if (editorState.settings.panelVisible) {
    showTerminalPanel(false);
  }
}

async function persistEditorState(update = {}) {
  const persist = editorStatePersistQueue
    .catch(() => {})
    .then(async () => {
      const next = {
        groups: update.groups ?? editorGroups?.toJSON() ?? editorState.groups,
        activeGroup:
          update.activeGroup ??
          editorGroups?.activeGroupId ??
          editorState.activeGroup,
        settings: update.settings ?? editorState.settings,
      };
      editorState = normalizeEditorState(
        await request("/api/editor/session", {
          method: "PUT",
          body: JSON.stringify(next),
        }),
      );
      renderTabs();
      return editorState;
    });
  editorStatePersistQueue = persist;
  return persist;
}

function primaryGroup() {
  return editorGroups.groups[0];
}

function secondaryGroup() {
  return editorGroups.groups[1];
}

function renderTabs() {
  renderGroupTabs(primaryGroup(), elements.tabbar, "未打开文件");
  const secondary = secondaryGroup();
  renderGroupTabs(secondary, elements.splitTabbar, "拆分编辑器组");
  elements.splitEditorShell.hidden = !secondary;
  elements.editors.classList.toggle("editor-pane-split", Boolean(secondary));
  elements.splitEditorButton.classList.toggle("checked", Boolean(secondary));
  elements.splitEditorButton.title = secondary
    ? "已达两个编辑器组上限"
    : "拆分编辑器到右侧";
}

function renderGroupTabs(group, container, placeholderText) {
  container.replaceChildren();
  container.classList.toggle("active-group", group?.id === editorGroups.activeGroupId);
  if (!group) {
    return;
  }
  if (!group.tabs.length) {
    const placeholder = document.createElement("div");
    placeholder.className = "tab-placeholder";
    placeholder.textContent = placeholderText;
    container.append(placeholder);
    return;
  }
  for (const input of group.tabs) {
    const active = input === group.active;
    const welcome = input === WELCOME_INPUT;
    const tab = document.createElement("div");
    tab.className = `tab${welcome ? " welcome-tab" : ""}${active ? " active" : ""}`;
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", String(active));
    tab.title = welcome ? "欢迎" : input;
    tab.tabIndex = active ? 0 : -1;
    tab.dataset.input = input;

    let icon;
    if (welcome) {
      icon = document.createElement("img");
      icon.className = "tab-file-icon tab-sonnet-icon";
      icon.src = "/favicon.svg";
      icon.alt = "";
    } else {
      icon = document.createElement("span");
      icon.className =
        `tab-file-icon codicon ${fileIconName(input.split("/").pop() || "")}`;
    }
    const name = document.createElement("span");
    name.className = "tab-name";
    name.textContent = welcome ? "欢迎" : input.split("/").pop() || input;
    const dot = document.createElement("span");
    const documentValue = documentModels.get(input);
    const fileDirty =
      documentValue &&
      documentValue.model.getAlternativeVersionId() !== documentValue.savedVersion;
    dot.className = `tab-dot${fileDirty ? " dirty" : ""}`;
    const close = document.createElement("button");
    close.type = "button";
    close.className = "tab-close";
    close.title = welcome ? "关闭欢迎页" : "关闭";
    close.setAttribute("aria-label", `关闭 ${welcome ? "欢迎页" : input}`);
    close.textContent = "×";
    close.addEventListener("click", (event) => {
      event.stopPropagation();
      void closeTab(group.id, input);
    });
    tab.addEventListener("click", () => void activateInput(group.id, input));
    tab.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        void activateInput(group.id, input);
      }
    });
    tab.addEventListener("auxclick", (event) => {
      if (event.button === 1) {
        void closeTab(group.id, input);
      }
    });
    tab.append(icon, name, dot, close);
    container.append(tab);
  }
}

function updateWelcomeVisibility() {
  const active = editorGroups.activeGroup;
  const primary = primaryGroup();
  const welcomeGroup =
    active?.active === WELCOME_INPUT
      ? active
      : primary?.active === WELCOME_INPUT
        ? primary
        : null;
  const show = Boolean(welcomeGroup);
  if (welcomeGroup && welcomeGroup.id !== primaryGroup()?.id && show) {
    elements.splitEditorShell.append(elements.welcome);
  } else if (elements.welcome.parentElement !== elements.editors) {
    elements.editors.append(elements.welcome);
  }
  elements.welcome.hidden = !show;
  elements.welcome.dataset.group = welcomeGroup?.id || "";
  const primaryFile = primary?.active && primary.active !== WELCOME_INPUT;
  const secondary = secondaryGroup();
  const secondaryFile = secondary?.active && secondary.active !== WELCOME_INPUT;
  const split = Boolean(secondary);
  const layout = editorState.settings.markdownLayout || "editor";
  elements.editor.hidden =
    !primaryFile || Boolean(compareDocument) || (!split && layout === "preview");
  elements.previewShell.hidden =
    !primaryFile ||
    Boolean(compareDocument) ||
    split ||
    !isMarkdown(primary.active) ||
    layout === "editor";
  elements.diffShell.hidden = !compareDocument;
  elements.splitEditor.hidden = !secondaryFile;
}

async function activateWelcomeTab() {
  const group = editorGroups.activeGroup;
  if (group.tabs.includes(WELCOME_INPUT)) {
    await activateInput(group.id, WELCOME_INPUT);
  }
}

async function closeWelcomeTab() {
  const group = editorGroups.groups.find((candidate) =>
    candidate.tabs.includes(WELCOME_INPUT),
  );
  if (group) {
    await closeTab(group.id, WELCOME_INPUT);
  }
}

async function closeTab(groupId, input) {
  const group = editorGroups.getGroup(groupId);
  if (!group?.tabs.includes(input)) {
    return;
  }
  const documentValue = documentModels.get(input);
  const documentDirty =
    documentValue &&
    documentValue.model.getAlternativeVersionId() !== documentValue.savedVersion;
  if (documentDirty && editorGroups.references(input) === 1) {
    const confirmed = await dialogs.confirm({
      title: "关闭编辑器",
      message: `“${input}”有未保存的更改。关闭后这些更改将丢失。`,
      confirmLabel: "不保存并关闭",
      danger: true,
    });
    if (!confirmed) {
      return;
    }
  }

  try {
    const result = editorGroups.close(groupId, input);
    if (result.removedGroupId) {
      disposeGroupRuntime(result.removedGroupId);
      attachGroupModel(editorGroups.activeGroup.id);
    }
    const remainingGroup = editorGroups.getGroup(groupId);
    if (remainingGroup) {
      attachGroupModel(groupId);
    }
    disposeModelIfUnused(input);
    syncActiveEditor();
    renderTabs();
    await persistEditorState();
    focusActiveEditor();
  } catch (error) {
    setStatus(errorMessage(error), true);
  }
}

async function loadDocument(filePath) {
  if (documentModels.has(filePath)) {
    return documentModels.get(filePath);
  }
  const documentValue = await request(
    `/api/files?path=${encodeURIComponent(filePath)}`,
  );
  if (documentValue.binary) {
    setStatus(`“${filePath}”是二进制文件，不能在文本编辑器中打开`, true);
    return null;
  }
  const model = monaco.editor.createModel(
    documentValue.content,
    languageId(documentValue.path),
    monaco.Uri.parse(`sonnet:///workspace/${encodeFilePath(documentValue.path)}`),
  );
  const documentModel = {
    path: documentValue.path,
    revision: documentValue.revision,
    savedVersion: model.getAlternativeVersionId(),
    encoding: documentValue.encoding,
    lineEnding: documentValue.lineEnding,
    model,
  };
  documentModels.set(documentValue.path, documentModel);
  return documentModel;
}

async function activateInput(groupId, input, persist = true, focus = true) {
  if (compareDocument) {
    await exitCompare(false);
  }
  if (input !== WELCOME_INPUT && !documentModels.has(input)) {
    try {
      const documentValue = await loadDocument(input);
      if (!documentValue) {
        return false;
      }
    } catch (error) {
      setStatus(errorMessage(error), true);
      return false;
    }
  }
  if (!editorGroups.activate(groupId, input)) {
    return false;
  }
  attachGroupModel(groupId);
  syncActiveEditor();
  if (currentDocument) {
    explorerController?.select(currentDocument.path);
  }
  renderTabs();
  if (persist) {
    try {
      await persistEditorState();
    } catch (error) {
      setStatus(errorMessage(error), true);
    }
  }
  if (focus) {
    focusActiveEditor();
  }
  return true;
}

async function openDocument(filePath, row = null, persist = true) {
  const groupId = editorGroups.activeGroupId;
  try {
    const documentValue = await loadDocument(filePath);
    if (!documentValue) {
      return;
    }
    if (compareDocument) {
      await exitCompare(false);
    }
    editorGroups.open(groupId, documentValue.path);
    attachGroupModel(groupId);
    syncActiveEditor();
    explorerController?.select(documentValue.path);
    renderTabs();
    if (persist) {
      await persistEditorState();
    }
    const lineNumber = Number(row);
    if (Number.isInteger(lineNumber) && lineNumber > 0 && editor) {
      editor.setPosition({ lineNumber, column: 1 });
      editor.revealLineInCenter(lineNumber);
    }
    focusActiveEditor();
  } catch (error) {
    setStatus(errorMessage(error), true);
  }
}

function encodeFilePath(value) {
  return value.split("/").map(encodeURIComponent).join("/");
}

function ensureEditor(groupId) {
  const containerId =
    groupId === primaryGroup()?.id ? "editor" : "splitEditor";
  const existing = groupRuntimes.get(groupId);
  if (existing?.containerId === containerId) {
    return existing;
  }
  if (existing) {
    existing.editor.dispose();
    groupRuntimes.delete(groupId);
  }
  const container = elements[containerId];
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
  const runtime = {
    containerId,
    editor: instance,
    input: "",
    views: new Map(),
  };
  groupRuntimes.set(groupId, runtime);
  instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void saveDocument());
  instance.onDidChangeModelContent(() => {
    const documentValue = documentModels.get(runtime.input);
    if (!documentValue) {
      return;
    }
    if (
      editorGroups.activeGroupId === groupId &&
      editorGroups.getGroup(groupId)?.active === runtime.input
    ) {
      updateDirtyState();
    } else {
      renderTabs();
    }
    if (
      editorGroups.activeGroupId === groupId &&
      isMarkdown(documentValue.path) &&
      !secondaryGroup()
    ) {
      clearTimeout(previewTimer);
      previewTimer = setTimeout(() => void maybeRenderMarkdown(), 140);
    }
  });
  instance.onDidChangeCursorPosition(({ position }) => {
    if (editorGroups.activeGroupId === groupId) {
      cursorStatus = `行 ${position.lineNumber}，列 ${position.column}`;
      updateFormatStatus();
    }
  });
  instance.onDidScrollChange(() => {
    if (
      editorGroups.activeGroupId === groupId &&
      !syncingScroll &&
      editorState.settings.scrollSync &&
      previewShellVisible()
    ) {
      syncEditorToPreview();
    }
  });
  instance.onDidFocusEditorWidget(() => {
    if (editorGroups.activeGroupId !== groupId) {
      void activateGroup(groupId, false, false);
    }
  });
  return runtime;
}

function attachGroupModel(groupId) {
  const group = editorGroups.getGroup(groupId);
  if (!group) {
    return;
  }
  const runtime = ensureEditor(groupId);
  if (
    runtime.input &&
    runtime.input !== WELCOME_INPUT &&
    runtime.editor.getModel()
  ) {
    runtime.views.set(
      runtime.input,
      runtime.editor.saveViewState(),
    );
  }
  const documentValue = documentModels.get(group.active);
  runtime.input = group.active || "";
  if (!documentValue) {
    runtime.editor.setModel(null);
    return;
  }
  runtime.editor.setModel(documentValue.model);
  runtime.editor.updateOptions({ readOnly: false });
  const viewState = runtime.views.get(group.active);
  if (viewState) {
    runtime.editor.restoreViewState(viewState);
  }
}

function disposeGroupRuntime(groupId) {
  const runtime = groupRuntimes.get(groupId);
  if (!runtime) {
    return;
  }
  runtime.editor.setModel(null);
  runtime.editor.dispose();
  groupRuntimes.delete(groupId);
}

function disposeModelIfUnused(input) {
  if (editorGroups.references(input) > 0) {
    return;
  }
  const documentValue = documentModels.get(input);
  if (!documentValue) {
    return;
  }
  if (compareDocument?.path === input) {
    disposeCompareView();
  }
  documentValue.model.dispose();
  documentModels.delete(input);
  if (externalConflict?.path === input) {
    hideExternalNotice();
  }
}

function syncActiveEditor() {
  const group = editorGroups.activeGroup;
  const runtime = ensureEditor(group.id);
  currentDocument =
    group.active && group.active !== WELCOME_INPUT
      ? documentModels.get(group.active) || null
      : null;
  editor = runtime.editor;

  const isPrimary = group.id === primaryGroup().id;
  elements.editor.classList.toggle("active-pane", isPrimary);
  elements.splitEditor.classList.toggle("active-pane", !isPrimary);
  updateWelcomeVisibility();
  const split = Boolean(secondaryGroup());
  if (currentDocument) {
    explorerController?.select(currentDocument.path);
  }
  elements.saveButton.disabled = !currentDocument;
  elements.compareButton.disabled =
    !currentDocument || !isPrimary || split;
  elements.previewButton.disabled =
    !currentDocument || !isMarkdown(currentDocument.path) || split;
  cursorStatus = "";
  hideExternalNotice();
  updateDirtyState();
  updateFormatStatus();
  renderBreadcrumbs();
  if (
    currentDocument &&
    isPrimary &&
    !split &&
    !compareDocument
  ) {
    applyMarkdownLayout();
    void maybeRenderMarkdown();
  }
}

function focusActiveEditor() {
  const group = editorGroups.activeGroup;
  if (
    group.active &&
    group.active !== WELCOME_INPUT &&
    groupRuntimes.get(group.id)?.editor.getModel()
  ) {
    groupRuntimes.get(group.id).editor.focus();
  }
}

async function activateGroup(groupId, persist = true, focus = true) {
  if (!editorGroups.activateGroup(groupId)) {
    return;
  }
  if (compareDocument) {
    await exitCompare(false);
  }
  attachGroupModel(groupId);
  syncActiveEditor();
  renderTabs();
  if (persist) {
    await persistEditorState().catch((error) =>
      setStatus(errorMessage(error), true),
    );
  }
  if (focus) {
    focusActiveEditor();
  }
}

async function splitEditorRight() {
  if (secondaryGroup()) {
    setStatus("当前界面上限为两个编辑器组");
    return;
  }
  const source = editorGroups.activeGroup;
  const copyInput = source.active === WELCOME_INPUT ? "" : source.active;
  const created = editorGroups.split(source.id, copyInput);
  if (!created) {
    return;
  }
  attachGroupModel(source.id);
  attachGroupModel(created.id);
  syncActiveEditor();
  renderTabs();
  try {
    await persistEditorState();
  } catch (error) {
    setStatus(errorMessage(error), true);
  }
  focusActiveEditor();
}

async function joinEditorGroups() {
  const primary = primaryGroup();
  const secondary = secondaryGroup();
  if (!primary || !secondary) {
    setStatus("当前没有可合并的编辑器组");
    return;
  }
  editorGroups.join(secondary.id, primary.id);
  disposeGroupRuntime(secondary.id);
  attachGroupModel(primary.id);
  syncActiveEditor();
  renderTabs();
  try {
    await persistEditorState();
  } catch (error) {
    setStatus(errorMessage(error), true);
  }
  focusActiveEditor();
}

async function toggleEditorSplit() {
  if (secondaryGroup()) {
    setStatus("当前界面上限为两个编辑器组");
    return;
  }
  await splitEditorRight();
}

async function restoreEditorGroups() {
  renderTabs();
  const inputs = new Set();
  for (const group of editorGroups.groups) {
    ensureEditor(group.id);
    for (const input of group.tabs) {
      if (input !== WELCOME_INPUT) {
        inputs.add(input);
      }
    }
  }
  await Promise.all(
    [...inputs].map(async (input) => {
      try {
        await loadDocument(input);
      } catch (error) {
        setStatus(errorMessage(error), true);
      }
    }),
  );
  for (const group of editorGroups.groups) {
    attachGroupModel(group.id);
  }
  syncActiveEditor();
  renderTabs();
}

function clearAllDocuments() {
  disposeCompareView();
  for (const groupId of groupRuntimes.keys()) {
    disposeGroupRuntime(groupId);
  }
  for (const documentValue of documentModels.values()) {
    documentValue.model.dispose();
  }
  documentModels.clear();
  editorGroups = new EditorGroups([], "group-1", 2);
  currentDocument = null;
  editor = undefined;
  externalConflict = null;
  elements.externalNotice.hidden = true;
  elements.editor.hidden = true;
  elements.splitEditorShell.hidden = true;
  elements.previewShell.hidden = true;
  elements.diffShell.hidden = true;
  elements.welcome.hidden = true;
}

function replaceEditorGroupsFromState(value) {
  editorState = normalizeEditorState(value);
  editorGroups = new EditorGroups(
    editorState.groups,
    editorState.activeGroup,
    2,
  );
}

async function reconcileEditorSnapshot(
  value,
  { remove = (_path) => false, rename = null } = {},
) {
  editorState = normalizeEditorState(value);
  if (rename) {
    const moved = new Map();
    for (const documentValue of documentModels.values()) {
      const nextPath = rename(documentValue.path);
      documentValue.path = nextPath;
      moved.set(nextPath, documentValue);
    }
    documentModels.clear();
    for (const [path, documentValue] of moved) {
      documentModels.set(path, documentValue);
    }
  }
  for (const [path, documentValue] of [...documentModels]) {
    if (remove(path)) {
      if (compareDocument?.path === path) {
        disposeCompareView();
      }
      documentValue.model.dispose();
      documentModels.delete(path);
    }
  }
  editorGroups.replace(editorState.groups, editorState.activeGroup);
  for (const groupId of [...groupRuntimes.keys()]) {
    if (!editorGroups.getGroup(groupId)) {
      disposeGroupRuntime(groupId);
    }
  }
  const inputs = new Set(
    editorGroups.groups.flatMap((group) =>
      group.tabs.filter((input) => input !== WELCOME_INPUT),
    ),
  );
  await Promise.all(
    [...inputs].map(async (input) => {
      if (!documentModels.has(input)) {
        try {
          await loadDocument(input);
        } catch (error) {
          setStatus(errorMessage(error), true);
        }
      }
    }),
  );
  for (const group of editorGroups.groups) {
    attachGroupModel(group.id);
  }
  syncActiveEditor();
  renderTabs();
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
    elements.splitEditorShell.hidden = !secondaryGroup();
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
    elements.previewButton.disabled =
      !isMarkdown(currentDocument.path) ||
      Boolean(secondaryGroup()) ||
      editorGroups.activeGroupId !== primaryGroup().id;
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
  renderGroupBreadcrumbs(primaryGroup(), elements.breadcrumbs);
  renderGroupBreadcrumbs(secondaryGroup(), elements.splitBreadcrumbs);
}

function renderGroupBreadcrumbs(group, target) {
  target.replaceChildren();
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
    target.append(item);
  };
  if (!group) {
    return;
  }
  addItem(session?.name || "工作区", "codicon-folder-opened");
  const documentValue = documentModels.get(group.active);
  if (group.active === WELCOME_INPUT) {
    const hint = document.createElement("span");
    hint.className = "breadcrumb-hint";
    hint.textContent = "欢迎";
    target.append(hint);
    return;
  }
  if (!documentValue) {
    const hint = document.createElement("span");
    hint.className = "breadcrumb-hint";
    hint.textContent = "暂无打开的编辑器";
    target.append(hint);
    return;
  }
  const parts = documentValue.path.split("/");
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
  if (
    secondaryGroup() ||
    editorGroups.activeGroupId !== primaryGroup().id
  ) {
    elements.editors.classList.remove("split");
    const primary = primaryGroup();
    elements.editor.hidden =
      !primary?.active || primary.active === WELCOME_INPUT;
    elements.editor.style.display = "";
    elements.previewShell.hidden = true;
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
  if (
    !currentDocument ||
    !isMarkdown(currentDocument.path) ||
    secondaryGroup() ||
    editorGroups.activeGroupId !== primaryGroup().id
  ) {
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
    explorerController.removePath(target);
    await reconcileEditorSnapshot(result.editor, {
      remove: (path) => path === target || path.startsWith(`${target}/`),
    });
    await loadWorkspaceTree();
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
    const comparedBeforeMove = compareDocument?.path;
    explorerController.applyPathMove(from, to);
    await reconcileEditorSnapshot(result.editor, {
      rename: (path) => explorerController.mapMovedPath(path, from, to),
    });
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
  const group = editorGroups.activeGroup;
  if (group.active) {
    await closeTab(group.id, group.active);
  }
}

function cycleEditorTab(direction) {
  const group = editorGroups.activeGroup;
  if (group.tabs.length < 2) {
    return;
  }
  const current = Math.max(group.tabs.indexOf(group.active), 0);
  const next =
    group.tabs[(current + direction + group.tabs.length) % group.tabs.length];
  void activateInput(group.id, next);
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
  const existing = editorGroups.groups.find((group) =>
    group.tabs.includes(WELCOME_INPUT),
  );
  if (existing) {
    await activateInput(existing.id, WELCOME_INPUT);
    return;
  }
  const group = editorGroups.activeGroup;
  editorGroups.open(group.id, WELCOME_INPUT);
  attachGroupModel(group.id);
  syncActiveEditor();
  renderTabs();
  await persistEditorState().catch((error) =>
    setStatus(errorMessage(error), true),
  );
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
    replaceEditorGroupsFromState(result.editor);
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
    await loadWorkspaceTree();
    await restoreEditorGroups();
    const target = result.openedFile;
    if (target && editorGroups.activeGroup.active !== target) {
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
    splitEditorRight,
    joinEditorGroups,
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
