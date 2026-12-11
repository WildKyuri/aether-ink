import { describe, expect, it, vi } from 'vitest';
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
import { renderPreview } from '../src/renderer/preview';
import type { Editor } from '../src/renderer/editor';
import { PageOcrEngine } from '../src/ocr/page-ocr-engine';
import type { OcrRequest, OcrResult } from '../src/shared/api';
import { equations, thermodynamics, thermodynamicsWrapped } from './fixtures/ocr-latex';
import { despeje, despejeAligned, heatNotes, heatNotesAligned, independentFormulas } from './fixtures/partial-procedures';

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

function fakeEngine(text: (regionId: string, snapshot: RecognitionSnapshot) => RegionRecognition['content']): RecognitionEngine {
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
        regions: regions.map((region) => ({ regionId: region.id, content: text(region.id, snapshot) })),
        warnings: [],
      };
    },
  };
}

const exporter: RegionAssetExporter = {
  export: (_snapshot, region) => `<svg data-region="${region.id}"/>`,
};

const guide = {
  mode: 'a4-cornell',
  visible: true,
  cornell: { header: 0.12, cue: 0.28, summary: 0.18, margin: 0.05 },
} as const;
const modelProperties = '---\ncssclasses: [daily]\naether_engine: ollama\n---\n';
const firstSteps = '$$3x+8=23$$\n\n$$3x=23-8$$';
const lastSteps = '$$3x=15$$\n\n$$x=\\frac{15}{3}$$\n\n$$x=5$$';

describe('conversion pipeline', () => {
  it.each([
    {
      scope: 'selection',
      ocr: `${despeje}\n\n${independentFormulas}`,
      expected: `${despejeAligned}\n\n${independentFormulas}`,
      inkBands: 10,
      gap: 100,
      blocks: 1,
      mathRows: 5,
    },
    {
      scope: 'selection',
      ocr: `${despeje}\n\n$$T_1=500-200$$\n$$T_1=300$$`,
      expected: `${despejeAligned}\n\n$$\n\\begin{aligned}\nT_1 &= 500-200 \\\\\nT_1 &= 300\n\\end{aligned}\n$$`,
      inkBands: 8,
      gap: 0,
      blocks: 2,
      mathRows: 7,
    },
    {
      scope: 'full',
      ocr: `${independentFormulas}\n\n${despeje}\n\n$$T_1=500-200$$\n$$T_1=300$$`,
      expected: `${independentFormulas}\n\n${despejeAligned}\n\n$$\n\\begin{aligned}\nT_1 &= 500-200 \\\\\nT_1 &= 300\n\\end{aligned}\n$$`,
      inkBands: 12,
      gap: 0,
      blocks: 2,
      mathRows: 7,
    },
  ] as const)('groups only local procedures in a mixed $scope conversion', async ({
    scope, ocr, expected, inkBands, gap, blocks, mathRows,
  }) => {
    const file = drawing(Array.from({ length: inkBands }, (_, row) =>
      pen(`band-${row}`, 350, 80 + row * 27 + (row >= 5 ? gap : 0))));
    const useCase = new ConvertBlackboardUseCase(exporter, fakeEngine(() => ({ kind: 'text', text: ocr })));
    const target = { getSourcePath: () => 'mixta.md', getFile: () => file, getScope: () => scope };
    const draft = await useCase.execute(
      target, { notePath: 'mixta.md', assetFolder: 'assets-test' }, new AbortController().signal,
    );

    expect(draft.regions).toHaveLength(1);
    expect(draft.markdown).toBe(`${expected}\n`);
    expect(draft.markdown.match(/\\begin\{aligned\}/g)).toHaveLength(blocks);
    expect(renderPreview(draft.markdown).match(/<mtr>/g)).toHaveLength(mathRows);
  });

  it('assembles a Cornell evaluation after descriptive text with one fewer ink band', async () => {
    const file = drawing([
      pen('cue', 100, 235),
      pen('prose', 350, 238), pen('step1', 350, 275), pen('step2', 350, 302),
    ], guide);
    const useCase = new ConvertBlackboardUseCase(exporter, fakeEngine((id) => ({
      kind: 'text', text: id === 'cornell-001' ? 'Ejemplo' : heatNotes,
    })));
    const target = { getSourcePath: () => 'cornell.md', getFile: () => file };
    const destination = { notePath: 'cornell.md', assetFolder: 'assets-test' };
    const signal = new AbortController().signal;
    const prefix = '---\ncssclasses:\n  - cornell-note\n---\n\n> [!cue] Ejemplo\n\n';
    const grouped = await useCase.execute(target, destination, signal);
    expect(grouped.markdown).toBe(`${prefix}${heatNotesAligned}\n`);
    expect(renderPreview(grouped.markdown).match(/<mtr>/g)).toHaveLength(2);
    const separate = await useCase.execute(target, destination, signal, undefined, { mathGrouping: 'separate' });
    expect(separate.markdown).toBe(`${prefix}${heatNotes}\n`);
  });

  it.each(['full', 'selection'] as const)('uses frozen ink geometry and honors Separate (%s)', async (scope) => {
    const file = drawing(Array.from({ length: 5 }, (_, row) => pen(`row-${row}`, 350, 100 + row * 27)));
    const input = `${firstSteps}\n\n${lastSteps}`;
    const useCase = new ConvertBlackboardUseCase(exporter, fakeEngine(() => ({ kind: 'text', text: input })));
    const target = { getSourcePath: () => 'nota.md', getFile: () => file, getScope: () => scope };
    const destination = { notePath: 'nota.md', assetFolder: 'assets-test' };
    const signal = new AbortController().signal;

    const grouped = await useCase.execute(target, destination, signal);
    expect(grouped.markdown).toContain('\\begin{aligned}\n3x+8 &= 23');
    expect(renderPreview(grouped.markdown).match(/<mtr>/g)).toHaveLength(5);

    const separate = await useCase.execute(target, destination, signal, undefined, { mathGrouping: 'separate' });
    expect(separate.markdown).toBe(`${input}\n`);
    expect(separate.snapshot.strokes).toEqual(grouped.snapshot.strokes);
  });

  it('does not trust OCR adjacency across columns or page regions', async () => {
    const destination = { notePath: 'nota.md', assetFolder: 'assets-test' };
    const signal = new AbortController().signal;
    const columns = drawing([
      pen('left-1', 100, 100), pen('left-2', 100, 155), pen('right-1', 400, 126), pen('right-2', 400, 182),
    ]);
    const equations = `${firstSteps}\n\n$$3x=15$$\n\n$$x=\\frac{15}{3}$$`;
    const useCase = new ConvertBlackboardUseCase(exporter, fakeEngine(() => ({ kind: 'text', text: equations })));
    const draft = await useCase.execute({ getSourcePath: () => 'columnas.md', getFile: () => columns }, destination, signal);
    expect(draft.regions).toHaveLength(1);
    expect(draft.markdown).toBe(`${equations}\n`);

    const tall = drawing([pen('top', 100, 100), pen('bottom', 100, 1600)]);
    const regions = new ConvertBlackboardUseCase(exporter, fakeEngine((id) => ({
      kind: 'text',
      text: id === 'page-001' ? '$$3x+8=23$$' : '$$3x=23-8$$',
    })));
    const split = await regions.execute({ getSourcePath: () => 'larga.md', getFile: () => tall }, destination, signal);
    expect(split.regions).toHaveLength(2);
    expect(split.markdown).toBe(`${firstSteps}\n`);
  });

  it('groups only within each Cornell notes block, preserving its cue and summary', async () => {
    const responses = new Map([
      ['cornell-001', 'Álgebra'],
      ['cornell-002', 'Primer ejercicio\n\nSegundo ejercicio'],
      ['cornell-003', firstSteps],
      ['cornell-005', lastSteps],
      ['cornell-006', '$Q = calor recibido$'],
    ]);
    const useCase = new ConvertBlackboardUseCase(exporter, fakeEngine((id, snapshot) => ({
      kind: 'text',
      text: id === 'cornell-003' && snapshot.strokes.length > 2
        ? `${firstSteps}\n\n${lastSteps}` : responses.get(id),
    })));
    const file = drawing([
      pen('header', 100, 80), pen('cue1', 100, 240), pen('cue2', 100, 420),
      pen('note1a', 360, 240), pen('note1b', 360, 267),
      pen('note2a', 360, 420), pen('note2b', 360, 447), pen('note2c', 360, 474),
      pen('summary', 360, 1040),
    ], guide);
    const draft = await useCase.execute(
      { getSourcePath: () => 'cornell.md', getFile: () => file },
      { notePath: 'cornell.md', assetFolder: 'assets-test' },
      new AbortController().signal,
    );
    expect(draft.markdown).toMatch(/^---\ncssclasses:\n  - cornell-note\n---/);
    expect(draft.markdown.match(/\\begin\{aligned\}/g)).toHaveLength(2);
    expect(draft.markdown).toContain('> [!cue] Primer ejercicio\n\n$$\n\\begin{aligned}\n3x+8');
    expect(draft.markdown).toContain('\\end{aligned}\n$$\n\n---\n\n> [!cue] Segundo ejercicio\n\n$$\n\\begin{aligned}\n3x &= 15');
    expect(draft.markdown).toContain('> [!summary] Resumen\n> $Q=$ calor recibido');
    expect(renderPreview(draft.markdown).match(/<mtr>/g)).toHaveLength(5);
  });

  it.each(['free', 'selection', 'cornell'] as const)(
    'assembles and renders the reported OCR formulas in %s',
    async (mode) => {
      const useCase = new ConvertBlackboardUseCase(exporter, fakeEngine(() => ({
        kind: 'text',
        text: `${thermodynamics.ocr}\n\n${equations.ocr}\n\nUsamos $Q=2$ en la fórmula.`,
      })));
      const draft = await useCase.execute(
        {
          getSourcePath: () => 'nota.md',
          getFile: () => drawing([pen('notes', 400, 250)], mode === 'free' ? undefined : guide),
          getScope: () => mode === 'selection' ? 'selection' : 'full',
        },
        { notePath: 'nota.md', assetFolder: 'assets-test' },
        new AbortController().signal,
      );
      const frontmatter = mode === 'cornell' ? '---\ncssclasses:\n  - cornell-note\n---\n\n' : '';
      expect(draft.markdown).toBe(`${frontmatter}${thermodynamics.markdown}\n\n${equations.markdown}\n\nUsamos $Q=2$ en la fórmula.\n`);

      const html = renderPreview(draft.markdown);
      expect(html.match(/<math[^>]*display="block"/g)).toHaveLength(4);
      expect(html).toContain('<mfrac>');
      expect(html).not.toMatch(/katex-error|cssclasses/);
      expect(html).toMatch(/<p>[^\n]+<annotation encoding="application\/x-tex">Q=<\/annotation>[^\n]+ calor recibido<\/p>/);
      expect(html).toMatch(/<p>[^\n]+<annotation encoding="application\/x-tex">W=<\/annotation>[^\n]+ Trabajo realizado por el sistema<\/p>/);
      expect(html).toMatch(/<p>Usamos [^\n]+<annotation encoding="application\/x-tex">Q=2<\/annotation>[^\n]+ en la fórmula\.<\/p>/);
    },
  );

  it.each(['free', 'selection', 'cornell'] as const)(
    'unwraps the new OCR fixture through the %s conversion', async (mode) => {
      const useCase = new ConvertBlackboardUseCase(exporter, fakeEngine(() => ({
        kind: 'text', text: thermodynamicsWrapped.ocr,
      })));
      const result = await useCase.execute({
        getSourcePath: () => 'nota.md',
        getFile: () => drawing([pen('notes', 400, 250)], mode === 'free' ? undefined : guide),
        getScope: () => mode === 'selection' ? 'selection' : 'full',
      }, { notePath: 'nota.md', assetFolder: 'assets-test' }, new AbortController().signal);
      const frontmatter = mode === 'cornell' ? '---\ncssclasses:\n  - cornell-note\n---\n\n' : '';
      expect(result.markdown).toBe(`${frontmatter}${thermodynamicsWrapped.markdown}\n`);
    },
  );

  it('rejects a late OCR response after cancelling its request ID', async () => {
    const controller = new AbortController();
    let requestId: string | undefined;
    const cancel = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('window', { aether: { ocr: {
      cancel,
      run: (request: OcrRequest): OcrResult => {
        requestId = request.requestId;
        controller.abort();
        return { markdown: 'Respuesta anterior', model: 'glm-ocr:q8_0', durationMs: 1 };
      },
    } } });

    try {
      const engine = new PageOcrEngine({
        render: async (snapshot) => ({
          data: new ArrayBuffer(1),
          width: 1,
          height: 1,
          contentBounds: snapshot.contentBounds,
        }),
      });
      await expect(new ConvertBlackboardUseCase(exporter, engine).execute(
        { getSourcePath: () => 'Origen.md', getFile: () => drawing([pen('a', 100, 100)]) },
        { notePath: 'Origen.md', assetFolder: 'assets' },
        controller.signal,
      )).rejects.toMatchObject({ name: 'AbortError' });
      expect(requestId).toBeTruthy();
      expect(cancel.mock.calls).toEqual([[requestId]]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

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

  it('keeps a selection from a Cornell sheet plain, including text beside a graphic', async () => {
    const file = drawing([pen('notes', 400, 250)], guide);
    const original = structuredClone(file);
    const useCase = new ConvertBlackboardUseCase(
      exporter,
      fakeEngine(() => ({
        kind: 'graphic',
        text: `${modelProperties}\nEnergía en J\n$$Q = calor recibido$$\n[gráfico]`,
      })),
    );
    const draft = await useCase.execute(
      { getSourcePath: () => 'nota.md', getFile: () => file, getScope: () => 'selection' },
      { notePath: 'nota.md', assetFolder: 'assets-test' },
      new AbortController().signal,
      undefined,
      { format: 'cornell' },
    );

    expect(draft.format).toBe('markdown');
    expect(draft.markdown).toBe(`Energía en J\n\n$Q=$ calor recibido\n\n![Trazos de ${draft.regions[0].id}](assets-test/${draft.assets[0].fileName})\n`);
    expect(file).toEqual(original);
    expect(draft.diagnostics).toMatchObject({ engineId: 'fake', strokeCount: 1 });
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

  it('uses only the Cornell class and retains the ordered cues, notes and summary', async () => {
    const responses = new Map([
      ['cornell-001', `${modelProperties}\n## Calor y energía`],
      ['cornell-002', `${modelProperties}\nDefinición\n\nCálculo`],
      ['cornell-003', `${modelProperties}\n$$\nQ = calor recibido\n$$\n\n$$\\boxed{5^2=20}$$`],
      ['cornell-006', 'Energía en J.'],
    ]);
    const useCase = new ConvertBlackboardUseCase(
      exporter,
      fakeEngine((id) => ({ kind: 'text', text: responses.get(id) })),
    );
    const draft = await useCase.execute(
      {
        getSourcePath: () => 'cornell.md',
        getFile: () => drawing([
          pen('title', 100, 80), pen('cue1', 100, 250), pen('note1', 400, 250),
          pen('cue2', 100, 400), pen('note2', 400, 400), pen('summary', 400, 1050),
        ], guide),
      },
      { notePath: 'cornell.md', assetFolder: 'assets-test' },
      new AbortController().signal,
    );

    expect(draft.format).toBe('cornell');
    expect(draft.markdown).toBe([
      '---\ncssclasses:\n  - cornell-note\n---',
      '> [!title] Calor y energía',
      '---',
      '> [!cue] Definición',
      '$Q=$ calor recibido',
      '---',
      '> [!cue] Cálculo',
      '$$\\boxed{5^2=20}$$',
      '> [!summary] Resumen\n> Energía en J.',
    ].join('\n\n') + '\n');
    expect(draft.plainMarkdown).not.toMatch(/cssclasses|aether_engine|\[!cue\]/);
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
