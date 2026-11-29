import { parseYaml } from 'obsidian';

const CORNELL_CLASS = 'cornell-note';

interface FrontmatterParts {
  readonly bom: string;
  readonly opening: string;
  readonly eol: '\n' | '\r\n';
  /** Frontmatter body without the delimiters. */
  readonly body: string;
  readonly closing: string;
  /** Text after the closing delimiter, including its leading newline when present. */
  readonly after: string;
}

function splitFrontmatter(content: string): FrontmatterParts | null {
  const opening = content.match(/^(\uFEFF?)(---[ \t]*)(\r\n|\n)/);
  if (!opening) {
    if (/^\uFEFF?---[ \t]*(?:\r?\n|$)/.test(content)) {
      throw new Error('Front matter inválido: falta el delimitador de cierre. La nota no ha sido modificada.');
    }
    return null;
  }
  const start = opening[0].length;
  const remainder = content.slice(start);
  const delimiter = /(^|\r?\n)(---[ \t]*)(?=\r?\n|$)/g;
  const closing = delimiter.exec(remainder);
  if (!closing) {
    throw new Error('Front matter inválido: falta el delimitador de cierre. La nota no ha sido modificada.');
  }
  return {
    bom: opening[1],
    opening: opening[2],
    eol: opening[3] as '\n' | '\r\n',
    body: remainder.slice(0, closing.index),
    closing: closing[2],
    after: remainder.slice(closing.index + closing[0].length),
  };
}

function joinFrontmatter(parts: FrontmatterParts): string {
  const separator = parts.body ? parts.eol : '';
  return `${parts.bom}${parts.opening}${parts.eol}${parts.body}${separator}${parts.closing}${parts.after}`;
}

function listContainsClass(value: string): boolean {
  return value.split(/[\s,]+/).some((entry) => entry.trim() === CORNELL_CLASS);
}

function parserMessage(error: unknown): string {
  if (!(error instanceof Error) || !error.message.trim()) return '';
  return error.message.split('\n')[0].trim();
}

function validateYaml(body: string): Record<string, unknown> {
  try {
    const parsed: unknown = parseYaml(body);
    if (parsed === null || parsed === undefined) return {};
    if (typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('el nivel superior debe ser un mapa de propiedades');
    }
    return parsed as Record<string, unknown>;
  } catch (error) {
    const detail = parserMessage(error);
    throw new Error(
      `Front matter inválido${detail ? `: ${detail}` : ''}. La nota no ha sido modificada.`,
    );
  }
}

function own(object: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function propertyIndex(lines: readonly string[], key: string): number {
  return lines.findIndex((line) => new RegExp(`^${key}[ \\t]*:`).test(line));
}

function commentIndex(value: string): number {
  let quote: '"' | "'" | null = null;
  for (let index = 0; index < value.length; index++) {
    const char = value[index];
    if (quote === '"' && char === '\\') {
      index++;
      continue;
    }
    if (char === '"' || char === "'") {
      if (quote === char && !(char === "'" && value[index + 1] === "'")) quote = null;
      else if (!quote) quote = char;
      else if (char === "'" && quote === "'" && value[index + 1] === "'") index++;
      continue;
    }
    if (char === '#' && !quote && (index === 0 || /\s/.test(value[index - 1]))) return index;
  }
  return -1;
}

function appendStringScalar(lines: string[], index: number, key: string): void {
  const line = lines[index];
  const colon = line.indexOf(':');
  const raw = line.slice(colon + 1);
  const comment = commentIndex(raw);
  const valuePart = comment < 0 ? raw : raw.slice(0, comment);
  const suffix = comment < 0 ? '' : raw.slice(comment);
  const leading = valuePart.match(/^\s*/)?.[0] ?? '';
  const trailing = valuePart.match(/\s*$/)?.[0] ?? '';
  const value = valuePart.trim();

  if (value === '|' || value === '>' || /^[|>][+-]?$/.test(value)) {
    let last = index;
    let indent = '  ';
    for (let child = index + 1; child < lines.length; child++) {
      if (lines[child].trim() === '') {
        last = child;
        continue;
      }
      const childIndent = lines[child].match(/^[ \t]+/)?.[0];
      if (!childIndent) break;
      indent = childIndent;
      last = child;
    }
    lines.splice(last + 1, 0, `${indent}${CORNELL_CLASS}`);
    return;
  }

  if ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))) {
    const quote = value[0];
    lines[index] = `${line.slice(0, colon + 1)}${leading}${value.slice(0, -1)} ${CORNELL_CLASS}${quote}${trailing}${suffix}`;
    return;
  }
  if (!value || value === 'null' || value === '~') {
    throw new Error(`Front matter incompatible: ${key} debe ser texto o una lista de textos. La nota no ha sido modificada.`);
  }
  lines[index] = `${line.slice(0, colon + 1)}${leading}${value} ${CORNELL_CLASS}${trailing}${suffix}`;
}

function appendStringList(lines: string[], index: number): void {
  const line = lines[index];
  const colon = line.indexOf(':');
  const raw = line.slice(colon + 1);
  const value = raw.trim();
  if (value) {
    const close = raw.lastIndexOf(']');
    if (close < 0) {
      throw new Error('Front matter incompatible: no se pudo editar cssclasses de forma localizada. La nota no ha sido modificada.');
    }
    const before = raw.slice(0, close);
    const separator = before.trim().endsWith('[') ? '' : ',';
    lines[index] = `${line.slice(0, colon + 1)}${before}${separator} ${CORNELL_CLASS}${raw.slice(close)}`;
    return;
  }

  let last = index;
  let indent = '  ';
  for (let child = index + 1; child < lines.length; child++) {
    if (lines[child].trim() === '' || /^\s*#/.test(lines[child])) {
      last = child;
      continue;
    }
    const item = lines[child].match(/^([ \t]+)-[ \t]+/);
    if (!item) break;
    indent = item[1];
    last = child;
  }
  lines.splice(last + 1, 0, `${indent}- ${CORNELL_CLASS}`);
}

function addClassToProperty(
  lines: string[],
  parsed: Record<string, unknown>,
  key: 'cssclasses' | 'cssclass',
): boolean {
  if (!own(parsed, key)) return false;
  const value = parsed[key];
  const index = propertyIndex(lines, key);
  if (index < 0) {
    throw new Error(`Front matter incompatible: no se pudo localizar ${key} de forma segura. La nota no ha sido modificada.`);
  }
  if (typeof value === 'string') {
    if (listContainsClass(value)) return true;
    appendStringScalar(lines, index, key);
    return true;
  }
  if (key === 'cssclasses' && Array.isArray(value)) {
    if (!value.every((entry) => typeof entry === 'string')) {
      throw new Error('Front matter incompatible: cssclasses debe contener solo textos. La nota no ha sido modificada.');
    }
    if (value.includes(CORNELL_CLASS)) return true;
    appendStringList(lines, index);
    return true;
  }
  throw new Error(`Front matter incompatible: ${key} debe ser texto${key === 'cssclasses' ? ' o una lista de textos' : ''}. La nota no ha sido modificada.`);
}

/**
 * Adds `cornell-note` to `cssclasses`/`cssclass` without rewriting any other property.
 * Invalid or unexpected front matter is rejected instead of silently repaired.
 */
export function ensureCornellClass(content: string): string {
  const parts = splitFrontmatter(content);
  if (!parts) {
    return `---\ncssclasses:\n  - ${CORNELL_CLASS}\n---\n\n${content}`;
  }
  const parsed = validateYaml(parts.body);
  const lines = parts.body ? parts.body.split(/\r?\n/) : [];
  if (addClassToProperty(lines, parsed, 'cssclasses') ||
      addClassToProperty(lines, parsed, 'cssclass')) {
    const updated = joinFrontmatter({ ...parts, body: lines.join(parts.eol) });
    validateYaml(splitFrontmatter(updated)!.body);
    return updated;
  }

  lines.push('cssclasses:', `  - ${CORNELL_CLASS}`);
  const updated = joinFrontmatter({ ...parts, body: lines.join(parts.eol) });
  validateYaml(splitFrontmatter(updated)!.body);
  return updated;
}

/** True when the note already declares the class Cornell Notes Pro requires. */
export function hasCornellClass(content: string): boolean {
  const parts = splitFrontmatter(content);
  if (!parts) return false;
  const lines = parts.body.split('\n');
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (!/^cssclasses\s*:/.test(line) && !/^cssclass\s*:/.test(line)) continue;
    const value = line.slice(line.indexOf(':') + 1);
    if (listContainsClass(value.replace(/[[\]'"]/g, ' '))) return true;
    if (!/^cssclasses\s*:/.test(line) || value.trim()) continue;
    for (let child = index + 1; child < lines.length; child++) {
      if (!/^\s+-\s+/.test(lines[child])) break;
      if (listContainsClass(lines[child].replace(/^\s*-\s*/, '').replace(/['"]/g, ''))) {
        return true;
      }
    }
  }
  return false;
}
