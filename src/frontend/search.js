export class ProjectSearch {
  constructor(root, tokenSource, openMatch) {
    this.root = root;
    this.tokenSource = tokenSource;
    this.openMatch = openMatch;
    this.controller = null;
    this.resultCount = 0;
    this.fileCount = 0;
    this.files = new Map();

    this.input = /** @type {HTMLInputElement} */ (root.querySelector("#search-input"));
    this.regex = /** @type {HTMLInputElement} */ (root.querySelector("#search-regex"));
    this.caseSensitive = /** @type {HTMLInputElement} */ (root.querySelector("#search-case"));
    this.summary = root.querySelector("#search-summary");
    this.results = root.querySelector("#search-results");
    root.querySelector("#search-form").addEventListener("submit", (event) => {
      event.preventDefault();
      void this.run();
    });
    this.results.addEventListener("click", (event) => {
      const button = event.target instanceof Element ? event.target.closest("button[data-path]") : null;
      if (button instanceof HTMLButtonElement) {
        this.openMatch(button.dataset.path || "", Number(button.dataset.line || "1"));
      }
    });
  }

  focus() {
    this.input.focus();
    this.input.select();
  }

  cancel() {
    this.controller?.abort();
    this.controller = null;
  }

  async run() {
    const query = this.input.value.trim();
    this.cancel();
    this.results.replaceChildren();
    this.files.clear();
    this.resultCount = 0;
    this.fileCount = 0;
    if (!query) {
      this.summary.textContent = "输入文本或正则表达式";
      return;
    }
    const controller = new AbortController();
    this.controller = controller;
    this.summary.textContent = "正在流式搜索…";
    try {
      const response = await fetch("/api/search", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.tokenSource()}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          query,
          regex: this.regex.checked,
          caseSensitive: this.caseSensitive.checked,
          maxResults: 500,
          maxFiles: 10_000,
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload.error || `搜索失败 (${response.status})`);
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        let newline;
        while ((newline = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (line) {
            this.append(JSON.parse(line));
          }
        }
      }
      this.summary.textContent = `已找到 ${this.resultCount} 处匹配，共 ${this.fileCount} 个文件`;
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        this.summary.textContent = error instanceof Error ? error.message : String(error);
      }
    } finally {
      if (this.controller === controller) {
        this.controller = null;
      }
    }
  }

  append(result) {
    this.fileCount++;
    this.resultCount += result.matches.length;
    let group = this.files.get(result.path);
    if (!group) {
      group = document.createElement("section");
      group.className = "search-file";
      const heading = document.createElement("button");
      heading.type = "button";
      heading.className = "search-file-name";
      heading.dataset.path = result.path;
      heading.dataset.line = String(result.matches[0]?.line || 1);
      heading.textContent = result.path;
      group.append(heading);
      this.files.set(result.path, group);
      this.results.append(group);
    }
    for (const match of result.matches) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "search-match";
      button.dataset.path = result.path;
      button.dataset.line = String(match.line);
      const location = document.createElement("span");
      location.textContent = `${match.line}:${match.column}`;
      const preview = document.createElement("code");
      preview.textContent = match.text;
      button.append(location, preview);
      group.append(button);
    }
    this.summary.textContent = `${this.resultCount} 处匹配 · ${this.fileCount} 个文件 · 搜索中…`;
  }
}
