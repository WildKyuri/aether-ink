import type {
  ConversionClassification,
  ConversionDestination,
  IntermediateDocument,
  RecognitionRegion,
  RegionContent,
  RegionKind,
} from '../recognition';
import { effectiveKind, regionAssetFileName, sortedRegions } from './assets';

function escapeCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

const LEADING_FRONTMATTER = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/**
 * The model must never decide note metadata. A leading YAML block is dropped from transcribed
 * text; user-authored frontmatter stays untouched because this only runs on OCR output.
 */
export function stripLeadingFrontmatter(text: string): string {
  const match = LEADING_FRONTMATTER.exec(text);
  if (!match || !/^[ \t]*[A-Za-z_][\w-]*[ \t]*:/m.test(match[1])) return text;
  return text.slice(match[0].length);
}

// `$var=$ words`: a definition written as display math, which Obsidian renders badly.
const INLINE_DEFINITION = /^\s*\$\$\s*([A-Za-z][A-Za-z0-9_^{}]*)\s*=\s*([A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+(?:[ \t]+[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+)+)\s*\$\$\s*$/;

/**
 * Conservative Markdown cleanup for transcribed text. It never rewrites LaTeX: the only change
 * moves a word-based definition out of display math so it renders as inline text.
 */
export function normalizeTranscription(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  return lines.map((line) => {
    const definition = INLINE_DEFINITION.exec(line);
    if (!definition) return line;
    const words = definition[2].trim().split(/\s+/);
    // `a b` are variable symbols, not a definition; only multi-letter words qualify.
    return words.every((word) => word.length >= 2)
      ? `$${definition[1]}=$ ${definition[2].trim()}`
      : line;
  }).join('\n').trim();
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
      const text = normalizeTranscription(stripLeadingFrontmatter(content?.text ?? ''));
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
      return [placeRegionGraphic(content?.text ?? '', embed(region, destination, content?.caption)), ''];
    case 'unknown':
      return [embed(region, destination, content?.caption), ''];
  }
}

export function placeRegionGraphic(text: string, reference: string): string {
  const marker = /^\s*\[gráfico\]\s*$/im;
  if (!marker.test(text)) return text.trim() ? `${text.trim()}\n\n${reference}` : reference;
  return text.replace(marker, `\n\n${reference}\n\n`).replace(/^\s*\[gráfico\]\s*$/gim, '').trim();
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
