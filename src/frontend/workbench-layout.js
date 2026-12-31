const SIDEBAR_MIN_WIDTH = 170;
const SIDEBAR_MAX_WIDTH = 800;
const SIDEBAR_DEFAULT_WIDTH = 300;
const SIDEBAR_SNAP_THRESHOLD = Math.floor(SIDEBAR_MIN_WIDTH / 2);

function clampSidebarWidth(width) {
  return Math.max(
    SIDEBAR_MIN_WIDTH,
    Math.min(SIDEBAR_MAX_WIDTH, Math.round(width)),
  );
}

export function resolveSidebarDrag(start, delta) {
  if (!start.visible) {
    if (delta < SIDEBAR_SNAP_THRESHOLD) {
      return { visible: false, width: start.savedWidth };
    }
    return {
      visible: true,
      width: clampSidebarWidth(Math.max(SIDEBAR_MIN_WIDTH, delta)),
    };
  }

  const rawWidth = start.width + delta;
  if (rawWidth < SIDEBAR_SNAP_THRESHOLD) {
    return { visible: false, width: start.savedWidth };
  }
  return { visible: true, width: clampSidebarWidth(rawWidth) };
}

export class WorkbenchLayout {
  constructor({
    app,
    panel,
    sidebar,
    sidebarResizer,
    panelResizer,
    maximizeButton,
    getSettings,
    updateSettings,
    ensureTerminalContent,
  }) {
    this.app = app;
    this.panel = panel;
    this.sidebar = sidebar;
    this.sidebarResizer = sidebarResizer;
    this.panelResizer = panelResizer;
    this.maximizeButton = maximizeButton;
    this.getSettings = getSettings;
    this.updateSettings = updateSettings;
    this.ensureTerminalContent = ensureTerminalContent;
    this.sidebarVisible = true;
    this.panelMaximized = false;
    this.draggingSidebar = false;
    this.draggingPanel = false;
    this.resizeStart = null;
    this.resizeObserver = new ResizeObserver(() => this.persistPanelHeight());
    this.resizeObserver.observe(this.panel);
    this.bindSashes();
  }

  applySidebarWidth() {
    const width = clampSidebarWidth(
      Number(this.getSettings().sidebarWidth) || SIDEBAR_DEFAULT_WIDTH,
    );
    this.app.style.setProperty("--sidebar-width", `${width}px`);
  }

  setSidebarWidth(width, persist = true) {
    const bounded = clampSidebarWidth(width);
    this.app.style.setProperty("--sidebar-width", `${bounded}px`);
    if (persist) {
      this.updateSettings({ sidebarWidth: bounded }, true);
    }
    return bounded;
  }

  applyPanelHeight() {
    const height = Math.max(100, Math.min(1200, Number(this.getSettings().terminalHeight) || 245));
    this.panel.style.height = `${height}px`;
  }

  toggleSidebar() {
    this.setSidebarVisible(!this.sidebarVisible);
  }

  setSidebarVisible(visible) {
    this.sidebarVisible = visible;
    this.app.classList.toggle("sidebar-hidden", !visible);
    this.sidebarResizer.style.pointerEvents = visible ? "" : "auto";
  }

  isSidebarVisible() {
    return this.sidebarVisible;
  }

  showPanel(animate = true, persist = true) {
    const targetHeight = Math.max(100, Math.min(1200, Number(this.getSettings().terminalHeight) || 245));
    if (this.panel.hidden) {
      this.panel.hidden = false;
      this.panel.style.height = animate ? "0px" : `${targetHeight}px`;
      if (animate) {
        this.panel.animate(
          [{ height: "0px" }, { height: `${targetHeight}px` }],
          { duration: 150, easing: "ease-out" },
        );
        this.panel.style.height = `${targetHeight}px`;
      }
    }
    this.ensureTerminalContent();
    this.updateSettings({ panelVisible: true }, persist);
  }

  hidePanel(animate = true, persist = true) {
    if (this.panel.hidden) {
      return;
    }
    this.updateSettings({ panelVisible: false }, persist);
    const finish = () => {
      this.panel.hidden = true;
      this.panelMaximized = false;
      this.panel.classList.remove("maximized");
      this.maximizeButton.classList.remove("codicon-panel-restore");
      this.maximizeButton.classList.add("codicon-panel-maximize");
      this.applyPanelHeight();
    };
    if (!animate) {
      finish();
      return;
    }
    const currentHeight = Math.max(0, this.panel.getBoundingClientRect().height);
    const animation = this.panel.animate(
      [{ height: `${currentHeight}px` }, { height: "0px" }],
      { duration: 140, easing: "ease-in" },
    );
    animation.addEventListener("finish", finish, { once: true });
    animation.addEventListener("cancel", finish, { once: true });
  }

  togglePanel() {
    if (this.panel.hidden) {
      this.showPanel();
    } else {
      this.hidePanel();
    }
  }

  toggleMaximizePanel() {
    this.panelMaximized = !this.panelMaximized;
    this.panel.classList.toggle("maximized", this.panelMaximized);
    this.maximizeButton.classList.toggle("codicon-panel-restore", this.panelMaximized);
    this.maximizeButton.classList.toggle("codicon-panel-maximize", !this.panelMaximized);
    this.maximizeButton.title = this.panelMaximized ? "还原面板大小" : "最大化面板";
  }

  bindSashes() {
    this.sidebarResizer.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      this.draggingSidebar = true;
      const savedWidth = clampSidebarWidth(
        Number(this.getSettings().sidebarWidth) || SIDEBAR_DEFAULT_WIDTH,
      );
      this.resizeStart = {
        x: event.clientX,
        width: this.sidebarVisible ? savedWidth : 0,
        savedWidth,
        visible: this.sidebarVisible,
        currentWidth: savedWidth,
      };
      this.sidebarResizer.setPointerCapture(event.pointerId);
      this.app.classList.add("resizing-sidebar");
    });
    this.sidebarResizer.addEventListener("pointermove", (event) => {
      if (!this.draggingSidebar || !this.resizeStart) {
        return;
      }
      const delta = event.clientX - this.resizeStart.x;
      const wasVisible = this.resizeStart.visible;
      const resolution = resolveSidebarDrag(this.resizeStart, delta);
      this.resizeStart.visible = resolution.visible;
      if (!resolution.visible) {
        if (wasVisible) {
          this.setSidebarVisible(false);
          this.applySidebarWidth();
        }
        return;
      }
      if (!wasVisible) {
        this.setSidebarVisible(true);
      }
      this.resizeStart.currentWidth = this.setSidebarWidth(
        resolution.width,
        false,
      );
    });
    const finishSidebar = () => {
      if (!this.draggingSidebar) {
        return;
      }
      const currentWidth = this.resizeStart?.currentWidth;
      this.draggingSidebar = false;
      this.resizeStart = null;
      this.app.classList.remove("resizing-sidebar");
      if (this.sidebarVisible) {
        this.setSidebarWidth(
          currentWidth ?? this.getSettings().sidebarWidth,
          true,
        );
      } else {
        this.applySidebarWidth();
      }
    };
    this.sidebarResizer.addEventListener("pointerup", finishSidebar);
    this.sidebarResizer.addEventListener("pointercancel", finishSidebar);
    this.sidebarResizer.addEventListener("dblclick", () => {
      this.setSidebarVisible(true);
      this.setSidebarWidth(SIDEBAR_DEFAULT_WIDTH);
    });

    this.panelResizer.addEventListener("pointerdown", (event) => {
      if (this.panelMaximized) {
        return;
      }
      event.preventDefault();
      this.draggingPanel = true;
      this.resizeStart = {
        y: event.clientY,
        height: Math.round(this.panel.getBoundingClientRect().height),
      };
      this.panelResizer.setPointerCapture(event.pointerId);
      this.app.classList.add("resizing-panel");
    });
    this.panelResizer.addEventListener("pointermove", (event) => {
      if (!this.draggingPanel || !this.resizeStart) {
        return;
      }
      const height = Math.max(
        100,
        Math.min(Math.round(window.innerHeight * 0.78), this.resizeStart.height - (event.clientY - this.resizeStart.y)),
      );
      this.panel.style.height = `${height}px`;
      this.updateSettings({ terminalHeight: height }, false);
    });
    const finishPanel = () => {
      if (!this.draggingPanel) {
        return;
      }
      this.draggingPanel = false;
      this.resizeStart = null;
      this.app.classList.remove("resizing-panel");
      this.updateSettings({ terminalHeight: this.getSettings().terminalHeight }, true);
    };
    this.panelResizer.addEventListener("pointerup", finishPanel);
    this.panelResizer.addEventListener("pointercancel", finishPanel);
  }

  persistPanelHeight() {
    if (this.panel.hidden || this.panelMaximized || this.draggingPanel) {
      return;
    }
    clearTimeout(this.panelTimer);
    this.panelTimer = setTimeout(() => {
      const height = Math.round(this.panel.getBoundingClientRect().height);
      if (height >= 100 && Math.abs(height - this.getSettings().terminalHeight) > 2) {
        this.updateSettings({ terminalHeight: height }, true);
      }
    }, 250);
  }
}
