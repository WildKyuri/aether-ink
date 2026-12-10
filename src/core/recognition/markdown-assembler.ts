import MarkdownIt from 'markdown-it';
import { katex } from '@mdit/plugin-katex';
import type {
  ConversionClassification,
  ConversionDestination,
  IntermediateDocument,
  RecognitionRegion,
  RegionContent,
  RegionKind,
} from '../recognition';
import { effectiveKind, regionAssetFileName, sortedRegions } from './assets';
import { transcriptionBody } from './frontmatter';

function escapeCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

// shortcut: only the reported phrase is unambiguous here; extend with verified OCR examples.
const DEFINITION = /^([a-z](?:_(?:[a-z\d]|\{[a-z\d]+\}))?)[ \t]*=[ \t]*(calor[ \t]+recibido[.!?]?)$/i;
const markdownParser = new MarkdownIt().use(katex);

export function normalizeTranscription(text: string): string {
  const markdown = text.replace(/\r\n/g, '\n');
  if (!/calor[ \t]+recibido/i.test(markdown)) return markdown.trim();

  const lines = markdown.split('\n');
  const output: string[] = [];
  let cursor = 0;
  const renderDefinition = (start: number, end: number, expression: string) => {
    const definition = DEFINITION.exec(expression.trim());
    if (!definition) return;
    for (; cursor < start; cursor++) output.push(lines[cursor]);
    if (output.at(-1)?.trim()) output.push('');
    output.push(`$${definition[1]}=$ ${definition[2]}`);
    if (lines[end]?.trim()) output.push('');
    cursor = end;
  };
  for (const token of markdownParser.parse(markdown, {})) {
    if (token.level !== 0 || !token.map) continue;
    const [start, end] = token.map;
    // The parser can also recognize an unterminated block. Leave it for manual review.
    if (token.type === 'math_block' && lines[end - 1].trimEnd().endsWith('$$')) {
      renderDefinition(start, end, token.content);
    } else if (token.type === 'paragraph_open' && !lines.slice(start, end).some((line) => /[`$]/.test(line))) {
      for (let line = start; line < end; line++) renderDefinition(line, line + 1, lines[line]);
    }
  }
  return output.concat(lines.slice(cursor)).join('\n').trim();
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
): string[] {
  switch (kind) {
    case 'text': {
      const text = normalizeTranscription(transcriptionBody(content?.text ?? ''));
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
): string {
  // Free blackboards and selections carry no frontmatter: metadata stays in diagnostics only.
  const lines: string[] = [];
  for (const region of sortedRegions(regions)) {
    const kind = effectiveKind(region, classification);
    if (kind === 'unknown') {
      lines.push(...pendingBlock(region, destination));
      continue;
    }
    lines.push(...renderRegion(region, kind, contentFor(recognized, region.id), destination, latexOverrides));
  }
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return `${lines.join('\n')}\n`;
}
