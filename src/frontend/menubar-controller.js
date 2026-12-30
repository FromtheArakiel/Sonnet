import { menuDefinitions } from "./menu-config.js";

export class MenubarController {
  constructor(popover, onCommand) {
    this.popover = popover;
    this.onCommand = onCommand;
    this.activeMenu = "";
    this.bind();
  }

  bind() {
    for (const button of document.querySelectorAll(".menubar [data-menu]")) {
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        this.toggle(button.getAttribute("data-menu") || "");
      });
      button.addEventListener("mouseenter", () => {
        const name = button.getAttribute("data-menu") || "";
        if (this.activeMenu && this.activeMenu !== name) {
          this.open(name);
        }
      });
    }
    document.addEventListener("click", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target?.closest("#menubar-popover") && !target?.closest(".menubar")) {
        this.close();
      }
    });
  }

  toggle(name) {
    if (this.activeMenu === name) {
      this.close();
    } else {
      this.open(name);
    }
  }

  open(name) {
    this.close();
    this.activeMenu = name;
    const definition = menuDefinitions[name];
    if (!definition) {
      return;
    }
    const trigger = document.querySelector(`.menubar [data-menu="${name}"]`);
    trigger?.classList.add("open");
    this.popover.replaceChildren();
    for (const item of definition.items) {
      if (item.separator) {
        const separator = document.createElement("div");
        separator.className = "menu-separator";
        this.popover.append(separator);
        continue;
      }
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.command = item.command;
      const label = document.createElement("span");
      label.textContent = item.label;
      const shortcut = document.createElement("kbd");
      shortcut.textContent = item.shortcut || "";
      button.append(label, shortcut);
      button.addEventListener("click", () => {
        this.close();
        this.onCommand(item.command);
      });
      this.popover.append(button);
    }
    const rect = trigger?.getBoundingClientRect();
    this.popover.style.left = `${Math.round(rect?.left || 38)}px`;
    this.popover.style.top = `${Math.round(rect?.bottom || 35)}px`;
    this.popover.hidden = false;
  }

  close() {
    this.activeMenu = "";
    this.popover.hidden = true;
    for (const button of document.querySelectorAll(".menubar [data-menu]")) {
      button.classList.remove("open");
    }
  }
}
