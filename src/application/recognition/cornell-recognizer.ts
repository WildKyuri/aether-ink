import type {
  CornellBlock,
  CornellBlockContent,
  IntermediateDocument,
  ProgressReporter,
  RecognitionEngine,
  RecognitionSnapshot,
  Rect,
  RegionContent,
  SnapshotStroke,
} from '../../domain/recognition';
import { wholePageRegion } from './segmentation';

function union(bounds: readonly Rect[]): Rect {
  const left = Math.min(...bounds.map((entry) => entry.x));
  const top = Math.min(...bounds.map((entry) => entry.y));
  const right = Math.max(...bounds.map((entry) => entry.x + entry.width));
  const bottom = Math.max(...bounds.map((entry) => entry.y + entry.height));
  return { x: left, y: top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
}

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
  const blockBounds = union(blocks.map((block) => block.bounds));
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

function textFromDocument(recognized: IntermediateDocument): string {
  const content = recognized.regions[0]?.content;
  if (!content) return '';
  if (typeof content.text === 'string' && content.text.trim()) return content.text.trim();
  if (typeof content.latex === 'string' && content.latex.trim()) return content.latex.trim();
  return '';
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

function assignProportionally(blocks: readonly CornellBlock[], paragraphs: readonly string[]): string[] {
  if (blocks.length === 0) return [];
  return blocks.map((_, index) => {
    const start = Math.floor(index * paragraphs.length / blocks.length);
    const end = Math.floor((index + 1) * paragraphs.length / blocks.length);
    return paragraphs.slice(start, Math.max(start, end)).join('\n\n');
  });
}

async function recognizeOne(
  engine: RecognitionEngine,
  snapshot: RecognitionSnapshot,
  block: CornellBlock,
  signal: AbortSignal,
): Promise<string> {
  const subset = subsetSnapshot(snapshot, [block]);
  const regions = wholePageRegion(subset);
  if (regions.length === 0) return '';
  const recognized = await engine.recognize(subset, regions, signal);
  return textFromDocument(recognized);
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
    const subset = subsetSnapshot(snapshot, regionBlocks);
    const regions = wholePageRegion(subset);
    const recognized = await engine.recognize(subset, regions, signal);
    engineId = recognized.engineId;
    simulated ||= recognized.simulated;
    warnings.push(...recognized.warnings);
    const text = textFromDocument(recognized);
    let paragraphs = splitMarkdownBlocks(text);
    if (paragraphs.length !== regionBlocks.length) {
      if (regionBlocks.length <= 8) {
        paragraphs = [];
        for (const block of regionBlocks) {
          paragraphs.push(await recognizeOne(engine, snapshot, block, signal));
        }
        warnings.push(
          `La región ${region} se reconoció bloque por bloque para conservar la asociación.`,
        );
      } else {
        warnings.push(
          `La región ${region} devolvió ${paragraphs.length} bloques para ${regionBlocks.length} zonas; revisa el orden.`,
        );
        if (paragraphs.length === 0) paragraphs = [''];
      }
    }
    const texts = paragraphs.length === regionBlocks.length
      ? paragraphs
      : assignProportionally(regionBlocks, paragraphs);
    regionBlocks.forEach((block, index) => {
      const value = texts[index]?.trim() ?? '';
      result.set(block.id, value
        ? { kind: 'text', text: value }
        : { kind: 'unknown' });
    });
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
      kind: text ? 'text' : 'unknown',
      text,
    };
  });
  return { blocks: content, warnings, engineId, simulated };
}
