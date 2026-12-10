import type {
  CornellBlock,
  CornellBlockContent,
  ProgressReporter,
  RecognitionEngine,
  RecognitionSnapshot,
  Rect,
  RegionContent,
  SnapshotStroke,
} from '../recognition';
import { unionRegionBounds, wholePageRegion } from './segmentation';
import { transcriptionBody } from './frontmatter';

function expand(bounds: Rect, padding: number): Rect {
  return {
    x: bounds.x - padding,
    y: bounds.y - padding,
    width: bounds.width + padding * 2,
    height: bounds.height + padding * 2,
  };
}

function subsetSnapshot(
  snapshot: RecognitionSnapshot,
  blocks: readonly CornellBlock[],
): RecognitionSnapshot {
  const ids = new Set(blocks.flatMap((block) => block.strokeIds));
  const strokes: SnapshotStroke[] = snapshot.strokes.filter((stroke) => ids.has(stroke.id));
  const blockBounds = unionRegionBounds(blocks.map((block) => block.bounds));
  // Geometry classification already happened in original document coordinates. OCR receives a
  // tight crop of only the strokes in this block, never neighbouring strokes from another band.
  const crop = expand(blockBounds, 12);
  return Object.freeze({
    ...snapshot,
    width: Math.max(1, crop.width),
    height: Math.max(1, crop.height),
    contentBounds: Object.freeze(crop),
    strokes: Object.freeze(strokes),
  });
}

function splitMarkdownBlocks(markdown: string): string[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const paragraphs: string[] = [];
  let current: string[] = [];
  let fence: string | null = null;
  let displayMath = false;
  const flush = (): void => {
    const value = current.join('\n').trim();
    if (value) paragraphs.push(value);
    current = [];
  };
  for (const line of lines) {
    const trimmed = line.trim();
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (fence) {
      current.push(line);
      if (fenceMatch && fenceMatch[1][0] === fence[0] && fenceMatch[1].length >= fence.length) fence = null;
      continue;
    }
    if (displayMath) {
      current.push(line);
      if (trimmed === '$$') displayMath = false;
      continue;
    }
    if (fenceMatch) {
      fence = fenceMatch[1];
      current.push(line);
      continue;
    }
    if (trimmed === '$$') {
      displayMath = true;
      current.push(line);
      continue;
    }
    if (trimmed === '') {
      flush();
      continue;
    }
    current.push(line);
  }
  flush();
  return paragraphs;
}

export interface CornellRecognitionResult {
  readonly blocks: CornellBlockContent[];
  readonly warnings: string[];
  readonly engineId: string;
  readonly simulated: boolean;
}

/**
 * Sends one image per Cornell region, sequentially. When the paragraph count does not match the
 * vector block count, small regions are re-read block by block to keep cue/notes association
 * exact. Large regions keep the region-level text and emit a warning for manual review.
 */
export async function recognizeCornellBlocks(
  engine: RecognitionEngine,
  snapshot: RecognitionSnapshot,
  blocks: readonly CornellBlock[],
  signal: AbortSignal,
  report: ProgressReporter = () => {},
): Promise<CornellRecognitionResult> {
  if (blocks.length === 0) {
    return { blocks: [], warnings: [], engineId: engine.id, simulated: false };
  }
  const byRegion = new Map<CornellBlock['region'], CornellBlock[]>();
  for (const block of blocks) {
    const list = byRegion.get(block.region) ?? [];
    list.push(block);
    byRegion.set(block.region, list);
  }
  const warnings: string[] = [];
  const result = new Map<string, RegionContent>();
  let engineId = engine.id;
  let simulated = false;
  const read = async (batch: readonly CornellBlock[]): Promise<RegionContent> => {
    const label = `${batch[0].region} (${batch.map(block => block.id).join(', ')})`;
    signal.throwIfAborted();
    try {
      const subset = subsetSnapshot(snapshot, batch);
      const page = wholePageRegion(subset).map(region => ({ ...region, id: batch[0].id }));
      const recognized = await engine.recognize(subset, page, signal);
      signal.throwIfAborted();
      engineId = recognized.engineId;
      simulated ||= recognized.simulated;
      warnings.push(...recognized.warnings.map(warning => `${label}: ${warning}`));
      const content = recognized.regions[0]?.content;
      const text = transcriptionBody(content?.text ?? '');
      if (content?.kind === 'graphic') return { ...content, text };
      if (text.trim()) return { kind: 'text', text };
      if (content?.latex?.trim()) return { kind: 'text', text: `$$\n${content.latex}\n$$` };
    } catch (error) {
      signal.throwIfAborted();
      warnings.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
    }
    return { kind: 'unknown' };
  };
  let completed = 2;
  const total = 4 + byRegion.size;
  for (const [region, regionBlocks] of byRegion) {
    if (signal.aborted) throw new DOMException('Conversión cancelada.', 'AbortError');
    report({
      stage: 'recognize',
      completed,
      total,
      message: `Reconociendo ${region === 'header' ? 'encabezado' : region === 'cue' ? 'claves' : region === 'summary' ? 'resumen' : region === 'notes' ? 'apuntes' : 'márgenes'}…`,
    });
    const recognized = await read(regionBlocks);
    const paragraphs = splitMarkdownBlocks(recognized.text ?? '');
    if (regionBlocks.length === 1 || recognized.kind === 'unknown') {
      for (const block of regionBlocks) result.set(block.id, recognized);
    } else if (paragraphs.length === regionBlocks.length) {
      regionBlocks.forEach((block, index) => {
        const text = paragraphs[index];
        result.set(block.id, { kind: /^\s*\[gráfico\]\s*$/im.test(text) ? 'graphic' : 'text', text });
      });
    } else if (regionBlocks.length <= 8) {
      for (const block of regionBlocks) {
        report({ stage: 'recognize', completed, total, message: `Revisando el bloque ${block.id}…` });
        result.set(block.id, await read([block]));
      }
    } else {
      warnings.push(`La región ${region} no coincide con los bloques detectados. Se conservó la transcripción sin asociarla a claves.`);
      const text = recognized.text?.replace(/^\s*\[gráfico\]\s*$/gim, '').trim();
      if (text) result.set(regionBlocks[0].id, { kind: 'graphic', text: `**Transcripción sin asociación (${region})**\n\n${text}` });
    }
    completed++;
  }

  const content = blocks.map((block): CornellBlockContent => {
    const recognized = result.get(block.id);
    const text = recognized?.text?.trim() ?? '';
    return {
      blockId: block.id,
      region: block.region,
      bounds: block.bounds,
      strokeIds: block.strokeIds,
      readingOrder: block.readingOrder,
      headingLevel: block.headingLevel,
      cueId: block.cueId ?? null,
      ambiguous: block.ambiguous,
      kind: recognized?.kind ?? 'unknown',
      text,
    };
  });
  return { blocks: content, warnings, engineId, simulated };
}
