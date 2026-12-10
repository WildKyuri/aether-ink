import { describe, expect, it } from 'vitest';
import type { Rect } from '../src/core/recognition';
import { normalizeTranscription } from '../src/core/recognition/markdown-assembler';
import { renderPreview } from '../src/renderer/preview';
import { despeje, despejeAligned, heatNotes, heatNotesAligned, independentFormulas } from './fixtures/partial-procedures';

const display = (...lines: string[]) => lines.map((line) => `$$${line}$$`).join('\n\n');
const rows = (count: number): Rect[] => Array.from({ length: count }, (_, index) => ({
  x: 30, y: index * 26, width: 150, height: 18,
}));
const steps = ['3x+8=23', '3x=23-8', '3x=15', String.raw`x=\frac{15}{3}`, 'x=5'];

describe('mathematical procedure assembly', () => {
  it('groups the isolated handwritten example with the same output as before', () => {
    expect(normalizeTranscription(despeje, rows(5))).toBe(despejeAligned);
  });

  it('groups only the procedure when unrelated formulas contribute extra bands', () => {
    const input = `${despeje}\n\n${independentFormulas}`;
    const expected = `${despejeAligned}\n\n${independentFormulas}`;
    expect(normalizeTranscription(input, rows(10))).toBe(expected);
    expect(normalizeTranscription(expected, rows(10))).toBe(expected);
  });

  it('groups a two-equation evaluation after reflowed prose without touching the prose', () => {
    expect(normalizeTranscription(heatNotes, rows(3))).toBe(heatNotesAligned);
    expect(normalizeTranscription(heatNotesAligned, rows(3))).toBe(heatNotesAligned);
    const input = heatNotes.split('\n\n')[1];
    expect(normalizeTranscription(input, rows(2))).toBe(heatNotesAligned.split('\n\n')[1]);
  });

  it('rejects uncertain placements and preserves explanations between numeric steps', () => {
    const input = `${despeje}\n\n${independentFormulas}`;
    const split = rows(9).map((row, index) => index < 4 ? row : { ...row, y: row.y + 100 });
    expect(normalizeTranscription(input, split)).not.toContain('x &= 5');
    const explanation = heatNotes.replace('$$\n$$\\Delta U', '$$\n\nCalculamos el resultado.\n\n$$\\Delta U');
    expect(normalizeTranscription(explanation, rows(4))).toBe(explanation);
    expect(normalizeTranscription(heatNotes, rows(8))).toBe(heatNotes);
    expect(normalizeTranscription(despeje, rows(4))).toBe(despeje);
  });

  it('aligns the main relation through the complete worked example', () => {
    const original = display(...steps);
    const grouped = normalizeTranscription(original, rows(steps.length));
    expect(grouped).toBe(String.raw`$$
\begin{aligned}
3x+8 &= 23 \\
3x &= 23-8 \\
3x &= 15 \\
x &= \frac{15}{3} \\
x &= 5
\end{aligned}
$$`);
    expect(normalizeTranscription(grouped, rows(steps.length))).toBe(grouped);
  });

  it.each([
    ['integration', String.raw`I=\int (2x+3)\,dx`, String.raw`I=\int 2x\,dx+\int 3\,dx`, 'I=x^2+3x+C'],
    ['derivative', String.raw`f'(x)=\frac{d}{dx}(3x^2+2x)`, String.raw`f'(x)=3\cdot 2x+2`, `f'(x)=6x+2`],
    ['quadratic formula', String.raw`x=\frac{-b\pm\sqrt{b^2-4ac}}{2a}`, String.raw`x=\frac{-5\pm\sqrt{5^2-4(1)(6)}}{2(1)}`, String.raw`x=\frac{-5\pm\sqrt{1}}{2}`],
    ['substitution', 'A=2x+3', 'A=2(4)+3'],
    ['intentionally wrong work', '3x+8=23', '3x=23-8', '3x=12', String.raw`x=\frac{12}{3}`, 'x=5'],
  ])('groups %s without losing or changing rows', (_name, ...expressions) => {
    const grouped = normalizeTranscription(display(...expressions), rows(expressions.length));
    const html = renderPreview(grouped);
    expect(grouped.match(/\\begin\{aligned\}/g)).toHaveLength(1);
    expect(html).not.toContain('katex-error');
    expect(html.match(/<mtr>/g)).toHaveLength(expressions.length);
    const preserved = /\\begin\{aligned\}\n([\s\S]+)\n\\end\{aligned\}/.exec(grouped)![1]
      .split(' \\\\\n').map((line) => line.replace(/ &= /, '='));
    expect(preserved).toEqual(expressions);
  });

  it('keeps two procedures independent even when their rows are adjacent', () => {
    const input = display(...steps, '2y+1=9', '2y=9-1', '2y=8');
    const grouped = normalizeTranscription(input, rows(8));
    expect(grouped.match(/\\begin\{aligned\}/g)).toHaveLength(2);
    expect(grouped).toContain('x &= 5\n\\end{aligned}\n$$\n\n$$\n\\begin{aligned}\n2y+1 &= 9');
  });

  it.each([
    [display('y=x^2', 'y=2x', 'y=x+2'), 3],
    [display('x=1', 'x=2', 'x=3'), 3],
    [display('F=ma', 'E=mc^2', 'V=IR'), 3],
    [display(String.raw`A=\begin{pmatrix}a&b\\c&d\end{pmatrix}`, String.raw`D=\begin{vmatrix}a&b\\c&d\end{vmatrix}`), 2],
    [display(String.raw`x=\frac{\begin{smallmatrix}a\\b\end{smallmatrix}}{3}`, String.raw`x=\frac{\begin{smallmatrix}a\\b\end{smallmatrix}}{4}`), 2],
    [display(String.raw`\text{Para } x=2=3`, String.raw`x=\text{a=b}`, String.raw`x=\frac{a=b}{2}`), 3],
    [display(String.raw`\begin{aligned}3x+8&=23\\3x&=23-8\end{aligned}`, '3x=15'), 2],
    [String.raw`$$\begin{aligned}3x+8&=23\\3x&=23-8\end{aligned}$$` + '\nTexto.', 2],
  ])('leaves independent, structured or ambiguous math untouched %#', (input, count) => {
    expect(normalizeTranscription(input, rows(count))).toBe(input);
  });

  it('uses the outer relation when a command contains its own equality', () => {
    const input = display(String.raw`x=\frac{a=3}{2}+1`, String.raw`x=(4)+1`);
    expect(normalizeTranscription(input, rows(2))).toBe(input);
    const related = display(String.raw`r=a+\text{b=c}+2`, String.raw`r=(4)+\text{b=c}+2`);
    expect(normalizeTranscription(related, rows(2))).toContain(String.raw`r &= a+\text{b=c}+2`);
  });

  it('aligns a supported non-equality relation without changing it', () => {
    const input = display('3x+8=23', '3x=23-8', String.raw`3x\approx15`);
    expect(normalizeTranscription(input, rows(3))).toContain(String.raw`3x &\approx 15`);
  });

  it('does not group across explanations, inline math or definitions', () => {
    const input = `${display(...steps.slice(0, 2))}\n\nRestamos $8$ en ambos lados.\n\n${display(...steps.slice(2))}\n\n$Q = calor recibido$`;
    const grouped = normalizeTranscription(input, rows(7));
    expect(grouped.match(/\\begin\{aligned\}/g)).toHaveLength(2);
    expect(grouped).toContain('\\end{aligned}\n$$\n\nRestamos $8$ en ambos lados.\n\n$$\n\\begin{aligned}');
    expect(grouped).toContain('\n\n$Q=$ calor recibido');
  });

  it.each(['| Paso | Resultado |\n| --- | --- |\n| A | 1 |', '![Diagrama](assets/dibujo.svg)'])(
    'leaves a Markdown element between related equations untouched',
    (barrier) => {
      const input = `${display(steps[0])}\n\n${barrier}\n\n${display(steps[1])}`;
      expect(normalizeTranscription(input, rows(2 + barrier.split('\n').length))).toBe(input);
    },
  );

  it('leaves the array returned by real Ollama structured as received', () => {
    const input = String.raw`$$
\begin{array}{l}
3x + 8 = 23 \\
3x = 23 - 8 \\
3x = 15 \\
x = 15 \div 3 \\
x = 5
\end{array}
$$`;
    expect(normalizeTranscription(input, rows(5))).toBe(input);
  });

  it('leaves rows independent if geometry is absent, uncertain or split', () => {
    const source = display(...steps.slice(0, 2));
    const [a, b] = rows(2);
    expect(normalizeTranscription(source)).toBe(source);
    expect(normalizeTranscription(source, [a])).toBe(source);
    expect(normalizeTranscription(source, [a, { ...b, x: 350 }])).toBe(source);
    expect(normalizeTranscription(source, [a, { ...b, y: 100 }])).toBe(source);
  });
});
