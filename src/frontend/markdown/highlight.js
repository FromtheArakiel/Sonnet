import hljs from "highlight.js/lib/common";

export function highlightCode(source, language) {
  if (language && hljs.getLanguage(language)) {
    return {
      html: hljs.highlight(source, { language, ignoreIllegals: true }).value,
      language,
    };
  }
  if (language) {
    return { html: "", language: "" };
  }
  const result = hljs.highlightAuto(source);
  return { html: result.value, language: result.language || "" };
}
