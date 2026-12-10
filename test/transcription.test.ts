import { describe, expect, it } from 'vitest';
import {
  normalizeTranscription,
  stripLeadingFrontmatter,
} from '../src/core/recognition/markdown-assembler';

describe('frontmatter in OCR text', () => {
  it('drops metadata the model may emit', () => {
    expect(stripLeadingFrontmatter('---\naether_engine: "ollama"\n---\n\nHola')).toBe('\nHola');
    expect(stripLeadingFrontmatter('---\ncssclasses:\n  - evil\n---\nHola')).toBe('Hola');
  });

  it('keeps a horizontal rule that is not frontmatter', () => {
    const text = '---\n\nTexto separado.';
    expect(stripLeadingFrontmatter(text)).toBe(text);
  });

  it('keeps user content after a leading frontmatter block', () => {
    expect(stripLeadingFrontmatter('---\ntitle: Nota\n---\n# Encabezado'))
      .toBe('# Encabezado');
  });
});

describe('transcription normalization', () => {
  it('moves a word-based definition to inline math', () => {
    expect(normalizeTranscription('$$Q = calor recibido$$')).toBe('$Q=$ calor recibido');
  });

  it('does not touch equations between single-letter symbols', () => {
    const text = '$$a = b c$$';
    expect(normalizeTranscription(text)).toBe(text);
  });

  it('preserves valid LaTeX, units, errors and semantic line breaks', () => {
    const text = [
      'La energía se mide en J.',
      '',
      '$$',
      '\\boxed{F = m \\cdot a}',
      '$$',
      '',
      '$$',
      '\\begin{vmatrix} a & b \\\\ c & d \\end{vmatrix}',
      '$$',
      '',
      '$$\\text{calor recibido}$$',
      '',
      '5^2=20 y 2/4=0.75, x^3+C',
      '',
      'Procedimiento:',
      '1. Paso uno',
      '2. Paso dos',
    ].join('\n');
    expect(normalizeTranscription(text)).toBe(text);
  });

  it('keeps definitions on their own lines instead of joining paragraphs', () => {
    const text = '$Q=$ calor recibido\n$F = m \\cdot a$\nProcedimiento:\n1. Paso uno';
    expect(normalizeTranscription(text)).toBe(text);
  });
});
