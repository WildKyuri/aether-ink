import { describe, expect, it } from 'vitest';
import {
  ensureCornellClass,
  hasCornellClass,
} from '../src/application/recognition/cornell-frontmatter';

describe('Cornell front matter security', () => {
  const invalid = [
    ['unclosed title sequence', 'title: [sin-cierre\naliases: [Uno, Dos]'],
    ['unclosed aliases sequence', 'title: Clase\naliases: [Uno, Dos'],
    ['unclosed unrelated quote', 'title: "sin cierre'],
    ['invalid indentation', 'nested:\n  child: correcto\n child2: incorrecto'],
    ['invalid sequence', 'items:\n  - uno\n - dos'],
    ['invalid mapping', 'metadata: {autor: Ana, curso'],
    ['invalid cssclasses', 'cssclasses: [daily, oceano'],
    ['duplicate properties', 'title: Uno\ntitle: Dos'],
    [
      'invalid YAML with an existing Cornell class',
      'cssclasses: [cornell-note]\ntitle: [sin-cierre',
    ],
  ] as const;

  it.each(invalid)('rejects %s without returning a modified note', (_name, yaml) => {
    const source = `---\n${yaml}\n---\nContenido`;
    expect(() => ensureCornellClass(source)).toThrow(/Front matter inválido.*no ha sido modificada/i);
  });

  it('rejects front matter without a closing delimiter', () => {
    const source = '---\ntitle: Clase\ncssclasses: [daily]\nContenido';
    expect(() => ensureCornellClass(source)).toThrow(/falta el delimitador de cierre/i);
  });

  it.each([
    ['number', 'cssclasses: 42'],
    ['mapping', 'cssclasses:\n  tema: daily'],
    ['mixed list', 'cssclasses: [daily, 42]'],
    ['boolean legacy value', 'cssclass: true'],
  ])('rejects an incompatible css class %s', (_name, yaml) => {
    const source = `---\n${yaml}\n---\nTexto`;
    expect(() => ensureCornellClass(source)).toThrow(/Front matter incompatible.*no ha sido modificada/i);
  });

  it('preserves simple properties while adding a missing property', () => {
    const source = '---\ntitle: Clase\ndate: 2026-11-29\n---\n\nTexto';
    expect(ensureCornellClass(source)).toBe(
      '---\ntitle: Clase\ndate: 2026-11-29\ncssclasses:\n  - cornell-note\n---\n\nTexto',
    );
  });

  it.each([
    ['plain', 'cssclasses: daily oceano', 'cssclasses: daily oceano cornell-note'],
    ['double quoted', 'cssclasses: "daily oceano"', 'cssclasses: "daily oceano cornell-note"'],
    ['single quoted', "cssclasses: 'daily oceano'", "cssclasses: 'daily oceano cornell-note'"],
  ])('extends a valid %s scalar locally', (_name, property, expected) => {
    const source = `---\ntitle: Clase\n${property}\n---\nTexto`;
    const updated = ensureCornellClass(source);
    expect(updated).toBe(`---\ntitle: Clase\n${expected}\n---\nTexto`);
  });

  it('appends to a block list without changing existing entries', () => {
    const source = '---\ncssclasses:\n  - daily\n  - oceano\n---\nTexto';
    expect(ensureCornellClass(source)).toBe(
      '---\ncssclasses:\n  - daily\n  - oceano\n  - cornell-note\n---\nTexto',
    );
  });

  it('appends to an inline list while preserving quotes and its trailing comment', () => {
    const source = '---\ncssclasses: [daily, "oceano"] # conservar\n---\nTexto';
    expect(ensureCornellClass(source)).toBe(
      '---\ncssclasses: [daily, "oceano", cornell-note] # conservar\n---\nTexto',
    );
  });

  it('preserves nested properties, multiline scalars, comments, quotes, Unicode and wikilinks', () => {
    const source = [
      '---',
      '# comentario inicial',
      'title: "Álgebra — sesión ひ"',
      'link: "[[Clase anterior]]"',
      'metadata:',
      '  docente: Ana',
      '  semanas: [1, 2]',
      'literal: |',
      '  primera línea',
      '  segunda línea',
      'folded: >',
      '  texto plegado',
      '  conservado',
      '---',
      '',
      '# Cuerpo',
    ].join('\n');
    const updated = ensureCornellClass(source);
    expect(updated).toBe(source.replace('\n---\n\n# Cuerpo', '\ncssclasses:\n  - cornell-note\n---\n\n# Cuerpo'));
  });

  it('supports empty front matter', () => {
    expect(ensureCornellClass('---\n---\nTexto')).toBe(
      '---\ncssclasses:\n  - cornell-note\n---\nTexto',
    );
  });

  it('creates valid front matter when none exists', () => {
    expect(ensureCornellClass('# Nota\n\nTexto')).toBe(
      '---\ncssclasses:\n  - cornell-note\n---\n\n# Nota\n\nTexto',
    );
  });

  it('does not alter a valid note that already contains the class', () => {
    const source = '---\n# conservar\ncssclasses: [daily, cornell-note]\ntitle: Clase\n---\nTexto';
    expect(ensureCornellClass(source)).toBe(source);
  });

  it('preserves multiple VibeEffects classes', () => {
    const source = '---\ncssclasses: [daily, oceano, medium-font]\n---\nTexto';
    expect(ensureCornellClass(source)).toContain(
      'cssclasses: [daily, oceano, medium-font, cornell-note]',
    );
  });

  it.each([
    ['LF', '\n'],
    ['CRLF', '\r\n'],
  ])('preserves %s line endings exactly', (_name, eol) => {
    const source = ['---', 'title: Clase', 'cssclasses:', '  - daily', '---', '', 'Texto'].join(eol);
    const updated = ensureCornellClass(source);
    expect(updated).toBe(
      ['---', 'title: Clase', 'cssclasses:', '  - daily', '  - cornell-note', '---', '', 'Texto'].join(eol),
    );
    if (eol === '\r\n') expect(updated.replaceAll('\r\n', '')).not.toContain('\n');
  });

  it('does not interpret a horizontal rule inside Markdown as front matter', () => {
    const source = '# Nota\n\n---\n\nSección';
    const updated = ensureCornellClass(source);
    expect(updated).toBe(
      '---\ncssclasses:\n  - cornell-note\n---\n\n# Nota\n\n---\n\nSección',
    );
  });

  it('recognises the class after a valid localized update', () => {
    const updated = ensureCornellClass('---\ncssclasses: daily\n---\nTexto');
    expect(hasCornellClass(updated)).toBe(true);
  });
});
