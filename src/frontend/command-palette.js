export class CommandPalette {
  constructor(root, input, results, execute) {
    this.root = root;
    this.input = input;
    this.results = results;
    this.execute = execute;
    this.commands = [];
    this.filtered = [];
    this.selected = 0;
    input.addEventListener("input", () => this.filter(input.value));
    input.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        this.hide();
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        this.selected = (this.selected + delta + this.filtered.length) % Math.max(this.filtered.length, 1);
        this.render();
      } else if (event.key === "Enter") {
        event.preventDefault();
        this.choose(this.selected);
      }
    });
  }

  show(commands) {
    this.commands = commands.filter((command) => command.title);
    this.root.hidden = false;
    this.input.value = "";
    this.selected = 0;
    this.filter("");
    requestAnimationFrame(() => this.input.focus());
  }

  hide() {
    this.root.hidden = true;
  }

  filter(query) {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    this.filtered = this.commands.filter((command) => {
      const haystack = `${command.category || ""} ${command.title} ${command.id || ""}`.toLowerCase();
      return terms.every((term) => haystack.includes(term));
    });
    this.selected = Math.min(this.selected, Math.max(this.filtered.length - 1, 0));
    this.render();
  }

  render() {
    this.results.replaceChildren();
    if (!this.filtered.length) {
      const empty = document.createElement("div");
      empty.className = "quick-open-empty";
      empty.textContent = "没有匹配的命令";
      this.results.append(empty);
      return;
    }
    this.filtered.forEach((command, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = index === this.selected ? "selected" : "";
      const title = document.createElement("strong");
      title.textContent = command.title;
      const category = document.createElement("span");
      category.textContent = command.category || "";
      const shortcut = document.createElement("kbd");
      shortcut.textContent = command.shortcut || "";
      button.append(title, category, shortcut);
      button.addEventListener("click", () => this.choose(index));
      this.results.append(button);
    });
  }

  choose(index) {
    const command = this.filtered[index];
    if (!command) {
      return;
    }
    this.hide();
    this.execute(command);
  }
}
