import { describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDefaultFile, type BlackboardFile, type Stroke } from '../src/core/entities';
import type { ConversionDraft } from '../src/core/recognition';
import { exportSvg } from '../src/core/export-service';
import { Library } from '../src/main/library';
import { NotebookService } from '../src/main/notebook-service';
import { convertNotebookPages } from '../src/renderer/notebook-ocr';

function stroke(index: number): Stroke {
  return {
    id: `s-${index}`,
    tool: 'pen',
    color: '#ffffff',
    size: 2,
    opacity: 1,
    points: [[0, index % 500, 0.5], [10, (index % 500) + 4, 0.5], [20, (index % 500) + 8, 0.5]],
    hasPressure: true,
    timestamp: 1,
  };
}

function page(strokes: number): BlackboardFile {
  return { ...createDefaultFile(), strokes: Array.from({ length: strokes }, (_, index) => stroke(index)) };
}

async function withNotebook(run: (service: NotebookService, library: Library) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'aether-perf-'));
  try {
    const library = new Library(
      join(root, 'library', 'drawings'),
      join(root, 'library', 'trash'),
      join(root, 'library', 'index.json'),
      join(root, 'library', 'notebooks'),
    );
    await library.init();
    await run(new NotebookService(library), library);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe('notebook performance', () => {
  it('creates and reopens a 10 page / 3000 stroke notebook within budget', async () => {
    await withNotebook(async (notebooks, library) => {
      const notebook = await library.createNotebook('Rendimiento 10');
      const created = Date.now();
      for (let index = 0; index < 10; index++) {
        await notebooks.addPage(notebook.id, { file: page(300) });
      }
      const createMs = Date.now() - created;

      const reopened = Date.now();
      const opened = await notebooks.open(notebook.id);
      expect(opened.pages).toHaveLength(10);
      await Promise.all(opened.pages.map((entry) => notebooks.pageFile(notebook.id, entry.id)));
      const reopenMs = Date.now() - reopened;

      console.log(`[perf] 10 páginas/3000 trazos: crear ${createMs} ms, abrir ${reopenMs} ms`);
      expect(createMs).toBeLessThan(20_000);
      expect(reopenMs).toBeLessThan(10_000);
    });
  }, 60_000);

  it('creates and reopens a 30 page / 6000 stroke notebook within budget', async () => {
    await withNotebook(async (notebooks, library) => {
      const notebook = await library.createNotebook('Rendimiento 30');
      const created = Date.now();
      for (let index = 0; index < 30; index++) {
        await notebooks.addPage(notebook.id, { file: page(200) });
      }
      const createMs = Date.now() - created;

      const before = process.memoryUsage().heapUsed;
      const reopened = Date.now();
      const opened = await notebooks.open(notebook.id);
      expect(opened.pages).toHaveLength(30);
      const files = await Promise.all(opened.pages.map((entry) => notebooks.pageFile(notebook.id, entry.id)));
      expect(files.reduce((total, file) => total + file.file.strokes.length, 0)).toBe(6000);
      const reopenMs = Date.now() - reopened;
      const memoryMb = (process.memoryUsage().heapUsed - before) / 1024 / 1024;

      console.log(`[perf] 30 páginas/6000 trazos: crear ${createMs} ms, abrir ${reopenMs} ms, +${memoryMb.toFixed(1)} MB`);
      expect(createMs).toBeLessThan(30_000);
      expect(reopenMs).toBeLessThan(15_000);
      expect(memoryMb).toBeLessThan(512);
    });
  }, 90_000);

  it('builds 30 page thumbnails from their own files', async () => {
    await withNotebook(async (notebooks, library) => {
      const notebook = await library.createNotebook('Miniaturas');
      for (let index = 0; index < 30; index++) {
        await notebooks.addPage(notebook.id, { file: page(100) });
      }
      const opened = await notebooks.open(notebook.id);
      const started = Date.now();
      const thumbnails = await Promise.all(opened.pages.map(async (entry) => {
        const file = (await notebooks.pageFile(notebook.id, entry.id)).file;
        return exportSvg(file.strokes, { type: 'blank', color: 'transparent', grid: false, gridSize: 0 });
      }));
      const elapsed = Date.now() - started;
      expect(thumbnails.every((svg) => svg.startsWith('<svg') && svg.length > 100)).toBe(true);
      console.log(`[perf] 30 miniaturas: ${elapsed} ms`);
      expect(elapsed).toBeLessThan(10_000);
    });
  }, 60_000);

  it('feeds the notebook OCR queue one page at a time', async () => {
    const pages = Array.from({ length: 30 }, (_, index) => ({ id: `page-${index}`, name: `Página ${index + 1}` }));
    let concurrent = 0;
    let peak = 0;
    const result = await convertNotebookPages({
      pages,
      signal: new AbortController().signal,
      load: async () => page(10),
      convert: async (entry) => {
        concurrent++;
        peak = Math.max(peak, concurrent);
        await new Promise((resolve) => setTimeout(resolve, 1));
        concurrent--;
        return {
          destination: { notePath: `${entry.name}.md`, assetFolder: 'assets' },
          markdown: `# ${entry.name}`,
          assets: [],
          regions: [],
          diagnostics: { strokeCount: 10, regionCount: 0, regions: [], warnings: [], durationMs: 1, engineId: 'fake', simulated: true, fingerprint: entry.id },
        } as unknown as ConversionDraft;
      },
    });
    expect(result.results).toHaveLength(30);
    expect(peak).toBe(1);
  }, 30_000);
});
