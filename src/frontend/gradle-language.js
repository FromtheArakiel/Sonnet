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

  monaco.languages.setMonarchTokensProvider(
    "groovy",
    groovyMonarchLanguage,
  );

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

export const groovyMonarchLanguage = {
  defaultToken: "",
  tokenPostfix: ".groovy",
  keywords: [
    "abstract", "as", "assert", "boolean", "break", "byte", "case", "catch",
    "char", "class", "const", "continue", "def", "default", "do", "double",
    "else", "enum", "extends", "final", "finally", "float", "for", "goto",
    "if", "implements", "import", "in", "instanceof", "int", "interface",
    "long", "native", "new", "package", "private", "protected", "public",
    "return", "short", "static", "strictfp", "super", "switch", "synchronized",
    "this", "throw", "throws", "trait", "transient", "try", "var", "void",
    "volatile", "while",
  ],
  constants: ["true", "false", "null"],
  builtins: [
    "BigDecimal", "BigInteger", "Boolean", "Closure", "File", "Integer",
    "List", "Long", "Map", "Object", "Set", "String", "Thread", "URI", "URL",
  ],
  gradleBlocks: [
    "buildscript", "dependencies", "pluginManagement", "plugins",
    "publishing", "repositories", "rootProject", "sourceSets", "subprojects",
    "tasks",
  ],
  gradleConfigurations: [
    "annotationProcessor", "api", "classpath", "compileOnly", "group", "id",
    "implementation", "name", "runtimeOnly", "testCompileOnly",
    "testImplementation", "testRuntimeOnly", "version",
  ],
  operators: [
    "=", ">", "<", "!", "~", "?", ":", "==", "<=", ">=", "!=", "&&", "||",
    "++", "--", "+", "-", "*", "/", "&", "|", "^", "%", "<<", ">>", ">>>",
    "+=", "-=", "*=", "/=", "&=", "|=", "^=", "%=", "<<=", ">>=", ">>>=",
    "<=>", "?:", "?.", "*.", "..", "..<", "->",
  ],
  symbols: /[=><!~?:&|+\-*/^%]+/,
  escapes: /\\(?:[abfnrtv\\"']|x[0-9A-Fa-f]{2}|u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8})/,
  tokenizer: {
    root: [
      [/^\s*#!.*$/, "comment.doc"],
      [/\/\*/, "comment", "@blockComment"],
      [/\/\/.*$/, "comment"],
      [/"""/, "string", "@tripleDqs"],
      [/'''/, "string", "@tripleSqs"],
      [/"/, "string", "@dqs"],
      [/'/, "string", "@sqs"],
      [/`/, "string", "@bts"],
      [/[a-zA-Z_$][\w$]*(?=\s*:)/, "variable.parameter"],
      [
        /(?<![.\w$])\b(?:buildscript|dependencies|pluginManagement|plugins|publishing|repositories|rootProject|sourceSets|subprojects|tasks)\b/,
        "keyword.control.gradle",
      ],
      [
        /(?<![.\w$])\b(?:annotationProcessor|api|classpath|compileOnly|group|id|implementation|name|runtimeOnly|testCompileOnly|testImplementation|testRuntimeOnly|version)\b/,
        "keyword.other.gradle",
      ],
      [/[A-Z][\w$]*\b/, "type.identifier"],
      [
        /[a-zA-Z_$][\w$]*/,
        {
          cases: {
            "@constants": "constant.language",
            "@keywords": "keyword",
            "@builtins": "type.identifier",
            "@default": "identifier",
          },
        },
      ],
      { include: "@whitespace" },
      [/[{}()[\]]/, "@brackets"],
      [/@symbols/, { cases: { "@operators": "operator", "@default": "" } }],
      [/0[xX][0-9a-fA-F_]+[lL]?/, "number.hex"],
      [/\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?[fFdDgG]?/, "number"],
      [/@[a-zA-Z_$][\w$]*/, "annotation"],
    ],
    whitespace: [[/[ \t\r\n]+/, "white"]],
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
      [/\$[a-zA-Z_$][\w$]*/, "variable"],
      [/"/, "string", "@pop"],
    ],
    tripleDqs: [
      [/[^\\"$]+/, "string"],
      [/@escapes/, "string.escape"],
      [/\\./, "string.escape.invalid"],
      [/\$\{/, "delimiter.bracket", "@interpolation"],
      [/\$[a-zA-Z_$][\w$]*/, "variable"],
      [/"""/, "string", "@pop"],
      [/"/, "string"],
    ],
    sqs: [
      [/[^\\']+/, "string"],
      [/@escapes/, "string.escape"],
      [/\\./, "string.escape.invalid"],
      [/'/, "string", "@pop"],
    ],
    tripleSqs: [
      [/[^\\']+/, "string"],
      [/@escapes/, "string.escape"],
      [/\\./, "string.escape.invalid"],
      [/'''/, "string", "@pop"],
      [/'/, "string"],
    ],
    bts: [
      [/[^\\`$]+/, "string"],
      [/@escapes/, "string.escape"],
      [/\\./, "string.escape.invalid"],
      [/\$\{/, "delimiter.bracket", "@interpolation"],
      [/\$[a-zA-Z_$][\w$]*/, "variable"],
      [/`/, "string", "@pop"],
    ],
    interpolation: [
      [/\}/, "delimiter.bracket", "@pop"],
      { include: "root" },
    ],
  },
};
