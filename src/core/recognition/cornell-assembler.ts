import type {
  CornellBlockContent,
  CornellDocument,
  CornellHeadingLevel,
  OutputAsset,
} from '../recognition';
import { normalizeTranscription, placeRegionGraphic } from './markdown-assembler';
import type { MathLayout } from './math-layout';

function trimBlock(block: CornellBlockContent, layout?: MathLayout): string {
  // Cornell expresses hierarchy with emphasis, never with Markdown headings.
  const rows = block.region === 'notes' && block.kind === 'text' && !block.ambiguous
    ? layout?.(block.strokeIds) : undefined;
  const value = normalizeTranscription(block.text, rows);
  return value.replace(/^#{1,6}\s+/, '');
}

function titleText(text: string, level: CornellHeadingLevel): string {
  const value = text.trim();
  if (!value) return '';
  if (level === 1) return value;
  if (level === 2) {
    if ((value.startsWith('*') && value.endsWith('*')) || (value.startsWith('_') && value.endsWith('_'))) return value;
    return `*${value}*`;
  }
  if (level === 3) {
    if (value.startsWith('**') && value.endsWith('**')) return value;
    return `**${value}**`;
  }
  if (value.startsWith('`') && value.endsWith('`')) return value;
  return `\`${value}\``;
}

function callout(type: string, title: string, body?: string): string[] {
  const [first, ...continuation] = title.trim().split('\n');
  const lines = first ? [`> [!${type}] ${first}`] : [`> [!${type}]`];
  const content = (body ?? '').replace(/\r\n/g, '\n').trim();
  if (content) {
    for (const line of content.split('\n')) lines.push(line ? `> ${line}` : '>');
  }
  for (const line of continuation) lines.push(line ? `> ${line}` : '>');
  return lines;
}

function assetLink(assetFolder: string, blockId: string): string {
  const prefix = assetFolder ? `${assetFolder}/` : '';
  return `![Trazos de ${blockId}](${`${prefix}${blockId}.svg`.split('/').map(encodeURIComponent).join('/')})`;
}

function renderBlock(block: CornellBlockContent, assetFolder: string, layout?: MathLayout): string[] {
  const text = trimBlock(block, layout);
  if (block.kind === 'graphic' || block.kind === 'unknown') {
    return [placeRegionGraphic(text, assetLink(assetFolder, block.blockId)), ''];
  }
  switch (block.region) {
    case 'header': {
      const title = titleText(text, block.headingLevel ?? 1);
      return title ? [...callout('title', title), ''] : [];
    }
    case 'cue':
      return text ? [...callout('cue', text), ''] : [];
    case 'summary':
      return text ? [...callout('summary', 'Resumen', text), ''] : [];
    case 'notes':
      return text ? [text, ''] : [];
    case 'margin':
      return text ? [text, ''] : [];
  }
}

function sortedBlocks(blocks: readonly CornellBlockContent[]): CornellBlockContent[] {
  return [...blocks].sort((a, b) => a.readingOrder - b.readingOrder);
}

/**
 * Builds the Cornell Markdown contract. The model transcribes blocks; this function decides
 * callout syntax, heading level and cue/notes order from the captured geometry.
 */
export function assembleCornellMarkdown(
  cornell: CornellDocument,
  blocks: readonly CornellBlockContent[] = cornell.blocks,
  assetFolder = '',
  layout?: MathLayout,
): string {
  const ordered = sortedBlocks(blocks);
  const notesByCue = new Map<string, CornellBlockContent[]>();
  for (const block of ordered) {
    if (block.region !== 'notes' || !block.cueId) continue;
    const list = notesByCue.get(block.cueId) ?? [];
    list.push(block);
    notesByCue.set(block.cueId, list);
  }
  const emitted = new Set<string>();
  const lines: string[] = [];
  for (const block of ordered) {
    if (emitted.has(block.blockId)) continue;
    // Associated development is emitted immediately after its cue even if the user moved its
    // row above the cue in the preview. This preserves the Cornell classifier's grouping rule.
    if (block.region === 'notes' && block.cueId && notesByCue.has(block.cueId)) continue;
    if (block.region === 'cue' && lines.length > 0 && lines[lines.length - 1] !== '---') {
      lines.push('---', '');
    }
    lines.push(...renderBlock(block, assetFolder, layout));
    emitted.add(block.blockId);
    if (block.region !== 'cue') continue;
    const notes = notesByCue.get(block.blockId) ?? [];
    for (const note of notes) {
      if (emitted.has(note.blockId)) continue;
      lines.push(...renderBlock(note, assetFolder, layout));
      emitted.add(note.blockId);
    }
  }
  // A deleted or reclassified cue must not make its development disappear.
  for (const block of ordered) {
    if (emitted.has(block.blockId)) continue;
    lines.push(...renderBlock(block, assetFolder, layout));
    emitted.add(block.blockId);
  }
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines.length > 0 ? `${lines.join('\n')}\n` : '';
}

/** Callout-free rendering used when the preview switches a Cornell draft to plain Markdown. */
export function assemblePlainMarkdownFromCornell(
  cornell: CornellDocument,
  blocks: readonly CornellBlockContent[] = cornell.blocks,
  assetFolder = '',
  layout?: MathLayout,
): string {
  const lines: string[] = [];
  for (const block of sortedBlocks(blocks)) {
    const text = trimBlock(block, layout);
    if (block.kind === 'graphic' || block.kind === 'unknown') {
      lines.push(placeRegionGraphic(text, assetLink(assetFolder, block.blockId)), '');
      continue;
    }
    if (text) {
      lines.push(text, '');
      continue;
    }
  }
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines.length > 0 ? `${lines.join('\n')}\n` : '';
}

/** New Cornell notes carry only the class requested by the contract. */
export function cornellFrontmatter(): string {
  return '---\ncssclasses:\n  - cornell-note\n---\n\n';
}

export function cornellAssetsForBlocks(
  blocks: readonly CornellBlockContent[],
  assets: readonly OutputAsset[],
): OutputAsset[] {
  const ids = new Set(blocks
    .filter((block) => block.kind === 'graphic' || block.kind === 'unknown')
    .map((block) => block.blockId));
  return assets.filter((asset) => ids.has(asset.key));
}
