import { describe, expect, it } from 'vitest';
import { normalizeTranscription } from '../src/core/recognition/markdown-assembler';
import { stripLeadingFrontmatter } from '../src/core/recognition/frontmatter';
import { equations, thermodynamics, thermodynamicsWrapped } from './fixtures/ocr-latex';

describe('frontmatter in OCR text', () => {
  it('drops metadata the model may emit', () => {
    expect(stripLeadingFrontmatter('---\naether_engine: "ollama"\n---\n\nHola')).toBe('\nHola');
    expect(stripLeadingFrontmatter('---\ncssclasses:\n  - evil\n---\nHola')).toBe('Hola');
  });

  it('keeps a horizontal rule that is not frontmatter', () => {
    const text = '---\n\nTexto separado.\n\nPaso: conservarlo.\n\n---\n\nFin.';
    expect(stripLeadingFrontmatter(text)).toBe(text);
  });

  it('keeps user content after a leading frontmatter block', () => {
    expect(stripLeadingFrontmatter('---\ntitle: Nota\n---\n# Encabezado'))
      .toBe('# Encabezado');
  });
});

describe('transcription normalization', () => {
  it.each(['Q = calor recibido', '$$Q = calor recibido$$', '$Q = calor recibido$'])(
    'normalizes the definition %s',
    (text) => expect(normalizeTranscription(text)).toBe('$Q=$ calor recibido'),
  );

  it.each([
    thermodynamics,
    thermodynamicsWrapped,
    equations,
    {
      ocr: String.raw`$P =$ presión absoluta
$T_1 =$ temperatura inicial
$\Delta U =$ cambio de energía interna
$\rho =$ densidad del fluido`,
      markdown: String.raw`$P=$ presión absoluta

$T_1=$ temperatura inicial

$\Delta U=$ cambio de energía interna

$\rho=$ densidad del fluido`,
    },
    {
      ocr: String.raw`Tomamos $P=2$.
$$T_1 = temperatura inicial$$
R = resistencia total
$\rho = densidad del fluido$
La relación $F = m \cdot a$ sigue en línea.`,
      markdown: String.raw`Tomamos $P=2$.

$T_1=$ temperatura inicial

$R=$ resistencia total

$\rho=$ densidad del fluido

La relación $F = m \cdot a$ sigue en línea.`,
    },
  ])('normalizes independent formulas without moving inline math in sentences %#', ({ ocr, markdown }) => {
    expect(normalizeTranscription(ocr)).toBe(markdown);
    expect(normalizeTranscription(markdown)).toBe(markdown);
  });

  it('moves a word-based definition to inline math', () => {
    expect(normalizeTranscription('$$Q = calor recibido$$')).toBe('$Q=$ calor recibido');
    expect(normalizeTranscription('Energía (J)\n$$\nQ = Calor recibido.\n$$\nProcedimiento:'))
      .toBe('Energía (J)\n\n$Q=$ Calor recibido.\n\nProcedimiento:');
    expect(normalizeTranscription('Energía y procedimiento\nQ = calor recibido\nUnidad de energía: J'))
      .toBe('Energía y procedimiento\n\n$Q=$ calor recibido\n\nUnidad de energía: J');
  });

  it.each([
    '$$a = b c$$',
    '$$x = ab cd$$',
    '$$x = sin cos$$',
    '$$x = sin de cos$$',
    '$$x = kg mol$$',
    String.raw`$x=3\$`,
    '$$\nQ = calor recibido', // falta el cierre
    '```md\n$$Q = calor recibido$$\n```',
    'Código `en varias líneas\n$x=2$\nseguido`.',
    '$x = y\nQ = calor recibido\n$',
    String.raw`$\text{calor recibido = energía}$`,
    String.raw`$$Q = \text{calor recibido} - W$$`,
    String.raw`$$m = \text{kg mol}$$`,
    String.raw`$$f(x)=\begin{cases}x&\text{si }x>0\\0&\text{en otro caso}\end{cases}$$`,
    String.raw`$$A=\begin{pmatrix}1&\text{sin datos}\\0&1\end{pmatrix}$$`,
    '$$\n\\begin{array}{l}\nQ = calor recibido\n\\end{array}\n$$',
  ])('preserves ambiguous or literal content: %s', (text) => {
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
      '$$\\begin{pmatrix} C & c \\\\ a_1 & b^2 \\end{pmatrix}$$',
      '',
      '$$\\text{calor recibido}$$',
      '',
      '$$5^2=20$$',
      '$$2/4=0.75$$',
      '$$x^3+C$$',
      '',
      'Procedimiento:',
      '1. Paso uno',
      '2. Paso dos',
    ].join('\n');
    expect(normalizeTranscription(text)).toBe(text);
  });

  it('keeps definitions on their own lines instead of joining paragraphs', () => {
    const text = '$Q=$ calor recibido\n\nUsamos $F = m \\cdot a$.\nProcedimiento:\n1. Paso uno';
    expect(normalizeTranscription(text)).toBe(text);
  });
});
