export function registerGradleGroovy(monaco) {
  if (!monaco.languages.getLanguages().some((language) => language.id === "groovy")) {
    monaco.languages.register({
      id: "groovy",
      extensions: [".groovy", ".gradle", ".gvy", ".gy", ".gsh"],
      filenames: ["Jenkinsfile"],
      aliases: ["Groovy", "Gradle", "gradle"],
      mimetypes: ["text/x-groovy"],
    });
  }

  monaco.languages.setLanguageConfiguration("groovy", {
    comments: { lineComment: "//", blockComment: ["/*", "*/"] },
    brackets: [
      ["{", "}"],
      ["[", "]"],
      ["(", ")"],
    ],
    autoClosingPairs: [
      { open: "{", close: "}" },
      { open: "[", close: "]" },
      { open: "(", close: ")" },
      { open: "'", close: "'", notIn: ["string", "comment"] },
      { open: '"', close: '"', notIn: ["string", "comment"] },
      { open: "`", close: "`", notIn: ["string", "comment"] },
    ],
    surroundingPairs: [
      { open: "{", close: "}" },
      { open: "[", close: "]" },
      { open: "(", close: ")" },
      { open: "'", close: "'" },
      { open: '"', close: '"' },
      { open: "`", close: "`" },
    ],
    indentationRules: {
      increaseIndentPattern: /^.*\{[^}"']*$/,
      decreaseIndentPattern: /^\s*\}/,
    },
  });

  monaco.languages.setMonarchTokensProvider("groovy", {
    defaultToken: "",
    tokenPostfix: ".groovy",
    keywords: [
      "abstract", "as", "assert", "boolean", "break", "byte", "case", "catch", "char", "class",
      "const", "continue", "def", "default", "do", "double", "else", "enum", "extends", "false",
      "final", "finally", "float", "for", "goto", "if", "implements", "import", "in", "instanceof",
      "int", "interface", "long", "native", "new", "null", "package", "private", "protected",
      "public", "return", "short", "static", "strictfp", "super", "switch", "synchronized", "this",
      "throw", "throws", "trait", "transient", "true", "try", "var", "void", "volatile", "while",
      "apply", "buildscript", "dependencies", "pluginManagement", "plugins", "repositories",
      "rootProject", "subprojects", "task", "tasks",
    ],
    builtins: [
      "String", "Object", "List", "Map", "Set", "Closure", "File", "URL", "URI", "BigDecimal",
      "Integer", "Long", "Boolean", "Thread",
    ],
    operators: [
      "=", ">", "<", "!", "~", "?", ":", "==", "<=", ">=", "!=", "&&", "||", "++", "--", "+",
      "-", "*", "/", "&", "|", "^", "%", "<<", ">>", ">>>", "+=", "-=", "*=", "/=", "&=", "|=",
      "^=", "%=", "<<=", ">>=", ">>>=", "<=>", "?:", "?.", "*.", "..", "..<", "->",
    ],
    symbols: /[=><!~?:&|+\-*/^%]+/,
    escapes: /\\(?:[abfnrtv\\"']|x[0-9A-Fa-f]{2}|u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8})/,
    tokenizer: {
      root: [
        [/\b(?:plugins|dependencies|repositories|buildscript)\b(?=\s*\{)/, "keyword.control.gradle"],
        [/\b(?:implementation|api|compileOnly|runtimeOnly|testImplementation|classpath|id|version|group|name)\b/, "key.gradle"],
        [/[a-zA-Z_$][\w$]*(?=\s*:)/, "type.identifier"],
        [/[a-zA-Z_$][\w$]*/, { cases: { "@keywords": "keyword", "@builtins": "type.identifier", "@default": "identifier" } }],
        { include: "@whitespace" },
        [/[{}()[\]]/, "@brackets"],
        [/[<>](?!@symbols)/, "@brackets"],
        [/@symbols/, { cases: { "@operators": "operator", "@default": "" } }],
        [/0[xX][0-9a-fA-F_]+[lL]?/, "number.hex"],
        [/\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?[fFdDgG]?/, "number"],
        [/"$/, "string", "@dqs"],
        [/'$/, "string", "@sqs"],
        [/`$/, "string", "@bts"],
        [/\/\//, "comment", "@lineComment"],
        [/\/\*/, "comment", "@blockComment"],
        [/@[a-zA-Z_$][\w$]*/, "annotation"],
      ],
      whitespace: [
        [/[ \t\r\n]+/, "white"],
        [/\/\*/, "comment", "@blockComment"],
        [/\/\/.*$/, "comment"],
        [/^\s*#!.*$/, "comment.doc"],
      ],
      lineComment: [[/$/, "", "@pop"]],
      blockComment: [
        [/[^/*]+/, "comment"],
        [/\*\//, "comment", "@pop"],
        [/[/*]/, "comment"],
      ],
      dqs: [
        [/[^\\"$]+/, "string"],
        [/@escapes/, "string.escape"],
        [/\\./, "string.escape.invalid"],
        [/\$\{/, "delimiter.bracket", "@interpolation"],
        [/"/, "string", "@pop"],
      ],
      sqs: [
        [/[^\\']+/, "string"],
        [/@escapes/, "string.escape"],
        [/\\./, "string.escape.invalid"],
        [/'/, "string", "@pop"],
      ],
      bts: [
        [/[^\\`$]+/, "string"],
        [/\$\{/, "delimiter.bracket", "@interpolation"],
        [/`/, "string", "@pop"],
      ],
      interpolation: [
        [/\}/, "@brackets", "@pop"],
        { include: "root" },
      ],
    },
  });

  monaco.languages.registerCompletionItemProvider("groovy", {
    provideCompletionItems(model, position) {
      const word = model.getWordUntilPosition(position);
      const range = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn,
      };
      const suggestions = [
        "plugins", "dependencies", "repositories", "buildscript", "implementation",
        "testImplementation", "compileOnly", "runtimeOnly", "api", "classpath", "tasks",
      ].map((label) => ({
        label,
        kind: monaco.languages.CompletionItemKind.Keyword,
        insertText: label,
        range,
      }));
      return { suggestions };
    },
  });
}
