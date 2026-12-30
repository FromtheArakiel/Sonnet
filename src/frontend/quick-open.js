export class QuickOpen {
  constructor(input, results, loadFiles, openFile) {
    this.input = input;
    this.results = results;
    this.loadFiles = loadFiles;
    this.openFile = openFile;
    this.controller = null;
    this.timer = null;
    this.items = [];
    this.selected = 0;

    input.addEventListener("input", () => this.schedule());
    input.addEventListener("keydown", (event) => this.onKeyDown(event));
    results.addEventListener("click", (event) => {
      const button = event.target instanceof Element ? event.target.closest("button[data-index]") : null;
      if (button instanceof HTMLButtonElement) {
        this.choose(Number(button.dataset.index));
      }
    });
  }

  async show() {
    this.input.value = "";
    this.input.closest(".quick-open")?.removeAttribute("hidden");
    requestAnimationFrame(() => this.input.focus());
    await this.search("");
  }

  hide() {
    this.controller?.abort();
    this.input.closest(".quick-open")?.setAttribute("hidden", "");
  }

  schedule() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.search(this.input.value), 70);
  }

  async search(query) {
    this.controller?.abort();
    this.controller = new AbortController();
    try {
      const files = await this.loadFiles(query, this.controller.signal);
      this.items = files;
      this.selected = 0;
      this.render();
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        this.results.textContent = error instanceof Error ? error.message : String(error);
      }
    }
  }

  render() {
    this.results.replaceChildren();
    if (!this.items.length) {
      const empty = document.createElement("div");
      empty.className = "quick-open-empty";
      empty.textContent = "没有匹配的文件";
      this.results.append(empty);
      return;
    }
    this.items.forEach((file, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.index = String(index);
      button.className = index === this.selected ? "selected" : "";
      const slash = file.path.lastIndexOf("/");
      const name = document.createElement("strong");
      name.textContent = slash >= 0 ? file.path.slice(slash + 1) : file.path;
      const location = document.createElement("span");
      location.textContent = slash >= 0 ? file.path.slice(0, slash) : "工作区根目录";
      button.append(name, location);
      this.results.append(button);
    });
  }

  onKeyDown(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      this.hide();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      this.selected = (this.selected + direction + this.items.length) % Math.max(this.items.length, 1);
      this.render();
      this.results.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      this.choose(this.selected);
    }
  }

  choose(index) {
    const file = this.items[index];
    if (!file) {
      return;
    }
    this.hide();
    this.openFile(file.path);
  }
}
