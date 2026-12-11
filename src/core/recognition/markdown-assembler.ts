import MarkdownIt from 'markdown-it';
import { katex } from '@mdit/plugin-katex';
import type {
  ConversionClassification,
  ConversionDestination,
  IntermediateDocument,
  RecognitionRegion,
  Rect,
  RegionContent,
  RegionKind,
} from '../recognition';
import { effectiveKind, regionAssetFileName, sortedRegions } from './assets';
import { transcriptionBody } from './frontmatter';
import type { MathLayout } from './math-layout';
import { groupMathProcedures } from './math-procedures';

function escapeCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

const SYMBOL = String.raw`(?:\p{L}|\\(?:alpha|beta|gamma|delta|epsilon|varepsilon|zeta|eta|theta|vartheta|iota|kappa|lambda|mu|nu|xi|pi|varpi|rho|varrho|sigma|varsigma|tau|upsilon|phi|varphi|chi|psi|omega|Gamma|Delta|Theta|Lambda|Xi|Pi|Sigma|Upsilon|Phi|Psi|Omega))`;
const DEFINITION = new RegExp(String.raw`^((?:\\Delta[ \t]+)?${SYMBOL}(?:_(?:[\p{L}\d]|\{[\p{L}\d]+\}))?)[ \t]*=[ \t]*([\p{L}\p{M}]+(?:[ \t]+[\p{L}\p{M}]+)+[.,;:!?]?)$`, 'u');
const INLINE_MATH_LINE = /^\$([^$]+)(?<!\\)\$(?:[ \t]+(.+))?$/;
// shortcut: only normalize clear Spanish prose; extend the cues with verified OCR examples.
const PROSE_CUE = /[áéíóúüñ]|\b(?:recibid[oa]s?|realizad[oa]s?|inicial(?:es)?|final(?:es)?|absolut[oa]s?|relativ[oa]s?|total(?:es)?|promedio|de|del|por el|por la)\b/i;
const markdownParser = new MarkdownIt().use(katex);

function inlineDefinition(expression: string): string | undefined {
  // Only unwrap a plain description that constitutes the entire right-hand side.
  const definition = DEFINITION.exec(expression.replace(/=[ \t]*\\text\{([^{}\\\n]+)\}$/, '= $1'));
  if (!definition) return;
  const [, symbol, prose] = definition;
  const words = prose.match(/\p{L}{3,}/gu) ?? [];
  if (words.length < 2 || !words.some((word) => word.length >= 4) || !PROSE_CUE.test(prose)) return;
  return `$${symbol}=$ ${prose}`;
}

function isEquation(latex: string): boolean {
  let depth = 0;
  for (const { 0: mark, index } of latex.matchAll(/\\.|[{}=]/g)) {
    if (mark === '{') depth++;
    else if (mark === '}') depth--;
    else if (mark === '=' && depth === 0 && latex.slice(0, index).trim() && latex.slice(index + 1).trim()) return true;
  }
  return false;
}

function normalizeMathLine(line: string): string | undefined {
  const inline = INLINE_MATH_LINE.exec(line);
  if (!inline) return inlineDefinition(line);

  const latex = inline[1].trim();
  const prose = inline[2];
  if (prose !== undefined) return latex.endsWith('=') ? inlineDefinition(`${latex} ${prose}`) : undefined;
  return inlineDefinition(latex) ?? (isEquation(latex) ? `$$\n${latex}\n$$` : undefined);
}

function normalizeMathFormatting(text: string): string {
  const markdown = text.replace(/\r\n/g, '\n');
  if (!markdown.includes('=')) return markdown.trim();

  const lines = markdown.split('\n');
  const output: string[] = [];
  let cursor = 0;
  const replaceLines = (start: number, end: number, replacement: string | undefined) => {
    if (replacement === undefined) return;
    for (; cursor < start; cursor++) output.push(lines[cursor]);
    if (output.at(-1)?.trim()) output.push('');
    output.push(replacement);
    if (lines[end]?.trim()) output.push('');
    cursor = end;
  };
  const tokens = markdownParser.parse(markdown, {});
  for (const [index, token] of tokens.entries()) {
    if (token.level !== 0 || !token.map) continue;
    const [start, end] = token.map;
    // The parser can also recognize an unterminated block. Leave it for manual review.
    if (token.type === 'math_block' && lines[end - 1].trimEnd().endsWith('$$')) {
      const latex = token.content.trim();
      if (latex.includes('\\begin{aligned}')) continue;
      const next = tokens[index + 1];
      const attachedToParagraph = end === start + 1 && next?.type === 'paragraph_open' && next.map?.[0] === end;
      const definition = inlineDefinition(latex);
      replaceLines(start, end, definition ?? (attachedToParagraph && isEquation(latex) ? `$$\n${latex}\n$$` : undefined));
    } else if (token.type === 'paragraph_open') {
      const inline = tokens[index + 1];
      // Leave literal spans and unclosed display delimiters in the original paragraph.
      if (inline.content.includes('`') || /^ {0,3}\$\$/m.test(inline.content) || inline.children?.some((child) =>
        child.type === 'math_inline' && child.content.includes('\n'))) continue;
      for (let line = start; line < end; line++) replaceLines(line, line + 1, normalizeMathLine(lines[line].trim()));
    }
  }
  return output.concat(lines.slice(cursor)).join('\n').trim();
}

export function normalizeTranscription(text: string, inkRows?: readonly Rect[]): string {
  const markdown = normalizeMathFormatting(text);
  if (!inkRows || inkRows.length < 2 || !markdown.includes('$$')) return markdown;
  return groupMathProcedures(markdown, markdownParser.parse(markdown, {}), inkRows);
}

function assetPath(destination: ConversionDestination, fileName: string): string {
  const prefix = destination.assetFolder ? `${destination.assetFolder}/` : '';
  return `${prefix}${fileName}`.split('/').map(encodeURIComponent).join('/');
}

function pendingBlock(region: RecognitionRegion, destination: ConversionDestination): string[] {
  return [
    '> **Región pendiente de reconocimiento**',
    '> No se pudo interpretar como texto, ecuación o tabla. Se conserva la referencia gráfica.',
    '',
    `![Trazos de ${region.id}](${assetPath(destination, regionAssetFileName(region.id))})`,
    '',
  ];
}

function tableBlock(headers: readonly string[], rows: readonly (readonly string[])[]): string[] | null {
  if (headers.length === 0 || rows.length === 0) return null;
  return [
    `| ${headers.map(escapeCell).join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => {
      const cells = headers.map((_, index) => escapeCell(row[index] ?? ''));
      return `| ${cells.join(' | ')} |`;
    }),
    '',
  ];
}

function contentFor(recognized: IntermediateDocument, regionId: string): RegionContent | undefined {
  return recognized.regions.find((entry) => entry.regionId === regionId)?.content;
}

function embed(region: RecognitionRegion, destination: ConversionDestination, caption?: string): string {
  const alt = (caption?.trim() || `Trazos de ${region.id}`).replace(/[\[\]]/g, '');
  return `![${alt}](${assetPath(destination, regionAssetFileName(region.id))})`;
}

function renderRegion(
  region: RecognitionRegion,
  kind: RegionKind,
  content: RegionContent | undefined,
  destination: ConversionDestination,
  latexOverrides?: ReadonlyMap<string, string>,
  layout?: MathLayout,
): string[] {
  switch (kind) {
    case 'text': {
      const text = normalizeTranscription(transcriptionBody(content?.text ?? ''), layout?.(region.strokeIds));
      return text ? [text, ''] : pendingBlock(region, destination);
    }
    case 'math': {
      // A user correction in the preview wins over the engine's reading for this region.
      const latex = (latexOverrides?.get(region.id) ?? content?.latex ?? '').trim();
      return latex ? ['$$', latex, '$$', ''] : pendingBlock(region, destination);
    }
    case 'table': {
      const table = content ? tableBlock(content.headers ?? [], content.rows ?? []) : null;
      return table ?? pendingBlock(region, destination);
    }
    case 'graphic':
      return [normalizeTranscription(placeRegionGraphic(
        transcriptionBody(content?.text ?? ''),
        embed(region, destination, content?.caption),
      )), ''];
    case 'unknown':
      return [embed(region, destination, content?.caption), ''];
  }
}

export function placeRegionGraphic(text: string, reference: string): string {
  const marker = /^\s*\[gráfico\]\s*$/im;
  const match = marker.exec(text);
  if (!match) return text.trim() ? `${text.trim()}\n\n${reference}` : reference;
  const before = text.slice(0, match.index).trim();
  const after = text.slice(match.index + match[0].length).replace(/^\s*\[gráfico\]\s*$/gim, '').trim();
  return [before, reference, after].filter(Boolean).join('\n\n');
}

/**
 * Builds the final note body. Diagnostics, stroke counts, engine warnings and the full-page
 * reference never reach this output: only Markdown content and, when unavoidable, region SVGs.
 */
export function assembleMarkdown(
  recognized: IntermediateDocument,
  regions: readonly RecognitionRegion[],
  classification: ConversionClassification,
  destination: ConversionDestination,
  latexOverrides?: ReadonlyMap<string, string>,
  layout?: MathLayout,
): string {
  // Free blackboards and selections carry no frontmatter: metadata stays in diagnostics only.
  const lines: string[] = [];
  for (const region of sortedRegions(regions)) {
    const kind = effectiveKind(region, classification);
    if (kind === 'unknown') {
      lines.push(...pendingBlock(region, destination));
      continue;
    }
    lines.push(...renderRegion(region, kind, contentFor(recognized, region.id), destination, latexOverrides, layout));
  }
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return `${lines.join('\n')}\n`;
}
