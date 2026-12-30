import { TerminalSession } from "./terminal.js";

export class TerminalController {
  constructor({ hosts, tabs, currentProfile, addButton, killButton, dialogs, getToken, reveal, onStatus }) {
    this.hosts = hosts;
    this.tabs = tabs;
    this.currentProfile = currentProfile;
    this.dialogs = dialogs;
    this.getToken = getToken;
    this.revealPanel = reveal;
    this.onStatus = onStatus;
    this.profiles = [];
    this.sessions = [];
    this.activeId = 0;
    this.nextId = 1;
    addButton.addEventListener("click", () => void this.chooseProfile());
    killButton.addEventListener("click", () => this.killActive());
  }

  setProfiles(profiles) {
    this.profiles = profiles || [];
    this.currentProfile.textContent = this.defaultProfile()?.name || "终端";
  }

  defaultProfile() {
    return this.profiles.find((profile) => profile.default) || this.profiles[0] || null;
  }

  hasSessions() {
    return this.sessions.length > 0;
  }

  ensureActive() {
    if (this.sessions.length) {
      this.activate(this.activeId || this.sessions[0].id);
    } else {
      this.create("", false);
    }
  }

  async chooseProfile() {
    if (this.profiles.length <= 1) {
      this.create(this.defaultProfile()?.id || "");
      return;
    }
    const selected = await this.dialogs.pick({
      title: "选择终端配置文件",
      message: "选择要新建的终端。Sonnet 已根据当前操作系统探测可用 shell。",
      placeholder: "输入终端名称",
      items: this.profiles.map((profile) => ({
        label: profile.name,
        description: profile.default ? `${profile.path} · 默认` : profile.path,
        value: profile.id,
      })),
    });
    if (selected !== null) {
      this.create(String(selected));
    }
  }

  create(shellId = "", reveal = true) {
    const id = this.nextId++;
    const profile = this.profiles.find((candidate) => candidate.id === shellId) || this.defaultProfile();
    const selectedShell = profile?.id || shellId || "";
    const duplicateCount = this.sessions.filter((terminal) => terminal.shellId === selectedShell).length;
    const baseLabel = profile?.name || "终端";
    const host = document.createElement("div");
    host.className = "terminal-instance";
    host.dataset.terminalId = String(id);
    this.hosts.append(host);
    const session = new TerminalSession(host, this.getToken(), selectedShell);
    this.sessions.push({
      id,
      label: duplicateCount ? `${baseLabel} (${duplicateCount + 1})` : baseLabel,
      shellId: selectedShell,
      host,
      session,
    });
    this.activeId = id;
    this.renderTabs();
    this.activate(id);
    if (reveal) {
      this.revealPanel();
    }
    return this.sessions.at(-1);
  }

  activate(id) {
    const selected = this.sessions.find((terminal) => terminal.id === id);
    if (!selected) {
      return;
    }
    this.activeId = id;
    const profile = this.profiles.find((candidate) => candidate.id === selected.shellId);
    this.currentProfile.textContent = profile?.name || "终端";
    for (const terminal of this.sessions) {
      terminal.host.hidden = terminal.id !== id;
    }
    this.renderTabs();
    selected.session.mount();
  }

  dispose(id) {
    const index = this.sessions.findIndex((terminal) => terminal.id === id);
    if (index < 0) {
      return;
    }
    const [removed] = this.sessions.splice(index, 1);
    removed.session.dispose();
    removed.host.remove();
    if (this.activeId === id) {
      this.activeId = this.sessions[Math.min(index, this.sessions.length - 1)]?.id || 0;
    }
    if (this.activeId) {
      this.activate(this.activeId);
    } else {
      this.currentProfile.textContent = "终端";
      this.renderTabs();
    }
  }

  disposeAll() {
    for (const terminal of [...this.sessions]) {
      this.dispose(terminal.id);
    }
  }

  killActive() {
    if (this.activeId) {
      this.dispose(this.activeId);
    }
  }

  renderTabs() {
    this.tabs.replaceChildren();
    for (const terminal of this.sessions) {
      const tab = document.createElement("div");
      tab.className = `terminal-tab${terminal.id === this.activeId ? " active" : ""}`;
      const select = document.createElement("button");
      select.type = "button";
      select.textContent = terminal.label;
      select.addEventListener("click", () => this.activate(terminal.id));
      const close = document.createElement("button");
      close.type = "button";
      close.className = "terminal-tab-close";
      close.title = `关闭${terminal.label}`;
      close.textContent = "×";
      close.addEventListener("click", (event) => {
        event.stopPropagation();
        this.dispose(terminal.id);
      });
      tab.append(select, close);
      this.tabs.append(tab);
    }
  }
}
