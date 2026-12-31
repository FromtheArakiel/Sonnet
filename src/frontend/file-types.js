export function languageName(filePath) {
  const name = filePath.split("/").pop() || "";
  const extension = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
  const names = {
    js: "JavaScript",
    cjs: "JavaScript",
    mjs: "JavaScript",
    jsx: "JavaScript React",
    ts: "TypeScript",
    tsx: "TypeScript React",
    json: "JSON",
    html: "HTML",
    htm: "HTML",
    css: "CSS",
    scss: "SCSS",
    less: "Less",
    md: "Markdown",
    mdx: "MDX",
    go: "Go",
    groovy: "Groovy",
    gradle: "Gradle (Groovy)",
    gvy: "Groovy",
    gy: "Groovy",
    gsh: "Groovy",
    py: "Python",
    java: "Java",
    c: "C",
    h: "C",
    cpp: "C++",
    cs: "C#",
    rs: "Rust",
    php: "PHP",
    rb: "Ruby",
    sh: "Shell Script",
    bash: "Shell Script",
    ps1: "PowerShell",
    yml: "YAML",
    yaml: "YAML",
    xml: "XML",
    sql: "SQL",
    txt: "纯文本",
  };
  return names[extension] || "纯文本";
}

export function languageId(filePath) {
  const name = filePath.split("/").pop() || "";
  if (name === "Jenkinsfile") {
    return "groovy";
  }
  const extension = name.includes(".")
    ? name.split(".").pop().toLowerCase()
    : "";
  const ids = {
    js: "javascript",
    cjs: "javascript",
    mjs: "javascript",
    jsx: "javascript",
    ts: "typescript",
    tsx: "typescript",
    json: "json",
    html: "html",
    htm: "html",
    css: "css",
    scss: "scss",
    less: "less",
    md: "markdown",
    mdx: "markdown",
    go: "go",
    groovy: "groovy",
    gradle: "groovy",
    gvy: "groovy",
    gy: "groovy",
    gsh: "groovy",
    py: "python",
    java: "java",
    c: "c",
    h: "c",
    cpp: "cpp",
    cs: "csharp",
    rs: "rust",
    php: "php",
    rb: "ruby",
    sh: "shell",
    bash: "shell",
    ps1: "powershell",
    yml: "yaml",
    yaml: "yaml",
    xml: "xml",
    sql: "sql",
    txt: "plaintext",
  };
  return ids[extension] || "plaintext";
}

export function fileIconName(name) {
  const extension = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
  if (
    [
      "js", "jsx", "ts", "tsx", "go", "py", "java", "groovy", "gradle", "gvy", "gy", "gsh", "c", "h", "cpp",
      "cs", "rs", "php", "rb", "sh", "bash", "ps1", "sql", "html", "css", "scss", "less",
      "vue", "svelte",
    ].includes(extension)
  ) {
    return "codicon-file-code";
  }
  if (["md", "mdx", "txt", "log", "rst", "adoc"].includes(extension)) {
    return "codicon-file-text";
  }
  if (["json", "jsonc", "yml", "yaml", "toml", "xml", "ini", "conf"].includes(extension)) {
    return "codicon-settings";
  }
  if (
    ["png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "bmp", "mp3", "wav", "mp4", "mov"].includes(
      extension,
    )
  ) {
    return "codicon-file-media";
  }
  if (extension === "pdf") {
    return "codicon-file-pdf";
  }
  if (["zip", "7z", "rar", "gz", "tar", "jar"].includes(extension)) {
    return "codicon-file-zip";
  }
  return "codicon-file";
}
