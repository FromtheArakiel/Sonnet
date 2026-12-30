export class Dialogs {
  constructor() {
    this.layer = document.createElement("div");
    this.layer.className = "dialog-layer";
    this.layer.hidden = true;
    this.layer.innerHTML = `
      <section class="modal-dialog" role="dialog" aria-modal="true" aria-labelledby="dialog-title">
        <header><h2 id="dialog-title"></h2><button type="button" class="dialog-x codicon codicon-close" aria-label="关闭"></button></header>
        <div class="dialog-body">
          <p id="dialog-message"></p>
          <label id="dialog-field" hidden><span id="dialog-label"></span><input id="dialog-input" type="text" /></label>
          <div id="dialog-picker" class="dialog-picker" hidden></div>
        </div>
        <footer><button type="button" id="dialog-cancel"></button><button type="button" id="dialog-confirm"></button></footer>
      </section>`;
    document.body.append(this.layer);
    this.title = /** @type {HTMLElement} */ (this.layer.querySelector("#dialog-title"));
    this.message = /** @type {HTMLElement} */ (this.layer.querySelector("#dialog-message"));
    this.field = /** @type {HTMLElement} */ (this.layer.querySelector("#dialog-field"));
    this.label = /** @type {HTMLElement} */ (this.layer.querySelector("#dialog-label"));
    this.input = /** @type {HTMLInputElement} */ (this.layer.querySelector("#dialog-input"));
    this.picker = /** @type {HTMLElement} */ (this.layer.querySelector("#dialog-picker"));
    this.cancelButton = /** @type {HTMLButtonElement} */ (this.layer.querySelector("#dialog-cancel"));
    this.confirmButton = /** @type {HTMLButtonElement} */ (this.layer.querySelector("#dialog-confirm"));
    this.closeButton = /** @type {HTMLButtonElement} */ (this.layer.querySelector(".dialog-x"));
    this.resolve = null;
    this.mode = "notice";
    this.closeButton.addEventListener("click", () => this.finish(null));
    this.cancelButton.addEventListener("click", () => this.finish(null));
    this.confirmButton.addEventListener("click", () => this.finish(this.value()));
    this.layer.addEventListener("mousedown", (event) => {
      if (event.target === this.layer) {
        this.finish(null);
      }
    });
    this.layer.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        this.finish(null);
      } else if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        this.finish(this.value());
      }
    });
  }

  notice(title, message, detail = "") {
    return this.open({
      title,
      message,
      detail,
      confirmLabel: "确定",
      cancelLabel: "",
      mode: "notice",
    });
  }

  unsupported(feature) {
    return this.notice(
      "服务不支持",
      `“${feature}”属于 VS Code 的对应功能位置，但当前 Sonnet 服务暂不支持该操作。`,
      "按钮和菜单会继续保留，便于识别功能位置与后续扩展。",
    );
  }

  confirm({ title, message, confirmLabel = "确定", cancelLabel = "取消", danger = false }) {
    return this.open({
      title,
      message,
      confirmLabel,
      cancelLabel,
      mode: "confirm",
      danger,
    });
  }

  prompt({ title, label, value = "", placeholder = "", message = "", confirmLabel = "确定" }) {
    return this.open({
      title,
      message,
      label,
      value,
      placeholder,
      confirmLabel,
      cancelLabel: "取消",
      mode: "prompt",
    });
  }

  pick({ title, message = "", items, placeholder = "", confirmLabel = "选择" }) {
    return this.open({
      title,
      message,
      items,
      placeholder,
      confirmLabel,
      cancelLabel: "取消",
      mode: "pick",
    });
  }

  open(options) {
    this.finish(null);
    this.mode = options.mode;
    this.items = options.items || [];
    this.picked = this.items[0]?.value ?? null;
    this.title.textContent = options.title;
    this.message.textContent = options.message || "";
    this.message.hidden = !options.message;
    this.title.closest(".modal-dialog").classList.toggle("danger", Boolean(options.danger));
    this.layer.hidden = false;

    const prompting = options.mode === "prompt";
    const picking = options.mode === "pick";
    this.field.hidden = !prompting;
    this.picker.hidden = !picking;
    this.cancelButton.hidden = !options.cancelLabel;
    this.cancelButton.textContent = options.cancelLabel || "";
    this.confirmButton.textContent = options.confirmLabel || "确定";
    this.confirmButton.hidden = false;

    if (prompting) {
      this.label.textContent = options.label || "";
      this.input.value = options.value || "";
      this.input.placeholder = options.placeholder || "";
    }
    if (picking) {
      this.picker.replaceChildren();
      this.input.value = "";
      this.input.placeholder = options.placeholder || "筛选";
      this.picker.hidden = true;
      const search = document.createElement("input");
      search.className = "dialog-pick-search";
      search.placeholder = options.placeholder || "筛选";
      search.addEventListener("input", () => this.renderPicked(search.value));
      this.picker.hidden = false;
      this.picker.append(search);
      this.renderPicked("");
      requestAnimationFrame(() => search.focus());
    } else if (prompting) {
      requestAnimationFrame(() => {
        this.input.focus();
        this.input.select();
      });
    } else {
      requestAnimationFrame(() => this.confirmButton.focus());
    }

    return new Promise((resolve) => {
      this.resolve = resolve;
    });
  }

  renderPicked(filter) {
    for (const old of this.picker.querySelectorAll(".dialog-pick-item, .dialog-pick-empty")) {
      old.remove();
    }
    const query = filter.trim().toLowerCase();
    const visible = this.items.filter((item) =>
      `${item.label} ${item.description || ""}`.toLowerCase().includes(query),
    );
    if (!visible.length) {
      const empty = document.createElement("div");
      empty.className = "dialog-pick-empty";
      empty.textContent = "没有匹配的项目";
      this.picker.append(empty);
      return;
    }
    this.picked = visible[0].value;
    for (const item of visible) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `dialog-pick-item${item.value === this.picked ? " selected" : ""}`;
      const label = document.createElement("strong");
      label.textContent = item.label;
      const description = document.createElement("span");
      description.textContent = item.description || "";
      button.append(label, description);
      button.addEventListener("mouseenter", () => {
        this.picked = item.value;
        for (const candidate of this.picker.querySelectorAll(".dialog-pick-item")) {
          candidate.classList.remove("selected");
        }
        button.classList.add("selected");
      });
      button.addEventListener("click", () => {
        this.picked = item.value;
        for (const candidate of this.picker.querySelectorAll(".dialog-pick-item")) {
          candidate.classList.remove("selected");
        }
        button.classList.add("selected");
      });
      button.addEventListener("dblclick", () => this.finish(item.value));
      this.picker.append(button);
    }
  }

  value() {
    if (this.mode === "prompt") {
      return this.input.value;
    }
    if (this.mode === "pick") {
      return this.picked;
    }
    return true;
  }

  finish(value) {
    if (!this.resolve) {
      this.layer.hidden = true;
      return;
    }
    const resolve = this.resolve;
    this.resolve = null;
    this.layer.hidden = true;
    resolve(value);
  }
}
