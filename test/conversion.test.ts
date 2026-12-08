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
    expect(draft.markdown).toContain('aether_engine: "fake"');
    expect(draft.assets).toHaveLength(0);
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
    expect(draft.markdown).toContain('Encabezado de prueba');
  });
});
