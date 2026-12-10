import { describe, expect, it } from 'vitest';
import type { BlackboardFile, Stroke } from '../src/core/entities';
import type {
  IntermediateDocument,
  RecognitionEngine,
  RecognitionRegion,
  RecognitionSnapshot,
  RegionAssetExporter,
  RegionRecognition,
} from '../src/core/recognition';
import { ConvertBlackboardUseCase } from '../src/core/recognition/convert-blackboard';
import { createRecognitionSnapshot } from '../src/core/recognition/snapshot';
import { pageOcrRegions } from '../src/core/recognition/segmentation';
import { placeRegionGraphic } from '../src/core/recognition/markdown-assembler';
import { createConversionTarget } from '../src/renderer/conversion';
import type { Editor } from '../src/renderer/editor';

function pen(id: string, x: number, y: number): Stroke {
  return {
    id,
    tool: 'pen',
    color: '#ffffff',
    size: 4,
    opacity: 1,
    points: [[x, y, 0.5], [x + 40, y + 10, 0.5]],
    hasPressure: true,
    timestamp: 1,
  };
}

function drawing(strokes: Stroke[], guide?: BlackboardFile['pageGuide']): BlackboardFile {
  return { version: 3, width: 840, height: 1188, strokes, background: { color: 'transparent' }, pageGuide: guide };
}

function fakeEngine(text: (regionId: string) => RegionRecognition['content']): RecognitionEngine {
  return {
    id: 'fake',
    inputMode: 'page',
    async recognize(
      snapshot: RecognitionSnapshot,
      regions: readonly RecognitionRegion[],
    ): Promise<IntermediateDocument> {
      return {
        sourcePath: snapshot.sourcePath,
        sourceFingerprint: snapshot.fingerprint,
        engineId: 'fake',
        simulated: true,
        regions: regions.map((region) => ({ regionId: region.id, content: text(region.id) })),
        warnings: [],
      };
    },
  };
}

const exporter: RegionAssetExporter = {
  export: (_snapshot, region) => `<svg data-region="${region.id}"/>`,
};

describe('conversion pipeline', () => {
  it('assembles plain Markdown and keeps LaTeX from the engine', async () => {
    const useCase = new ConvertBlackboardUseCase(
      exporter,
      fakeEngine(() => ({ kind: 'math', latex: 'x^2 + y^2 = z^2' })),
    );
    const draft = await useCase.execute(
      { getSourcePath: () => 'nota.md', getFile: () => drawing([pen('a', 100, 100)]) },
      { notePath: 'nota.md', assetFolder: 'assets-test' },
      new AbortController().signal,
    );

    expect(draft.format).toBe('markdown');
    expect(draft.markdown).toContain('x^2 + y^2 = z^2');
    expect(draft.markdown).not.toContain('aether_');
    expect(draft.markdown.startsWith('---')).toBe(false);
    expect(draft.assets).toHaveLength(0);
  });

  it('drops frontmatter injected by the model into free Markdown', async () => {
    const useCase = new ConvertBlackboardUseCase(
      exporter,
      fakeEngine(() => ({ kind: 'text', text: '---\ncssclasses: [evil]\n---\n\nHola' })),
    );
    const draft = await useCase.execute(
      { getSourcePath: () => 'nota.md', getFile: () => drawing([pen('a', 100, 100)]) },
      { notePath: 'nota.md', assetFolder: 'assets-test' },
      new AbortController().signal,
    );

    expect(draft.markdown).toBe('Hola\n');
  });

  it('exports an SVG only for regions the engine classifies as graphic', async () => {
    const useCase = new ConvertBlackboardUseCase(
      exporter,
      fakeEngine(() => ({ kind: 'graphic' as const })),
    );
    // Two separated strokes: segmentation yields one region, so force the graphic kind for it.
    const draft = await useCase.execute(
      { getSourcePath: () => 'nota.md', getFile: () => drawing([pen('a', 100, 100)]) },
      { notePath: 'nota.md', assetFolder: 'assets-test' },
      new AbortController().signal,
    );

    expect(draft.assets.length).toBe(1);
    expect(draft.assets[0].fileName.endsWith('.svg')).toBe(true);
    expect(draft.assets[0].data).toContain('<svg');
  });

  it('uses Cornell structure when the page guide has Cornell geometry', async () => {
    const useCase = new ConvertBlackboardUseCase(
      exporter,
      fakeEngine(() => ({ kind: 'text', text: '## Encabezado de prueba' })),
    );
    const draft = await useCase.execute(
      {
        getSourcePath: () => 'cornell.md',
        getFile: () => drawing([pen('a', 100, 40)], {
          mode: 'a4-cornell',
          visible: true,
          cornell: { header: 0.12, cue: 0.28, summary: 0.18, margin: 0.05 },
        }),
      },
      { notePath: 'cornell.md', assetFolder: 'assets-test' },
      new AbortController().signal,
    );

    expect(draft.format).toBe('cornell');
    expect(draft.markdown).toContain('cssclasses:');
    expect(draft.markdown).not.toContain('aether_');
    expect(draft.markdown).toContain('> [!title] Encabezado de prueba');
    expect(draft.markdown).not.toContain('## Encabezado');
  });
});

describe('conversion target', () => {
  function fakeEditor(file: BlackboardFile, selected: Set<string>): Editor {
    return {
      buildFile: () => file,
      selection: {
        getSelectedIds: () => new Set(selected),
        snapshotSelectedStrokes: () => file.strokes.filter((stroke) => selected.has(stroke.id)),
      },
    } as unknown as Editor;
  }

  it('freezes the page at click time so later edits never reach the conversion', () => {
    const file = drawing([pen('a', 100, 100)]);
    const editor = fakeEditor(file, new Set());
    const target = createConversionTarget({ documentId: 'doc', documentName: 'Nota', editor, scope: 'full' });
    file.strokes.push(pen('b', 200, 200));
    file.strokes[0].points[0][0] = 999;
    const captured = target.getFile();
    expect(captured.strokes.map((stroke) => stroke.id)).toEqual(['a']);
    expect(captured.strokes[0].points[0][0]).toBe(100);
  });

  it('keeps only the selected group and its own bounds', () => {
    const file = drawing([pen('a', 100, 100), pen('b', 400, 400)]);
    const editor = fakeEditor(file, new Set(['b']));
    const target = createConversionTarget({ documentId: 'doc', documentName: 'Nota', editor, scope: 'selection' });
    file.strokes.push(pen('c', 700, 700));
    expect(target.getScope?.()).toBe('selection');
    expect(target.getSelectionFile!()!.strokes.map((stroke) => stroke.id)).toEqual(['b']);
    expect(target.getFile().strokes.map((stroke) => stroke.id)).toEqual(['b']);
  });

  it('reports the source note name for the draft', () => {
    const editor = fakeEditor(drawing([pen('a', 100, 100)]), new Set());
    const target = createConversionTarget({ documentId: 'doc', documentName: 'Clase 3', editor, scope: 'full' });
    expect(target.getSourcePath()).toBe('Clase 3.md');
  });
});

describe('long page and graphic placement', () => {
  it('splits a tall page without losing or duplicating strokes', async () => {
    const strokes = [pen('a', 100, 100), pen('b', 100, 1500), pen('c', 100, 2900)];
    const snapshot = await createRecognitionSnapshot('nota.md', drawing(strokes));
    const regions = pageOcrRegions(snapshot);
    expect(regions.length).toBeGreaterThan(1);
    const ids = regions.flatMap((region) => region.strokeIds);
    expect(ids).toHaveLength(strokes.length);
    expect(new Set(ids)).toEqual(new Set(['a', 'b', 'c']));
  });

  it('keeps surrounding text and drops the [gráfico] marker', () => {
    expect(placeRegionGraphic('[gráfico]', '![SVG](a.svg)')).toBe('![SVG](a.svg)');
    expect(placeRegionGraphic('texto\n[gráfico]\nmás', '![SVG](a.svg)')).toContain('texto');
    expect(placeRegionGraphic('texto\n[gráfico]\nmás', '![SVG](a.svg)')).not.toContain('[gráfico]');
  });
});
