const LEADING_FRONTMATTER = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/m;
const YAML_PROPERTY = /^(?:[ \t]*(?:#[^\n]*)?\r?\n)*(?:[\p{L}\d_][\p{L}\d_ .-]*|"(?:[^"\\\r\n]|\\.)+"|'(?:[^'\r\n]|'')+')[ \t]*:(?:[ \t]|\r?\n|$)/u;

/** Views the body without modifying the original Markdown. */
export function stripLeadingFrontmatter(text: string): string {
  if (!text.startsWith('---') && !text.startsWith('\uFEFF---')) return text;
  const match = LEADING_FRONTMATTER.exec(text);
  if (!match || match.index !== 0 || !YAML_PROPERTY.test(match[1])) return text;
  return text.slice(match[0].length);
}

/** Model-supplied properties never enter the editable draft or its output. */
export function transcriptionBody(text: string): string {
  for (;;) {
    const next = text.replace(/^(?:[ \t]*\r?\n)+/, '');
    text = stripLeadingFrontmatter(next);
    if (text === next) return text;
  }
}
