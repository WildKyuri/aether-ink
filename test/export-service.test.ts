import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportBundle, exportMarkdown, exportVector, exportVectorRequest } from '../src/main/export-service';
import { createDefaultFile } from '../src/core/entities';
import { exportSvg } from '../src/core/export-service';
import { moveSelected, scaleSelected } from '../src/core/selection-geometry';
import type { MarkdownExportRequest } from '../src/shared/api';
import { svgDrawing } from './fixtures/svg-drawing';

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0,0 L10,10" fill="#ffffff" opacity="1"/></svg>';

function request(overrides: Partial<MarkdownExportRequest> = {}): MarkdownExportRequest {
  return {
    documentName: 'Distribuciones',
    markdown: '![Trazos](assets/region-1.svg)',
    assetFolder: 'assets',
    assets: [{ fileName: 'region-1.svg', mimeType: 'image/svg+xml', data: SVG }],
    ...overrides,
  };
}

async function folder(): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), 'aether-export-')));
}

describe('markdown export', () => {
  it('preserves a selected folder ending in a literal space and exposes write errors', async () => {
    const dir = await folder();
    try {
      const target = `${dir} `;
      await expect(exportMarkdown(request({ folder: target }), dir)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await readdir(dir)).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('exports SVG vectors with distinct names using the same no-overwrite path', async () => {
    const dir = await folder();
    try {
      const file = createDefaultFile();
      await expect(exportVector('Página', file, dir)).rejects.toThrow(/trazos/);
      file.strokes.push({
        id: 's', points: [[20, 30, 0.5], [50, 60, 0.7]], tool: 'pen',
        color: '#123456', size: 2, opacity: 1, hasPressure: true, timestamp: 1,
      });
      const first = await exportVector('Página', file, dir);
      const second = await exportVector('Página', file, dir);
      expect([first, second]).toEqual([join(dir, 'Página.svg'), join(dir, 'Página 2.svg')]);
      expect(await readFile(first, 'utf8')).toMatch(/<path d=".+?" fill="#123456"/);
      expect(await readFile(second, 'utf8')).toBe(await readFile(first, 'utf8'));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('publishes a dense SVG that exceeded the old limit, without changing its path geometry', async () => {
    const dir = await folder();
    try {
      const file = svgDrawing(400);
      const ids = new Set([file.strokes[1].id, file.strokes[9].id]);
      file.strokes = scaleSelected(moveSelected(file.strokes, ids, -44.25, 15), ids, { x: 6, y: 9 }, 1.5);
      // Exercise block joins, including the segment connecting points on opposite sides of a join.
      file.strokes[9] = { ...file.strokes[9], points: svgDrawing(2, 1100).strokes[1].points };
      const json = JSON.stringify(file);
      const legacy = exportSvg(file.strokes, { type: 'blank', color: 'transparent', grid: false, gridSize: 0 });
      expect(Buffer.byteLength(legacy)).toBeGreaterThan(5_000_000);

      const path = join(dir, 'Tinta.svg');
      await expect(exportVectorRequest('Tinta', json, dir)).resolves.toEqual({ ok: true, path });
      const actual = await readFile(path, 'utf8');
      const compact = (svg: string) => svg.replace(/ d="[^"]*"/g, (pathData) => pathData
        .replace(/[LA]/g, ' ')
        .replace(/[\s,]+/g, ' ')
        .replace(/ *([MQZ"]) */g, '$1'));
      expect(Buffer.byteLength(actual)).toBeLessThan(Buffer.byteLength(legacy));
      expect(compact(actual) === compact(legacy)).toBe(true);
      expect(JSON.stringify(file)).toBe(json);
      expect(await readdir(dir)).toEqual(['Tinta.svg']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('discards staged output when geometry fails after earlier valid paths', async () => {
    const dir = await folder();
    try {
      const file = svgDrawing(10);
      const original = join(dir, 'Tinta.svg');
      await writeFile(original, 'exportación anterior');
      // Bounds remain finite, but the last classic stroke's midpoint arithmetic cannot be serialized.
      file.strokes.push({ ...file.strokes[0], points: [[1e308, 0, 0.5], [1e308, 10, 0.5]] });
      await expect(exportVectorRequest('Tinta', JSON.stringify(file), dir)).resolves.toEqual({
        ok: false, message: expect.stringContaining('coordenadas o grosores'),
      });
      expect(await readdir(dir)).toEqual(['Tinta.svg']);
      expect(await readFile(original, 'utf8')).toBe('exportación anterior');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('reports the actual UTF-8 input size and limit before parsing', async () => {
    const result = await exportVectorRequest('Tinta', 'á'.repeat(32_000_001), '/sin-uso');
    expect(result).toEqual({ ok: false, message: expect.stringMatching(/64\.000\.002 bytes.*64\.000\.000 bytes/) });
  });

  it('never overwrites the note or the asset folder', async () => {
    const dir = await folder();
    try {
      const markdown = '---\ncssclasses: [cornell-note, tema-personal]\ntitle: Energía\n---\n\n$Q=$ calor recibido\n\n![Trazos](assets/region-1.svg)';
      const results = (await Promise.all([
        exportMarkdown(request({ markdown }), dir),
        exportMarkdown(request({ markdown }), dir),
      ])).map((result) => result!);
      expect(new Set(results.map((result) => result.notePath)))
        .toEqual(new Set([join(dir, 'Distribuciones.md'), join(dir, 'Distribuciones 2.md')]));
      expect(new Set(results.map((result) => result.assetFolder))).toEqual(new Set(['assets', 'assets-2']));
      for (const { notePath, assetFolder } of results) {
        expect(await readFile(notePath, 'utf8')).toBe(`${markdown.replace('assets/', `${assetFolder}/`)}\n`);
      }
      expect(new Set(await readdir(dir))).toEqual(new Set([
        'Distribuciones.md', 'Distribuciones 2.md', 'assets', 'assets-2',
      ]));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps an existing note that was not written by the export', async () => {
    const dir = await folder();
    try {
      await writeFile(join(dir, 'Distribuciones.md'), 'contenido previo');
      const result = (await exportMarkdown(request({ assets: [] }), dir))!;
      expect(result.notePath).toBe(join(dir, 'Distribuciones 2.md'));
      expect(await readFile(join(dir, 'Distribuciones.md'), 'utf8')).toBe('contenido previo');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps LaTeX and non-ASCII text byte for byte', async () => {
    const dir = await folder();
    try {
      const markdown = 'Ecuación: $\\frac{a}{b}$\n\n$$\n\\int_0^1 x^2\\,dx\n$$\n\nAñil, ñandú, 日本語.';
      const result = (await exportMarkdown(request({ markdown, assets: [] }), dir))!;
      expect(await readFile(result.notePath, 'utf8')).toBe(`${markdown}\n`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('rejects SVG markup that could execute code', async () => {
    const dir = await folder();
    try {
      await expect(exportMarkdown(request({
        assets: [{ fileName: 'region-1.svg', mimeType: 'image/svg+xml', data: '<svg><script>alert(1)</script></svg>' }],
      }), dir)).rejects.toThrow(/SVG vectorial válido/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('rejects duplicate asset names and empty notes', async () => {
    const dir = await folder();
    try {
      const duplicate = request({
        assets: [
          { fileName: 'region-1.svg', mimeType: 'image/svg+xml', data: SVG },
          { fileName: 'REGION-1.svg', mimeType: 'image/svg+xml', data: SVG },
        ],
      });
      await expect(exportMarkdown(duplicate, dir)).rejects.toThrow(/repetido/);
      await expect(exportMarkdown(request({ markdown: '   ', assets: [] }), dir)).rejects.toThrow(/vacío/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('exports a notebook note plus one independent note per page in order', async () => {
    const dir = await folder();
    try {
      const note = request({
        documentName: 'Cuaderno de Física',
        markdown: '---\ncssclasses: [cornell-note]\n---\n\n## Página 1\n\n$F=ma$\n\n---\n\n## Página 2\n\n$E=mc^2$',
        assets: [],
      });
      const pages = [
        request({ documentName: 'Cuaderno de Física Página 1', markdown: '---\ncssclasses: [cornell-note]\n---\n\n$F=ma$', assets: [] }),
        request({ documentName: 'Cuaderno de Física Página 2', markdown: '$E=mc^2$', assets: [] }),
      ];
      const result = await exportBundle({ note, pages }, dir);
      expect(result.note?.notePath).toBe(join(dir, 'Cuaderno de Física.md'));
      expect(result.pages.map((page) => page.notePath)).toEqual([
        join(dir, 'Cuaderno de Física Página 1.md'),
        join(dir, 'Cuaderno de Física Página 2.md'),
      ]);
      expect(await readFile(result.note!.notePath, 'utf8'))
        .toBe(`${note.markdown}\n`);
      expect((await readFile(result.pages[0].notePath, 'utf8')).match(/^---$/gm)).toHaveLength(2);

      const again = await exportBundle({ note, pages }, dir);
      expect(again.note?.notePath).toBe(join(dir, 'Cuaderno de Física 2.md'));
      expect(await readFile(join(dir, 'Cuaderno de Física.md'), 'utf8')).toBe(`${note.markdown}\n`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('can export independent pages without creating a combined note', async () => {
    const dir = await folder();
    try {
      const result = await exportBundle({ note: null, pages: [request()] }, dir);
      expect(result.note).toBeNull();
      expect(await readFile(result.pages[0].notePath, 'utf8')).toContain('](assets/region-1.svg)');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
