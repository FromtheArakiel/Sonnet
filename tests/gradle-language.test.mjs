import test from "node:test";
import assert from "node:assert/strict";
import { compile } from "../modules/web/node_modules/monaco-editor/esm/vs/editor/standalone/common/monarch/monarchCompile.js";
import { MonarchTokenizer } from "../modules/web/node_modules/monaco-editor/esm/vs/editor/standalone/common/monarch/monarchLexer.js";
import { groovyMonarchLanguage } from "../src/frontend/gradle-language.js";
import { languageId } from "../src/frontend/file-types.js";

function createTokenizer() {
  const lexer = compile("groovy", groovyMonarchLanguage);
  return new MonarchTokenizer(
    {},
    {},
    "groovy",
    lexer,
    {
      getValue: () => 100_000,
      onDidChangeConfiguration: () => ({ dispose() {} }),
    },
  );
}

function tokenizeLines(lines) {
  const tokenizer = createTokenizer();
  let state = tokenizer.getInitialState();
  return lines.map((line) => {
    const result = tokenizer.tokenize(line, true, state);
    state = result.endState;
    return result.tokens.map((token, index) => {
      const next = result.tokens[index + 1]?.offset ?? line.length;
      return {
        text: line.slice(token.offset, next),
        type: token.type
          .replace(/\.gradle\.groovy$/, "")
          .replace(/\.groovy$/, ""),
      };
    });
  });
}

function hasToken(tokens, text, type) {
  return tokens.some(
    (token) => token.text.includes(text) && token.type === type,
  );
}

test("Gradle blocks, configurations and map keys use semantic scopes", () => {
  const tokens = tokenizeLines([
    "plugins {",
    "  id 'java'",
    "}",
    "dependencies {",
    "  implementation group: 'org.example', name: \"demo\"",
    "}",
  ]).flat();

  assert.equal(
    hasToken(tokens, "plugins", "keyword.control"),
    true,
  );
  assert.equal(
    hasToken(tokens, "implementation", "keyword.other"),
    true,
  );
  assert.equal(
    hasToken(tokens, "group", "variable.parameter"),
    true,
  );
  assert.equal(
    hasToken(tokens, "'java'", "string"),
    true,
  );
  assert.equal(
    hasToken(tokens, '"demo"', "string"),
    true,
  );
});

test("line and multiline comments win over operators", () => {
  const tokens = tokenizeLines([
    "// dependencies { implementation 'wrong' }",
    "/* plugins {",
    "   implementation 'still-comment'",
    "*/",
    "def value = 1 + 2",
  ]).flat();

  assert.equal(
    hasToken(tokens, "// dependencies", "comment"),
    true,
  );
  assert.equal(
    hasToken(tokens, "implementation 'still-comment'", "comment"),
    true,
  );
  assert.equal(hasToken(tokens, "def", "keyword"), true);
  assert.equal(hasToken(tokens, "=", "operator"), true);
  assert.equal(hasToken(tokens, "1", "number"), true);
});

test("double and triple quoted strings support interpolation", () => {
  const tokens = tokenizeLines([
    'version = "${project.version}-$buildNumber"',
    'message = """',
    "hello ${user.name}",
    '"""',
    "next = true",
  ]).flat();

  assert.equal(tokens.some((token) => token.type === "variable"), true);
  assert.equal(
    tokens.some((token) => token.type === "delimiter.bracket"),
    true,
  );
  assert.equal(hasToken(tokens, "hello ", "string"), true);
  assert.equal(hasToken(tokens, "next", "identifier"), true);
  assert.equal(hasToken(tokens, "true", "constant.language"), true);
});

test("single quoted strings do not interpolate and escapes stay highlighted", () => {
  const tokens = tokenizeLines([
    "literal = '${notInterpolated}\\n'",
    "computed = \"line\\n$value\"",
  ]).flat();

  assert.equal(tokens.some((token) => token.type === "variable"), true);
  assert.equal(
    tokens.some((token) => token.type === "string.escape"),
    true,
  );
  assert.equal(
    hasToken(tokens, "${notInterpolated}", "string"),
    true,
  );
});

test("Groovy and Gradle filenames select the registered language explicitly", () => {
  assert.equal(languageId("build.gradle"), "groovy");
  assert.equal(languageId("settings.gradle"), "groovy");
  assert.equal(languageId("scripts/release.gradle.kts"), "plaintext");
  assert.equal(languageId("src/Main.groovy"), "groovy");
  assert.equal(languageId("Jenkinsfile"), "groovy");
});
