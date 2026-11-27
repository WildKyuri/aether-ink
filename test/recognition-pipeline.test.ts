import { beforeAll, describe, expect, it } from 'vitest';
import { webcrypto } from 'node:crypto';
import type { BlackboardFile, Stroke } from '../src/domain/entities';
import type {
  ConversionDestination,
  ConversionTarget,
  IntermediateDocument,
  RecognitionEngine,
  RecognitionRegion,
  RecognitionSnapshot,
  RegionAssetExporter,
} from '../src/domain/recognition';
import { createRecognitionSnapshot } from '../src/application/recognition/snapshot';
import { segmentSnapshot } from '../src/application/recognition/segmentation';
import { DeterministicMockEngine } from '../src/application/recognition/mock-engine';
import { ConvertBlackboardUseCase } from '../src/application/recognition/convert-blackboard';
import { renderConversion, initialClassification } from '../src/application/recognition/render-conversion';
import { moveSelected, scaleSelected } from '../src/domain/selection-geometry';
import { captureConversionTarget } from '../src/application/recognition/capture-conversion-target';

beforeAll(() => {
  if (!window.crypto?.subtle) Object.defineProperty(window, 'crypto', { value: webcrypto, configurable: true });
});

function stroke(id: string, x: number, y: number, points?: Array<[number, number, number]>): Stroke {
  return {
    id,
    tool: 'pen',
    color: '#ffffff',
    size: 4,
    opacity: 1,
    points: points ?? [[x, y, 0.5], [x + 20, y + 10, 0.5]],
    hasPressure: false,
    timestamp: 100,
  };
}

function file(strokes: Stroke[] = []): BlackboardFile {
  return { version: 3, width: 800, height: 600, strokes, background: { color: 'transparent' } };
}

class FakeRegionExporter implements RegionAssetExporter {
  export(_snapshot: RecognitionSnapshot, region: { id: string }): string {
    return `<svg data-region="${region.id}"></svg>`;
  }
}

class FakePageEngine implements RecognitionEngine {
  readonly id = 'page-engine';
  readonly inputMode = 'page' as const;
  seenRegions: readonly RecognitionRegion[] = [];

  async recognize(
    snapshot: RecognitionSnapshot,
    regions: readonly RecognitionRegion[],
  ): Promise<IntermediateDocument> {
    this.seenRegions = regions;
    return {
      sourcePath: snapshot.sourcePath,
      sourceFingerprint: snapshot.fingerprint,
      engineId: this.id,
      simulated: false,
      regions: [{ regionId: regions[0].id, content: { kind: 'text', text: 'Texto\n\n$$x^2$$' } }],
      warnings: [],
    };
  }
}

const destination: ConversionDestination = {
  notePath: 'Blackboard/example - convertido.md',
  assetFolder: 'Blackboard/example - convertido-assets',
};

function pipeline(exporter: RegionAssetExporter = new FakeRegionExporter()) {
  return new ConvertBlackboardUseCase(exporter, new DeterministicMockEngine());
}

function target(drawing: BlackboardFile): ConversionTarget {
  return { getSourcePath: () => 'Blackboard/example.blackboard', getFile: () => drawing };
}

describe('recognition snapshot', () => {
  it('captures a deeply immutable selection independently of the live board', () => {
    const drawing = file([stroke('selected', 10, 20), stroke('outside', 400, 400)]);
    drawing.pageGuide = {
      mode: 'a4-cornell',
      visible: true,
      cornell: { header: 0.12, cue: 0.28, summary: 0.18, margin: 0.05 },
    };
    const liveTarget: ConversionTarget = {
      getSourcePath: () => 'Blackboard/example.blackboard',
      getFile: () => drawing,
      getSelectionFile: () => ({ ...drawing, strokes: [drawing.strokes[0]] }),
    };
    const captured = captureConversionTarget(liveTarget, 'selection');
    drawing.strokes[0].points[0][0] = 999;
    drawing.pageGuide.cornell.header = 0.5;

    expect(captured?.getFile().strokes.map((item) => item.id)).toEqual(['selected']);
    expect(captured?.getFile().strokes[0].points[0][0]).toBe(10);
    expect(captured?.getFile().pageGuide?.cornell.header).toBe(0.12);
    expect(Object.isFrozen(captured?.getFile())).toBe(true);
    expect(Object.isFrozen(captured?.getFile().strokes[0].points[0])).toBe(true);
  });

  it('rejects an empty vector selection without falling back to the full board', () => {
    const drawing = file([stroke('outside', 400, 400)]);
    const captured = captureConversionTarget({
      getSourcePath: () => 'Blackboard/example.blackboard',
      getFile: () => drawing,
      getSelectionFile: () => ({ ...drawing, strokes: [] }),
    }, 'selection');

    expect(captured).toBeNull();
  });

  it('keeps repeated-selection fingerprints stable when the live viewport size changes', async () => {
    const selected = stroke('selected', 10, 20);
    const firstFile = file([selected]);
    const secondFile = { ...file([selected]), width: 2400, height: 1800 };
    const firstTarget = captureConversionTarget({
      getSourcePath: () => 'Blackboard/example.blackboard',
      getFile: () => firstFile,
      getSelectionFile: () => firstFile,
    }, 'selection')!;
    const secondTarget = captureConversionTarget({
      getSourcePath: () => 'Blackboard/example.blackboard',
      getFile: () => secondFile,
      getSelectionFile: () => secondFile,
    }, 'selection')!;

    const first = await createRecognitionSnapshot(firstTarget.getSourcePath(), firstTarget.getFile());
    const second = await createRecognitionSnapshot(secondTarget.getSourcePath(), secondTarget.getFile());
    expect(second.fingerprint).toBe(first.fingerprint);
  });

  it('is deeply immutable and preserves every stroke property', async () => {
    const drawing = file([stroke('a', 10, 20)]);
    const snapshot = await createRecognitionSnapshot('Blackboard/example.blackboard', drawing);

    expect(snapshot.strokes[0]).toMatchObject({ id: 'a', color: '#ffffff', size: 4, opacity: 1, timestamp: 100 });
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.strokes[0].points[0])).toBe(true);
    drawing.strokes[0].points[0][0] = 999;
    expect(snapshot.strokes[0].points[0][0]).toBe(10);
  });

  it('produces the same fingerprint for repeated identical content', async () => {
    const drawing = file([stroke('a', 10, 20)]);
    const first = await createRecognitionSnapshot('Blackboard/example.blackboard', drawing);
    const second = await createRecognitionSnapshot('Blackboard/example.blackboard', JSON.parse(JSON.stringify(drawing)));
    expect(first.fingerprint).toBe(second.fingerprint);
    expect(first.fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it('keeps the content fingerprint stable when only the source path changes', async () => {
    const drawing = file([stroke('a', 10, 20)]);
    const first = await createRecognitionSnapshot('Blackboard/old.blackboard', drawing);
    const renamed = await createRecognitionSnapshot('Archive/new.blackboard', drawing);
    expect(renamed.fingerprint).toBe(first.fingerprint);
  });

  it('excludes page guides from OCR geometry and fingerprints', async () => {
    const drawing = file([stroke('a', -50, 900)]);
    const plain = await createRecognitionSnapshot('Blackboard/example.blackboard', drawing);
    drawing.pageGuide = {
      mode: 'a4-cornell',
      visible: true,
      cornell: { header: 0.12, cue: 0.28, summary: 0.18, margin: 0.05 },
    };
    const guided = await createRecognitionSnapshot('Blackboard/example.blackboard', drawing);

    expect(guided.contentBounds).toEqual(plain.contentBounds);
    expect(guided.fingerprint).toBe(plain.fingerprint);
    expect(guided.strokes).toEqual(plain.strokes);
  });

  it('sends moved and proportionally scaled vector geometry to OCR without raster loss', async () => {
    const original = [stroke('a', 10, 20, [[10, 20, 0.25], [30, 40, 0.8]])];
    const moved = moveSelected(original, new Set(['a']), 100, -10);
    const transformed = scaleSelected(moved, new Set(['a']), { x: 110, y: 10 }, 2);
    const snapshot = await createRecognitionSnapshot(
      'Blackboard/transformed.blackboard',
      file(transformed),
    );

    expect(snapshot.strokes[0].points).toEqual([[110, 10, 0.25], [150, 50, 0.8]]);
    expect(snapshot.strokes[0].size).toBe(8);
    expect(snapshot.strokes[0].hasPressure).toBe(false);
    expect(snapshot.contentBounds).toEqual({ x: 106, y: 6, width: 48, height: 48 });
  });

  it('renders transformed groups as their original strokes and keeps grouping out of OCR payloads', async () => {
    const grouped = [
      { ...stroke('a', 0, 0), groupId: 'math-block' },
      { ...stroke('b', 40, 20), groupId: 'math-block' },
    ];
    const ids = new Set(['a', 'b']);
    const transformed = scaleSelected(
      moveSelected(grouped, ids, 30, 50),
      ids,
      { x: 30, y: 50 },
      1.5,
    );
    const groupedSnapshot = await createRecognitionSnapshot(
      'Blackboard/grouped.blackboard',
      file(transformed),
    );
    const ungroupedSnapshot = await createRecognitionSnapshot(
      'Blackboard/grouped.blackboard',
      file(transformed.map((item) => {
        const copy = { ...item };
        delete copy.groupId;
        return copy;
      })),
    );

    expect(groupedSnapshot.strokes.map((item) => item.points)).toEqual([
      [[30, 50, 0.5], [60, 65, 0.5]],
      [[90, 80, 0.5], [120, 95, 0.5]],
    ]);
    expect(groupedSnapshot.fingerprint).toBe(ungroupedSnapshot.fingerprint);
    expect(groupedSnapshot.strokes.every((item) => !('groupId' in item))).toBe(true);
  });

  it('reads the target path lazily, after Obsidian has assigned the view file', async () => {
    let path = '';
    const drawing = file([stroke('a', 0, 0)]);
    const lazy: ConversionTarget = { getSourcePath: () => path, getFile: () => drawing };
    path = 'Blackboard/opened-later.blackboard';
    const draft = await pipeline().execute(lazy, destination, new AbortController().signal);
    expect(draft.snapshot.sourcePath).toBe('Blackboard/opened-later.blackboard');
  });
});

describe('deterministic conversion pipeline', () => {
  it('rejects an empty board before invoking recognition', async () => {
    await expect(
      pipeline().execute(target(file()), destination, new AbortController().signal),
    ).rejects.toThrow('no contiene trazos');
  });

  it('exports handwritten-text regions as Markdown only', async () => {
    const draft = await pipeline().execute(target(file([stroke('word', 10, 10)])), destination, new AbortController().signal);
    expect(draft.markdown).toContain('Texto de muestra de la región 1.');
    expect(draft.markdown).not.toContain('.svg');
    expect(draft.assets).toEqual([]);
  });

  it('exports equations as LaTeX only and never duplicates them as images', async () => {
    const drawing = file([stroke('formula-a', 10, 10), stroke('formula-b', 300, 10)]);
    const draft = await pipeline().execute(target(drawing), destination, new AbortController().signal);
    expect(draft.markdown).toContain('$$\nx_{2}^{2} + y_{2}^{2} = r^{2}\n$$');
    expect(draft.markdown).not.toContain('.svg');
    expect(draft.document.simulated).toBe(true);
  });

  it('segments multiple regions in stable reading order and exports only the pending one', async () => {
    const drawing = file([
      stroke('b', 300, 200),
      stroke('a', 10, 10),
      stroke('c', 10, 400),
      stroke('d', 300, 400),
    ]);
    const snapshot = await createRecognitionSnapshot('Blackboard/example.blackboard', drawing);
    const regions = segmentSnapshot(snapshot);
    expect(regions.map((region) => region.strokeIds[0])).toEqual(['a', 'b', 'c', 'd']);

    const draft = await pipeline().execute(target(drawing), destination, new AbortController().signal);
    expect(draft.assets.map((asset) => asset.fileName)).toEqual(['region-004.svg']);
    expect(draft.markdown).toContain('| Elemento | Cantidad |');
    expect(draft.markdown).toContain('> [!question] Región pendiente de reconocimiento');
    expect(draft.markdown).toContain('![[Blackboard/example - convertido-assets/region-004.svg]]');
    expect(draft.diagnostics.regions.map((region) => region.kind)).toEqual(['text', 'math', 'table', 'unknown']);
  });

  it('uses only surviving stroke fragments after erasing', async () => {
    const drawing = file([stroke('line~0', 10, 10), stroke('line~1', 200, 10)]);
    const draft = await pipeline().execute(target(drawing), destination, new AbortController().signal);
    expect(draft.snapshot.strokes.map((item) => item.id)).toEqual(['line~0', 'line~1']);
    expect(draft.snapshot.strokes.some((item) => item.id === 'line')).toBe(false);
  });

  it('repeats identical content with identical fingerprint and Markdown', async () => {
    const drawing = file([stroke('same', 10, 10)]);
    const first = await pipeline().execute(target(drawing), destination, new AbortController().signal);
    const second = await pipeline().execute(target(drawing), destination, new AbortController().signal);
    expect(second.snapshot.fingerprint).toBe(first.snapshot.fingerprint);
    expect(second.markdown).toBe(first.markdown);
  });

  it('cancels between pipeline stages', async () => {
    const controller = new AbortController();
    const promise = pipeline().execute(target(file([stroke('a', 0, 0)])), destination, controller.signal, (progress) => {
      if (progress.stage === 'segment') controller.abort();
    });
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('reports an export failure and does not continue', async () => {
    const exporter: RegionAssetExporter = {
      export: () => { throw new Error('forced SVG failure'); },
    };
    const drawing = file([
      stroke('a', 10, 10), stroke('b', 300, 10), stroke('c', 10, 400), stroke('d', 300, 400),
    ]);
    await expect(
      pipeline(exporter).execute(target(drawing), destination, new AbortController().signal),
    ).rejects.toThrow('forced SVG failure');
  });

  it('leaves the source Blackboard file byte-for-byte equivalent', async () => {
    const drawing = file([stroke('original', 10, 10)]);
    const before = JSON.stringify(drawing);
    await pipeline().execute(target(drawing), destination, new AbortController().signal);
    expect(JSON.stringify(drawing)).toBe(before);
  });
});

describe('page OCR pipeline', () => {
  it('sends only selected strokes to page OCR even when unselected geometry is inside its bounds', async () => {
    const pageEngine = new FakePageEngine();
    const useCase = new ConvertBlackboardUseCase(new FakeRegionExporter(), pageEngine);
    const drawing = file([
      stroke('selected-left', 10, 10),
      stroke('unselected-middle', 50, 20),
      stroke('selected-right', 100, 30),
    ]);
    const captured = captureConversionTarget({
      getSourcePath: () => 'Blackboard/selection.blackboard',
      getFile: () => drawing,
      getSelectionFile: () => ({
        ...drawing,
        strokes: [drawing.strokes[0], drawing.strokes[2]],
      }),
    }, 'selection')!;

    const draft = await useCase.execute(captured, destination, new AbortController().signal);

    expect(draft.snapshot.strokes.map((item) => item.id)).toEqual(['selected-left', 'selected-right']);
    expect(pageEngine.seenRegions[0].strokeIds).toEqual(['selected-left', 'selected-right']);
    expect(draft.snapshot.strokes.some((item) => item.id === 'unselected-middle')).toBe(false);
  });

  it('cancels selected OCR without touching either selected or unselected vectors', async () => {
    const drawing = file([stroke('selected', 10, 10), stroke('outside', 200, 200)]);
    const before = JSON.stringify(drawing);
    const captured = captureConversionTarget({
      getSourcePath: () => 'Blackboard/selection.blackboard',
      getFile: () => drawing,
      getSelectionFile: () => ({ ...drawing, strokes: [drawing.strokes[0]] }),
    }, 'selection')!;
    const controller = new AbortController();
    const conversion = pipeline().execute(captured, destination, controller.signal, (progress) => {
      if (progress.stage === 'segment') controller.abort();
    });

    await expect(conversion).rejects.toMatchObject({ name: 'AbortError' });
    expect(JSON.stringify(drawing)).toBe(before);
  });

  it('uses one stable idempotency key for repeated conversion of the same selection', async () => {
    const drawing = file([stroke('selected', 10, 10), stroke('outside', 200, 200)]);
    const makeTarget = () => captureConversionTarget({
      getSourcePath: () => 'Blackboard/selection.blackboard',
      getFile: () => drawing,
      getSelectionFile: () => ({ ...drawing, strokes: [drawing.strokes[0]] }),
    }, 'selection')!;
    const append = { ...destination, mode: 'append' as const };

    const first = await pipeline().execute(makeTarget(), append, new AbortController().signal);
    const second = await pipeline().execute(makeTarget(), append, new AbortController().signal);

    expect(second.destination.idempotencyKey).toBe(first.destination.idempotencyKey);
    expect(second.markdown).toBe(first.markdown);
  });

  it('renders the whole surface as one page and prepares insertion without frontmatter', async () => {
    const pageEngine = new FakePageEngine();
    const useCase = new ConvertBlackboardUseCase(new FakeRegionExporter(), pageEngine);
    const drawing = file([stroke('far-a', 10, 10), stroke('far-b', 700, 500)]);
    const insertion: ConversionDestination = {
      notePath: 'Clases/Nota.md',
      assetFolder: 'Clases/Nota OCR-assets',
      mode: 'append',
    };

    const draft = await useCase.execute(target(drawing), insertion, new AbortController().signal);

    expect(pageEngine.seenRegions).toHaveLength(1);
    expect(pageEngine.seenRegions[0].strokeIds).toEqual(['far-a', 'far-b']);
    expect(draft.markdown).toBe('Texto\n\n$$x^2$$\n');
    expect(draft.markdown).not.toContain('caelestia_source');
    expect(draft.destination.idempotencyKey).toBe(draft.snapshot.fingerprint);
    expect(draft.assets).toEqual([]);
  });
});

describe('classification corrections', () => {
  it('turns a text region into an SVG embed when the user overrides it', async () => {
    const draft = await pipeline().execute(target(file([stroke('word', 10, 10)])), destination, new AbortController().signal);
    const rendered = renderConversion(
      draft,
      new Map([['region-001', 'graphic']]),
      new FakeRegionExporter(),
    );

    expect(rendered.assets.map((asset) => asset.fileName)).toEqual(['region-001.svg']);
    expect(rendered.markdown).toContain('![[Blackboard/example - convertido-assets/region-001.svg|');
    expect(rendered.markdown).not.toContain('Texto de muestra');
  });

  it('drops the SVG when a pending region is corrected to text without a transcription', async () => {
    const drawing = file([
      stroke('a', 10, 10), stroke('b', 300, 10), stroke('c', 10, 400), stroke('d', 300, 400),
    ]);
    const draft = await pipeline().execute(target(drawing), destination, new AbortController().signal);
    const kinds = initialClassification(draft.document);
    kinds.set('region-004', 'text');
    const rendered = renderConversion(draft, kinds, new FakeRegionExporter());

    expect(rendered.assets).toEqual([]);
    expect(rendered.markdown).toContain('Región pendiente de reconocimiento');
  });
});
