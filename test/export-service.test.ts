import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportMarkdown } from '../src/main/export-service';
import type { MarkdownExportRequest } from '../src/shared/api';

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
  it('never overwrites the note or the asset folder', async () => {
    const dir = await folder();
    try {
      const first = (await exportMarkdown(request(), dir))!;
      const second = (await exportMarkdown(request(), dir))!;
      expect(first.notePath).toBe(join(dir, 'Distribuciones.md'));
      expect(second.notePath).toBe(join(dir, 'Distribuciones 2.md'));
      expect(first.assetFolder).toBe('assets');
      expect(second.assetFolder).toBe('assets-2');
      expect(await readFile(second.notePath, 'utf8')).toContain('assets-2/region-1.svg');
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
});
