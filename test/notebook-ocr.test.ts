import { describe, expect, it } from 'vitest';
import type { BlackboardFile, Stroke } from '../src/core/entities';
import type { ConversionDraft, RecognitionRegion } from '../src/core/recognition';
import { convertNotebookPages, mergeNotebookPages } from '../src/renderer/notebook-ocr';

function stroke(id: string): Stroke {
  return {
    id, tool: 'pen', color: '#ffffff', size: 2, opacity: 1,
    points: [[0, 0, 0.5], [10, 10, 0.5]], hasPressure: true, timestamp: 1,
  };
}

function file(strokes: Stroke[]): BlackboardFile {
  return { version: 3, width: 800, height: 600, strokes, background: { color: 'transparent' } };
}

function draft(name: string, strokes: number, format: 'markdown' | 'cornell' = 'markdown'): ConversionDraft {
  return {
    destination: { notePath: `${name}.md`, assetFolder: `assets-${name}` },
    snapshot: {} as ConversionDraft['snapshot'],
    document: {} as ConversionDraft['document'],
    regions: { length: 1 } as unknown as RecognitionRegion[],
    markdown: `# ${name}`,
    assets: [],
    diagnostics: {
      strokeCount: strokes, regions: [], warnings: [], durationMs: 1,
      engineId: 'fake', simulated: true, fingerprint: name, regionCount: 1,
    },
    format,
  } as unknown as ConversionDraft;
}

describe('notebook OCR', () => {
  it('converts every page in order and aggregates counts', async () => {
    const pages = [{ id: 'a-page-1', name: 'Uno' }, { id: 'a-page-2', name: 'Dos' }];
    const seen: string[] = [];
    const result = await convertNotebookPages({
      pages,
      signal: new AbortController().signal,
      load: async (page) => file([stroke(page.id)]),
      convert: async (page, _file, _signal, report) => {
        seen.push(page.id);
        report('reconociendo');
        return draft(page.name, 1, page.id === 'a-page-2' ? 'cornell' : 'markdown');
      },
    });
    expect(seen).toEqual(['a-page-1', 'a-page-2']);
    expect(result.results.map((page) => page.name)).toEqual(['Uno', 'Dos']);
    expect(result.strokeCount).toBe(2);
    expect(result.regions).toBe(2);
    expect(result.incomplete).toBe(false);
    expect(result.results[1].format).toBe('cornell');
    expect(result.results[0].assetFolder).toBe('assets-Uno');
  });

  it('keeps the pages that already converted when one page fails', async () => {
    const result = await convertNotebookPages({
      pages: [
        { id: 'a-page-1', name: 'Uno' },
        { id: 'a-page-2', name: 'Dos' },
        { id: 'a-page-3', name: 'Tres' },
      ],
      signal: new AbortController().signal,
      load: async (page) => file([stroke(page.id)]),
      convert: async (page) => {
        if (page.id === 'a-page-2') throw new Error('modelo saturado');
        return draft(page.name, 1);
      },
    });
    expect(result.results.map((page) => page.name)).toEqual(['Uno', 'Tres']);
    expect(result.incomplete).toBe(true);
    expect(result.warnings.join(' ')).toMatch(/Dos.*modelo saturado/);
  });

  it('keeps an empty page for export without calling the model', async () => {
    const converted: string[] = [];
    const result = await convertNotebookPages({
      pages: [{ id: 'a-page-1', name: 'Vacía' }],
      signal: new AbortController().signal,
      load: async () => file([]),
      convert: async (page) => {
        converted.push(page.id);
        return draft(page.name, 0);
      },
    });
    expect(converted).toEqual([]);
    expect(result.results[0].markdown).toBe('*Página vacía.*');
    expect(result.incomplete).toBe(false);
    expect(result.warnings[0]).toMatch(/vacía/);
  });

  it('stops on abort and keeps only completed pages', async () => {
    const controller = new AbortController();
    const result = await convertNotebookPages({
      pages: [{ id: 'a-page-1', name: 'Uno' }, { id: 'a-page-2', name: 'Dos' }, { id: 'a-page-3', name: 'Tres' }],
      signal: controller.signal,
      load: async (page) => file([stroke(page.id)]),
      convert: async (page) => {
        if (page.name === 'Dos') controller.abort();
        return draft(page.name, 1);
      },
    });
    expect(result.cancelled).toBe(true);
    expect(result.results.map((page) => page.name)).toEqual(['Uno']);
  });

  it('merges page bodies without colliding asset files', () => {
    const page = (id: string, name: string, assetFolder: string, position: number) => ({
      id, name, assetFolder, position, format: 'cornell' as const,
      markdown: `---\ncssclasses: [cornell-note]\n---\n\n${name} ![Trazos](${assetFolder}/region-1.svg)`,
      assets: [{
        key: 'region-1', fileName: 'region-1.svg',
        mimeType: 'image/svg+xml' as const, data: `<svg data-page="${id}"/>`,
      }],
    });
    const merged = mergeNotebookPages([
      page('a-page-1', 'Uno', 'assets-uno', 0),
      page('a-page-2', 'Dos', 'assets-dos', 1),
    ], 'assets-cuaderno');
    expect(merged.body[0]).toContain('## Uno');
    expect(merged.body[0]).not.toContain('cssclasses');
    expect(merged.body[0]).toContain('assets-cuaderno/p1-region-1.svg');
    expect(merged.body[1]).toContain('assets-cuaderno/p2-region-1.svg');
    expect(merged.assets.map((asset) => asset.fileName)).toEqual(['p1-region-1.svg', 'p2-region-1.svg']);
  });
});
