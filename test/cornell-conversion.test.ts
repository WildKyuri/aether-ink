import { beforeAll, describe, expect, it } from 'vitest';
import { webcrypto } from 'node:crypto';
import type { BlackboardFile, Stroke } from '../src/domain/entities';
import type {
  ConversionDestination,
  CornellBlockContent,
  CornellDocument,
  IntermediateDocument,
  RecognitionEngine,
  RecognitionRegion,
  RecognitionSnapshot,
  RegionAssetExporter,
} from '../src/domain/recognition';
import { buildCornellGeometry, classifyCornellRect } from '../src/domain/cornell-geometry';
import { createRecognitionSnapshot } from '../src/application/recognition/snapshot';
import { resolveConversionFormat } from '../src/application/recognition/cornell-format';
import { buildCornellBlocks } from '../src/application/recognition/cornell-blocks';
import {
  assembleCornellMarkdown,
  assemblePlainMarkdownFromCornell,
} from '../src/application/recognition/cornell-assembler';
import {
  ensureCornellClass,
  hasCornellClass,
} from '../src/application/recognition/cornell-frontmatter';
import { ConvertBlackboardUseCase } from '../src/application/recognition/convert-blackboard';

beforeAll(() => {
  if (!window.crypto?.subtle) {
    Object.defineProperty(window, 'crypto', { value: webcrypto, configurable: true });
  }
});

const guide = {
  mode: 'a4-cornell' as const,
  visible: true,
  cornell: { header: 0.12, cue: 0.28, summary: 0.18, margin: 0.05 },
};

function stroke(id: string, x: number, y: number): Stroke {
  return {
    id,
    tool: 'pen',
    color: '#000000',
    size: 4,
    opacity: 1,
    points: [[x, y, 0.5], [x + 30, y + 12, 0.5]],
    hasPressure: false,
    timestamp: 1,
  };
}

function drawing(strokes: Stroke[], visible = true): BlackboardFile {
  return {
    version: 3,
    width: 840,
    height: 1188,
    strokes,
    background: { color: 'transparent' },
    pageGuide: { ...guide, visible, cornell: { ...guide.cornell } },
  };
}

function content(
  blockId: string,
  region: CornellBlockContent['region'],
  text: string,
  readingOrder: number,
  cueId: string | null = null,
): CornellBlockContent {
  return {
    blockId,
    region,
    text,
    readingOrder,
    cueId,
    kind: 'text',
    bounds: { x: 0, y: readingOrder * 20, width: 100, height: 10 },
    strokeIds: [blockId],
  };
}

describe('Cornell geometry and format', () => {
  it('derives the same regions from a hidden Cornell guide', async () => {
    const snapshot = await createRecognitionSnapshot(
      'Blackboard/Cornell.blackboard',
      drawing([stroke('title', 100, 100)], false),
    );

    expect(snapshot.cornellGeometry).not.toBeNull();
    expect(resolveConversionFormat(snapshot, 'auto')).toBe('cornell');
    expect(snapshot.pageGuide?.visible).toBe(false);
  });

  it('falls back to Markdown when Cornell is requested without real geometry', async () => {
    const file = drawing([stroke('text', 100, 100)]);
    file.pageGuide = { ...guide, mode: 'free' };
    const snapshot = await createRecognitionSnapshot('Blackboard/Free.blackboard', file);

    expect(snapshot.cornellGeometry).toBeNull();
    expect(resolveConversionFormat(snapshot, 'cornell')).toBe('markdown');
  });

  it('classifies original document coordinates and reports divider crossings', () => {
    const geometry = buildCornellGeometry(guide)!;

    expect(classifyCornellRect(geometry, { x: 70, y: 300, width: 80, height: 20 }).region)
      .toBe('cue');
    expect(classifyCornellRect(geometry, { x: 400, y: 300, width: 80, height: 20 }).region)
      .toBe('notes');
    expect(classifyCornellRect(geometry, {
      x: geometry.cueDividerX - 20,
      y: 300,
      width: 40,
      height: 20,
    }).ambiguous).toBe(true);
  });

  it('keeps a vector selection strict while retaining page coordinates', async () => {
    const selected = drawing([
      stroke('cue', 90, 300),
      stroke('notes', 400, 300),
    ]);
    const snapshot = await createRecognitionSnapshot(
      'Blackboard/Cornell.blackboard',
      selected,
      'selection',
    );
    const blocks = buildCornellBlocks(snapshot, snapshot.cornellGeometry);

    expect(blocks.flatMap((block) => block.strokeIds).sort()).toEqual(['cue', 'notes']);
    expect(blocks.map((block) => block.region)).toEqual(['cue', 'notes']);
    expect(blocks.find((block) => block.region === 'notes')?.cueId)
      .toBe(blocks.find((block) => block.region === 'cue')?.id);
  });
});

describe('Cornell Markdown contract', () => {
  it('emits native callouts, heading styles and no empty regions', () => {
    const blocks: CornellBlockContent[] = [
      { ...content('title', 'header', 'Tema', 0), headingLevel: 3 },
      { ...content('cue', 'cue', 'Pregunta', 1), cueId: 'cue' },
      content('notes', 'notes', 'Desarrollo', 2, 'cue'),
      content('empty-summary', 'summary', '', 3),
      content('summary', 'summary', 'Síntesis', 4),
    ];
    const document: CornellDocument = { geometry: null, blocks, warnings: [] };
    const markdown = assembleCornellMarkdown(document);

    expect(markdown).toContain('> [!title] **Tema**');
    expect(markdown).toContain('> [!cue] Pregunta\n\nDesarrollo');
    expect(markdown).toContain('> [!summary] Resumen\n> Síntesis');
    expect(markdown.match(/\[!summary\]/g)).toHaveLength(1);
  });

  it('places associated development after its cue regardless of manual row order', () => {
    const blocks = [
      content('notes', 'notes', 'Desarrollo', 0, 'cue'),
      { ...content('cue', 'cue', 'Clave', 1), cueId: 'cue' },
    ];
    const markdown = assembleCornellMarkdown({ geometry: null, blocks, warnings: [] });

    expect(markdown.indexOf('[!cue]')).toBeLessThan(markdown.indexOf('Desarrollo'));
  });

  it('can render the same transcription as callout-free Markdown', () => {
    const blocks = [
      { ...content('cue', 'cue', 'Clave', 0), cueId: 'cue' },
      content('notes', 'notes', 'Desarrollo', 1, 'cue'),
    ];
    const markdown = assemblePlainMarkdownFromCornell({ geometry: null, blocks, warnings: [] });

    expect(markdown).toBe('Clave\n\nDesarrollo\n');
    expect(markdown).not.toContain('[!cue]');
  });
});

describe('Cornell front matter', () => {
  it('adds the class while preserving every existing property', () => {
    const source = '---\ntitle: Clase\naliases: [A, B]\ncssclasses: [daily, oceano]\n---\n\n# Texto\n';
    const updated = ensureCornellClass(source);

    expect(updated).toContain('title: Clase');
    expect(updated).toContain('aliases: [A, B]');
    expect(updated).toContain('cssclasses: [daily, oceano, cornell-note]');
    expect(updated).toContain('# Texto');
    expect(hasCornellClass(updated)).toBe(true);
  });

  it('does not alter a note that already has the class', () => {
    const source = '---\ncssclass: daily cornell-note\n---\nTexto';
    expect(ensureCornellClass(source)).toBe(source);
  });

  it('recognises an existing multiline cssclasses list', () => {
    const source = '---\ncssclasses:\n  - daily\n  - cornell-note\n---\nTexto';
    expect(hasCornellClass(source)).toBe(true);
    expect(ensureCornellClass(source)).toBe(source);
  });

  it('rejects malformed cssclasses instead of silently repairing it', () => {
    const source = '---\ncssclasses: [daily, oceano\n---\nTexto';
    expect(() => ensureCornellClass(source)).toThrow('Front matter inválido');
  });

  it('rejects invalid YAML outside cssclasses before adding the class', () => {
    const source = '---\ntitle: [sin-cierre\naliases: [Uno, Dos]\n---\nTexto';
    expect(() => ensureCornellClass(source)).toThrow('Front matter inválido');
  });
});

class CornellPageEngine implements RecognitionEngine {
  readonly id = 'cornell-page-engine';
  readonly inputMode = 'page' as const;

  async recognize(
    snapshot: RecognitionSnapshot,
    regions: readonly RecognitionRegion[],
  ): Promise<IntermediateDocument> {
    const id = snapshot.strokes[0]?.id ?? '';
    const text: Record<string, string> = {
      title: 'Termodinámica',
      cue: '¿Qué es presión?',
      notes: 'Fuerza por unidad de área.',
      summary: 'La presión relaciona fuerza y área.',
    };
    return {
      sourcePath: snapshot.sourcePath,
      sourceFingerprint: snapshot.fingerprint,
      engineId: this.id,
      simulated: false,
      regions: [{ regionId: regions[0].id, content: { kind: 'text', text: text[id] ?? id } }],
      warnings: [],
    };
  }
}

class SvgExporter implements RegionAssetExporter {
  export(_snapshot: RecognitionSnapshot, region: RecognitionRegion): string {
    return `<svg data-region="${region.id}"/>`;
  }
}

describe('structured Cornell pipeline', () => {
  it('recognises page regions separately and assembles deterministic Cornell Markdown', async () => {
    const file = drawing([
      stroke('title', 100, 90),
      stroke('cue', 90, 300),
      stroke('notes', 400, 300),
      stroke('summary', 100, 1050),
    ]);
    const useCase = new ConvertBlackboardUseCase(new SvgExporter(), new CornellPageEngine());
    const destination: ConversionDestination = {
      notePath: 'Clase.md',
      assetFolder: 'Clase-assets',
      mode: 'append',
    };
    const draft = await useCase.execute(
      { getSourcePath: () => 'Blackboard/Clase.blackboard', getFile: () => file },
      destination,
      new AbortController().signal,
      () => {},
      { format: 'auto' },
    );

    expect(draft.format).toBe('cornell');
    expect(draft.cornell?.blocks.map((block) => block.region))
      .toEqual(['header', 'cue', 'notes', 'summary']);
    expect(draft.markdown).toContain('> [!title] Termodinámica');
    expect(draft.markdown).toContain('> [!cue] ¿Qué es presión?\n\nFuerza por unidad de área.');
    expect(draft.markdown).toContain('> [!summary] Resumen');
    expect(draft.assets).toEqual([]);
  });
});
