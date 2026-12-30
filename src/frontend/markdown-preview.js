import MarkdownIt from "markdown-it";
import anchor from "markdown-it-anchor";
import container from "markdown-it-container";
import deflist from "markdown-it-deflist";
import footnote from "markdown-it-footnote";
import taskLists from "markdown-it-task-lists";
import DOMPurify from "dompurify";

const SOURCE_BLOCK_TYPES = new Set([
  "paragraph_open",
  "heading_open",
  "blockquote_open",
  "table_open",
  "bullet_list_open",
  "ordered_list_open",
]);

export class MarkdownPreview {
  constructor(target, tocTarget, options) {
    this.target = target;
    this.tocTarget = tocTarget;
    this.resolveAsset = options.resolveAsset;
    this.openLocal = options.openLocal;
    this.renderVersion = 0;
    this.highlighter = null;
    this.mathLoaded = false;
    this.md = new MarkdownIt({
      html: true,
      linkify: true,
      typographer: true,
      highlight: (source, language) => {
        if (!this.highlighter || language.toLowerCase() === "mermaid") {
          return "";
        }
        return this.highlighter(source, language).html;
      },
    });
    this.md.validateLink = safeLink;
    this.md
      .use(footnote)
      .use(deflist)
      .use(taskLists, { enabled: false, label: false })
      .use(container, "note", containerOptions("note", "Note"))
      .use(container, "warning", containerOptions("warning", "Warning"))
      .use(anchor, { level: 2, tabIndex: false })
      .use(sourceLinePlugin);
  }

  async render(source, documentPath) {
    const version = ++this.renderVersion;
    const hasCode = /(^|\n)(```|~~~)/.test(source);
    const hasMath = /(^|[^\\])(\$\$?|\\\[|\\\()/.test(source) || /\\begin\{/.test(source);
    const hasMermaid = /(^|\n)(```|~~~)\s*mermaid\b/i.test(source);
    if (hasCode && !this.highlighter) {
      const module = await import("./markdown/highlight.js");
      this.highlighter = module.highlightCode;
    }
    if (hasMath && !this.mathLoaded) {
      const module = await import("./markdown/math.js");
      this.md.use(module.mathPlugin, {
        engine: module.mathEngine,
        delimiters: "dollars",
        katexOptions: { throwOnError: false, strict: "warn" },
      });
      this.mathLoaded = true;
    }
    if (version !== this.renderVersion) {
      return;
    }

    const rendered = this.md.render(source);
    const sanitized = DOMPurify.sanitize(rendered, {
      FORBID_TAGS: ["script", "style", "iframe", "object", "embed", "form", "input", "button", "link", "meta"],
      FORBID_ATTR: ["style", "srcset", "formaction"],
      ALLOW_DATA_ATTR: true,
    });
    this.target.innerHTML = sanitized;
    for (const link of this.target.querySelectorAll("a[href]")) {
      const href = link.getAttribute("href") || "";
      if (/^(https?:)?\/\//i.test(href)) {
        link.setAttribute("target", "_blank");
        link.setAttribute("rel", "noopener noreferrer");
      } else if (href && !href.startsWith("#")) {
        link.addEventListener("click", (event) => {
          event.preventDefault();
          const target = resolveWorkspacePath(documentPath, href);
          if (target) {
            this.openLocal(target);
          }
        });
      }
    }
    for (const image of this.target.querySelectorAll("img[src]")) {
      const sourceValue = image.getAttribute("src") || "";
      if (/^(https?:|data:|blob:|\/\/)/i.test(sourceValue)) {
        continue;
      }
      const target = resolveWorkspacePath(documentPath, sourceValue);
      if (target) {
        image.src = this.resolveAsset(target);
        image.loading = "lazy";
      }
    }
    this.renderToc(
      [...this.target.querySelectorAll("h2[id], h3[id]")].map((heading) => ({
        level: heading.tagName === "H2" ? 2 : 3,
        slug: heading.id,
        title: heading.textContent || "",
      })),
    );
    if (hasMermaid) {
      await this.renderMermaid(version);
    }
  }

  renderToc(entries) {
    this.tocTarget.replaceChildren();
    if (!entries.length) {
      this.tocTarget.hidden = true;
      return;
    }
    this.tocTarget.hidden = false;
    const details = document.createElement("details");
    details.open = true;
    const summary = document.createElement("summary");
    summary.textContent = "目录";
    details.append(summary);
    for (const entry of entries) {
      const link = document.createElement("a");
      link.href = `#${entry.slug}`;
      link.textContent = entry.title;
      link.className = `toc-level-${entry.level}`;
      link.addEventListener("click", (event) => {
        event.preventDefault();
        this.target.querySelector(`#${CSS.escape(entry.slug)}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
      details.append(link);
    }
    this.tocTarget.append(details);
  }

  async renderMermaid(version) {
    const blocks = [...this.target.querySelectorAll("code.language-mermaid")];
    if (!blocks.length) {
      return;
    }
    const module = await import("mermaid");
    if (version !== this.renderVersion) {
      return;
    }
    const mermaid = module.default;
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme: "dark",
      suppressErrorRendering: true,
    });
    let index = 0;
    for (const code of blocks) {
      const host = code.closest("pre");
      if (!host) {
        continue;
      }
      const source = code.textContent || "";
      index++;
      try {
        const result = await mermaid.render(`sonnet-mermaid-${version}-${index}`, source);
        if (version !== this.renderVersion) {
          return;
        }
        host.classList.add("mermaid-diagram");
        host.innerHTML = result.svg;
      } catch (error) {
        host.classList.add("diagram-error");
        host.textContent = `Mermaid: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
  }
}

function safeLink(value) {
  const compact = value.trim().toLowerCase();
  if (!compact || compact.startsWith("#") || compact.startsWith("/") || compact.startsWith("./") || compact.startsWith("../")) {
    return true;
  }
  return /^(https?:|mailto:)/.test(compact);
}

function sourceLinePlugin(md) {
  md.core.ruler.push("sonnet-source-lines", (state) => {
    for (const token of state.tokens) {
      if (token.map && SOURCE_BLOCK_TYPES.has(token.type)) {
        token.attrSet("data-source-line", String(token.map[0]));
      }
    }
  });
}

function containerOptions(name, label) {
  return {
    render(tokens, index) {
      if (tokens[index].nesting === 1) {
        return `<aside class="md-callout md-callout-${name}"><strong>${label}</strong>\n`;
      }
      return "</aside>\n";
    },
  };
}

function resolveWorkspacePath(documentPath, reference) {
  let value = reference.split("#", 1)[0].split("?", 1)[0];
  try {
    value = decodeURIComponent(value);
  } catch {
    return "";
  }
  if (!value) {
    return "";
  }
  value = value.replaceAll("\\", "/");
  if (value.startsWith("/")) {
    value = value.slice(1);
  } else {
    const parent = documentPath.includes("/") ? documentPath.slice(0, documentPath.lastIndexOf("/")) : "";
    value = parent ? `${parent}/${value}` : value;
  }
  const parts = [];
  for (const part of value.split("/")) {
    if (!part || part === ".") {
      continue;
    }
    if (part === "..") {
      if (!parts.length) {
        return "";
      }
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  return parts.join("/");
}
