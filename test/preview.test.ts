import { describe, expect, it } from 'vitest';
import type { OutputAsset } from '../src/core/recognition';
import { renderPreview } from '../src/renderer/preview';

describe('preview renderer', () => {
  it('renders LaTeX as MathML without external styles or fonts', () => {
    const html = renderPreview('La fracción $\\frac{a}{b}$ y el bloque:\n\n$$x^2$$');
    expect(html).toContain('<math');
    expect(html).toContain('<mfrac');
    expect(html).not.toContain('style=');
  });

  it('escapes raw HTML instead of injecting it', () => {
    const html = renderPreview('<img src=x onerror="alert(1)">');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img');
  });

  it('resolves exported SVG links to in-memory data URLs', () => {
    const asset: OutputAsset = {
      key: 'region-1',
      fileName: 'region-1.svg',
      mimeType: 'image/svg+xml',
      data: '<svg xmlns="http://www.w3.org/2000/svg"/>',
    };
    const html = renderPreview('![Trazos](assets-test/region-1.svg)', [asset]);
    expect(html).toContain('data:image/svg+xml');
    expect(html).not.toContain('assets-test/region-1.svg');
  });

  it('keeps unknown image links untouched', () => {
    const html = renderPreview('![x](assets-test/missing.svg)');
    expect(html).toContain('assets-test/missing.svg');
  });

  it('survives malformed percent escapes in image paths', () => {
    expect(() => renderPreview('![x](assets-test/100%.svg)')).not.toThrow();
  });

  it('hides leading frontmatter but renders the body', () => {
    const html = renderPreview('---\ncssclasses:\n  - cornell-note\n---\n\n> [!title] Límites\n\nTexto.');
    expect(html).toContain('Límites');
    expect(html).toContain('Texto.');
    expect(html).not.toContain('cssclasses');
    expect(html).not.toContain('cornell-note');
  });

  it('renders a matrix and determinant as separate display formulas', () => {
    const html = renderPreview([
      '$$\\begin{pmatrix} C & c \\\\ a_1 & b^2 \\end{pmatrix}$$',
      '',
      '$$',
      '\\begin{vmatrix} a & b \\\\ c & d \\end{vmatrix}',
      '$$',
    ].join('\n'));
    expect(html.match(/<math[^>]*display="block"/g)).toHaveLength(2);
    expect(html.match(/<mtable/g)).toHaveLength(2);
  });
});
