import { fileIconName } from "./file-types.js";

export class ExplorerController {
  constructor({ tree, request, onOpenFile, onRename, onDelete, onMove, canCompare, onCompare, onError }) {
    this.tree = tree;
    this.request = request;
    this.onOpenFile = onOpenFile;
    this.onRename = onRename;
    this.onDelete = onDelete;
    this.onMove = onMove;
    this.canCompare = canCompare;
    this.onCompare = onCompare;
    this.onError = onError;
    this.selectedPath = "";
    this.draggedPath = "";
    this.expandedPaths = new Set();
    this.directoryPanes = new WeakMap();
    this.bindRootDrop();
  }

  async load() {
    this.tree.replaceChildren();
    try {
      const children = await this.createEntries("", 0);
      if (!children.length) {
        const empty = document.createElement("div");
        empty.className = "tree-empty";
        empty.textContent = "此文件夹为空";
        this.tree.append(empty);
      } else {
        this.tree.append(...children);
      }
      this.updateSelection();
    } catch (error) {
      this.onError(error);
    }
  }

  async createEntries(relativePath, depth) {
    const result = await this.request(`/api/workspace/tree?path=${encodeURIComponent(relativePath)}`);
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
      chevron.className = `tree-chevron codicon ${entry.isDir ? "codicon-chevron-right" : ""}`;
      const icon = document.createElement("span");
      icon.className = `tree-icon codicon ${entry.isDir ? "codicon-folder" : fileIconName(entry.name)}`;
      const name = document.createElement("span");
      name.className = "tree-name";
      name.textContent = entry.name;
      row.append(chevron, icon, name);
      fragment.push(row);
      this.bindRow(row, entry);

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
        this.directoryPanes.set(row, pane);
        if (this.expandedPaths.has(entry.path)) {
          pane.children.style.display = "block";
          pane.children.classList.add("open");
          chevron.classList.remove("codicon-chevron-right");
          chevron.classList.add("codicon-chevron-down");
          pane.loaded = true;
          const nested = await this.createEntries(entry.path, depth + 1);
          children.append(...nested);
        }
      }
    }
    return fragment;
  }

  bindRow(row, entry) {
    row.addEventListener("click", async () => {
      this.selectedPath = entry.path;
      this.updateSelection();
      if (!entry.isDir) {
        await this.onOpenFile(entry.path, row);
        return;
      }
      const pane = this.directoryPanes.get(row);
      if (!pane) {
        return;
      }
      const opening = !this.expandedPaths.has(entry.path);
      if (opening) {
        this.expandedPaths.add(entry.path);
        pane.children.classList.add("open");
        pane.children.style.display = "block";
        pane.chevron.classList.remove("codicon-chevron-right");
        pane.chevron.classList.add("codicon-chevron-down");
        if (!pane.loaded && !pane.loading) {
          pane.loading = true;
          try {
            const nested = await this.createEntries(entry.path, pane.depth + 1);
            pane.children.append(...nested);
            pane.loaded = true;
          } finally {
            pane.loading = false;
          }
        }
      } else {
        this.expandedPaths.delete(entry.path);
        pane.children.classList.remove("open");
        pane.children.style.display = "none";
        pane.chevron.classList.remove("codicon-chevron-down");
        pane.chevron.classList.add("codicon-chevron-right");
      }
    });
    row.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      this.selectedPath = entry.path;
      this.updateSelection();
      this.showContextMenu(event.clientX, event.clientY, entry);
    });
    row.addEventListener("dragstart", (event) => {
      this.draggedPath = entry.path;
      event.dataTransfer?.setData("text/plain", entry.path);
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = "move";
      }
    });
    row.addEventListener("dragover", (event) => {
      if (entry.isDir && this.draggedPath && this.draggedPath !== entry.path) {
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
      const source = event.dataTransfer?.getData("text/plain") || this.draggedPath;
      this.draggedPath = "";
      if (source && source !== entry.path) {
        void this.onMove(source, `${entry.path}/${source.split("/").pop()}`);
      }
    });
  }

  bindRootDrop() {
    this.tree.addEventListener("dragover", (event) => {
      if (this.draggedPath) {
        event.preventDefault();
        this.tree.classList.add("root-drop-target");
      }
    });
    this.tree.addEventListener("dragleave", () => this.tree.classList.remove("root-drop-target"));
    this.tree.addEventListener("drop", (event) => {
      event.preventDefault();
      this.tree.classList.remove("root-drop-target");
      const source = this.draggedPath;
      this.draggedPath = "";
      if (source) {
        void this.onMove(source, source.split("/").pop());
      }
    });
  }

  updateSelection() {
    for (const row of this.tree.querySelectorAll(".tree-row")) {
      row.classList.toggle("selected", /** @type {HTMLElement} */ (row).dataset.path === this.selectedPath);
    }
  }

  select(path) {
    this.selectedPath = path || "";
    this.updateSelection();
  }

  selectedDirectory() {
    if (!this.selectedPath) {
      return "";
    }
    const row = [...this.tree.querySelectorAll(".tree-row")].find(
      (candidate) => /** @type {HTMLElement} */ (candidate).dataset.path === this.selectedPath,
    );
    if (row instanceof HTMLElement && row.dataset.dir === "true") {
      return this.selectedPath;
    }
    return this.selectedPath.includes("/") ? this.selectedPath.slice(0, this.selectedPath.lastIndexOf("/")) : "";
  }

  selectedIsFile() {
    const row = [...this.tree.querySelectorAll(".tree-row")].find(
      (candidate) => /** @type {HTMLElement} */ (candidate).dataset.path === this.selectedPath,
    );
    return row instanceof HTMLElement && row.dataset.dir === "false";
  }

  showContextMenu(x, y, entry) {
    document.querySelector(".context-menu")?.remove();
    const menu = document.createElement("div");
    menu.className = "context-menu";
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
    const add = (label, action) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.addEventListener("click", () => {
        menu.remove();
        action();
      });
      menu.append(button);
    };
    add("重命名", this.onRename);
    add("删除", this.onDelete);
    if (this.canCompare(entry)) {
      add("与当前文件比较", () => this.onCompare(entry.path));
    }
    document.body.append(menu);
    setTimeout(() => document.addEventListener("click", () => menu.remove(), { once: true }), 0);
  }

  clear() {
    this.selectedPath = "";
    this.expandedPaths.clear();
  }

  mapMovedPath(value, from, to) {
    if (value === from) {
      return to;
    }
    return value.startsWith(`${from}/`) ? to + value.slice(from.length) : value;
  }

  applyPathMove(from, to) {
    this.selectedPath = this.mapMovedPath(this.selectedPath, from, to);
    for (const expanded of [...this.expandedPaths]) {
      if (expanded === from || expanded.startsWith(`${from}/`)) {
        this.expandedPaths.delete(expanded);
        this.expandedPaths.add(this.mapMovedPath(expanded, from, to));
      }
    }
  }

  removePath(target) {
    if (this.selectedPath === target || this.selectedPath.startsWith(`${target}/`)) {
      this.selectedPath = "";
    }
    for (const expanded of [...this.expandedPaths]) {
      if (expanded === target || expanded.startsWith(`${target}/`)) {
        this.expandedPaths.delete(expanded);
      }
    }
  }
}
