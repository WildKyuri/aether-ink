import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ConversionProgressModal, MarkdownPreviewModal } from '../src/presentation/conversion-modals';
import type {
  ConversionDestination,
  ConversionDraft,
  ConversionDiagnostics,
  OutputAsset,
  RecognitionRegion,
  RecognitionSnapshot,
  RegionAssetExporter,
} from '../src/domain/recognition';
import type { ObsidianConversionWriter } from '../src/infrastructure/recognition/obsidian-output-writer';

const destination: ConversionDestination = {
  notePath: 'Blackboard/clase - convertido.md',
  assetFolder: 'Blackboard/clase - convertido-assets',
};

function region(id: string, order: number, kind: RecognitionRegion['kind']): RecognitionRegion {
  return {
    id,
    bounds: { x: order * 100, y: 0, width: 80, height: 40 },
    strokeIds: [`${id}-stroke`],
    kind,
    readingOrder: order,
  };
}

function draft(): ConversionDraft {
  const regions = [region('region-001', 1, 'math'), region('region-002', 2, 'graphic')];
  const diagnostics: ConversionDiagnostics = {
    engineId: 'test-engine',
    simulated: false,
    fingerprint: 'abc123',
    durationMs: 12,
    strokeCount: regions.length,
    regionCount: regions.length,
    regions: regions.map((entry) => ({
      regionId: entry.id,
      readingOrder: entry.readingOrder,
      strokeCount: entry.strokeIds.length,
      bounds: entry.bounds,
      kind: entry.kind,
      engineKind: entry.kind,
      engineId: 'test-engine',
      simulated: false,
    })),
    warnings: ['aviso de prueba'],
  };
  return {
    destination,
    snapshot: { sourcePath: 'Blackboard/clase.blackboard' } as RecognitionSnapshot,
    document: {
      sourcePath: 'Blackboard/clase.blackboard',
      sourceFingerprint: 'abc123',
      engineId: 'test-engine',
      simulated: false,
      regions: [
        {
          regionId: 'region-001',
          content: {
            kind: 'math',
            latex: '\\frac{2}{3} = x - y = f',
            confidence: 0.9,
          },
        },
        { regionId: 'region-002', content: { kind: 'graphic', caption: 'Diagrama' } },
      ],
      warnings: [],
    },
    regions,
    markdown: '$$\n\\frac{2}{3} = x - y = f\n$$',
    assets: [],
    diagnostics,
  };
}

function cornellDraft(): ConversionDraft {
  const base = draft();
  const blocks = [
    {
      blockId: 'cornell-001',
      region: 'cue' as const,
      bounds: { x: 50, y: 200, width: 120, height: 30 },
      strokeIds: ['cue-stroke'],
      readingOrder: 0,
      cueId: 'cornell-001',
      kind: 'text' as const,
      text: 'Clave',
    },
    {
      blockId: 'cornell-002',
      region: 'notes' as const,
      bounds: { x: 300, y: 200, width: 300, height: 60 },
      strokeIds: ['notes-stroke'],
      readingOrder: 1,
      cueId: 'cornell-001',
      kind: 'text' as const,
      text: 'Desarrollo',
    },
  ];
  return {
    ...base,
    destination: { ...destination, mode: 'append' },
    format: 'cornell',
    cornell: { geometry: null, blocks, warnings: [] },
    regions: blocks.map((block) => ({
      id: block.blockId,
      bounds: block.bounds,
      strokeIds: block.strokeIds,
      kind: block.kind,
      readingOrder: block.readingOrder,
      cornellRegion: block.region,
      cueId: block.cueId,
    })),
    document: {
      ...base.document,
      regions: blocks.map((block) => ({
        regionId: block.blockId,
        content: { kind: 'text' as const, text: block.text },
      })),
    },
    markdown: '> [!cue] Clave\n\nDesarrollo\n',
    plainMarkdown: 'Clave\n\nDesarrollo\n',
  };
}

function exporter(): RegionAssetExporter & { export: ReturnType<typeof vi.fn> } {
  const exported = vi.fn(() => '<svg></svg>');
  return { export: exported } as unknown as RegionAssetExporter & { export: ReturnType<typeof vi.fn> };
}

function writer(): ObsidianConversionWriter & { write: ReturnType<typeof vi.fn> } {
  return { write: vi.fn(async () => undefined) } as unknown as ObsidianConversionWriter & {
    write: ReturnType<typeof vi.fn>;
  };
}

function openPreview() {
  const assets = exporter();
  const sink = writer();
  const modal = new MarkdownPreviewModal({} as never, draft(), assets, sink);
  modal.open();
  return { modal, assets, sink };
}

describe('conversion preview modal layout', () => {
  it('shows the exact destination before the user can save', () => {
    const { modal } = openPreview();

    expect(modal.contentEl.querySelector('.blackboard-conversion-destination')?.textContent)
      .toBe(`Destino: ${destination.notePath}`);
  });

  it('applies the dialog width to the modal box, never to its content', () => {
    const { modal } = openPreview();

    expect(modal.modalEl.classList.contains('blackboard-conversion-modal')).toBe(true);
    // Width on `.modal-content` overflowed the dialog it lives in.
    expect(modal.contentEl.classList.contains('blackboard-conversion-modal')).toBe(false);
    expect(modal.contentEl.classList.contains('blackboard-conversion-body')).toBe(true);
  });

  it('keeps one visible classification selector per region', () => {
    const { modal } = openPreview();
    const selects = Array.from(modal.contentEl.querySelectorAll('select'));

    expect(selects).toHaveLength(2);
    expect(selects.map((select) => select.value)).toEqual(['math', 'graphic']);
    expect(selects[0].closest('.blackboard-conversion-hidden')).toBeNull();
  });

  it('regenerates Markdown and assets when a region is reclassified', () => {
    const { modal, assets } = openPreview();
    const textarea = modal.contentEl.querySelector('textarea') as HTMLTextAreaElement;
    expect(textarea.value).toContain('$$');

    const firstSelect = modal.contentEl.querySelector('select') as HTMLSelectElement;
    firstSelect.value = 'graphic';
    firstSelect.dispatchEvent(new Event('change'));

    expect(textarea.value).toContain('region-001.svg');
    expect(textarea.value).not.toContain('\\frac{2}{3}');

    // The graphic region always kept its asset; the corrected one now has one too.
    const names = assets.export.mock.calls.length;
    expect(names).toBeGreaterThanOrEqual(1);
    expect(textarea.value).toContain('![[Blackboard/clase - convertido-assets/region-001.svg');
  });

  it('lets the user correct a math transcription and regenerates the block', () => {
    const { modal } = openPreview();
    const input = modal.contentEl.querySelector('.blackboard-conversion-latex-input') as HTMLInputElement;
    const textarea = modal.contentEl.querySelector('textarea') as HTMLTextAreaElement;

    expect(input.disabled).toBe(false);
    expect(input.value).toContain('\\frac{2}{3}');

    input.value = '\\frac{2}{3} = x - y';
    input.dispatchEvent(new Event('input'));

    expect(textarea.value).toContain('$$');
    expect(textarea.value).toContain('\\frac{2}{3} = x - y');
    // The engine's extra symbols are gone: the user's reading replaced it for this region.
    expect(textarea.value).not.toContain('= f');
  });

  it('only enables LaTeX editing once a region is classified as math', () => {
    const { modal } = openPreview();
    const inputs = Array.from(
      modal.contentEl.querySelectorAll('.blackboard-conversion-latex-input'),
    ) as HTMLInputElement[];
    const selects = Array.from(modal.contentEl.querySelectorAll('select')) as HTMLSelectElement[];

    expect(inputs[1].disabled).toBe(true); // graphic region

    selects[1].value = 'math';
    selects[1].dispatchEvent(new Event('change'));

    expect(inputs[1].disabled).toBe(false);
  });

  it('keeps diagnostics collapsed in a disclosure element', () => {
    const { modal } = openPreview();
    const details = modal.contentEl.querySelector('details.blackboard-conversion-diagnostics');

    expect(details).not.toBeNull();
    expect(details?.querySelector('summary')?.textContent).toContain('Diagnóstico');
    // Nothing about the engine's run is printed in the note body itself.
    const textarea = modal.contentEl.querySelector('textarea') as HTMLTextAreaElement;
    expect(textarea.value).not.toContain('aviso de prueba');
    expect(textarea.value).not.toContain('confianza');
    expect(textarea.value).not.toContain('12 ms');
  });

  it('exposes Cornell region, order, association and text corrections', () => {
    const modal = new MarkdownPreviewModal(
      {} as never,
      cornellDraft(),
      exporter(),
      writer(),
    );
    modal.open();

    const rows = Array.from(
      modal.contentEl.querySelectorAll('.blackboard-conversion-cornell-block'),
    );
    expect(rows).toHaveLength(2);
    expect(rows[0].querySelector('.blackboard-conversion-order')).not.toBeNull();
    expect(rows[1].querySelectorAll('select')).toHaveLength(3);

    const correction = rows[1].querySelector(
      '.blackboard-conversion-cornell-text',
    ) as HTMLTextAreaElement;
    correction.value = 'Desarrollo corregido';
    correction.dispatchEvent(new Event('input'));

    const source = modal.contentEl.querySelector(
      '.blackboard-conversion-preview',
    ) as HTMLTextAreaElement;
    expect(source.value).toContain('> [!cue] Clave\n\nDesarrollo corregido');
    expect(modal.contentEl.querySelector(
      '.blackboard-conversion-class-option input[type="checkbox"]',
    )).not.toBeNull();
  });

  it('renders the preview through the Markdown renderer, LaTeX included', () => {
    const { modal } = openPreview();
    const rendered = modal.contentEl.querySelector('.blackboard-conversion-preview-rendered');

    expect(rendered?.textContent).toContain('\\frac{2}{3} = x - y = f');
  });

  it('locks the save action synchronously so repeated clicks cannot insert twice', async () => {
    let release!: () => void;
    const sink = writer();
    sink.write = vi.fn(() => new Promise<void>((resolve) => { release = resolve; }));
    const app = {
      vault: { getAbstractFileByPath: vi.fn(() => null) },
      workspace: { getLeaf: vi.fn() },
    };
    const modal = new MarkdownPreviewModal(app as never, draft(), exporter(), sink);
    modal.open();
    const save = modal.contentEl.querySelector('button.mod-cta') as HTMLButtonElement;

    save.click();
    save.click();

    expect(save.disabled).toBe(true);
    expect(sink.write).toHaveBeenCalledOnce();
    release();
    await Promise.resolve();
  });

  it('keeps the preview and re-enables saving after a write error', async () => {
    const sink = writer();
    sink.write = vi.fn(async () => { throw new Error('disk failure'); });
    const modal = new MarkdownPreviewModal({} as never, draft(), exporter(), sink);
    modal.open();
    const save = modal.contentEl.querySelector('button.mod-cta') as HTMLButtonElement;
    const source = modal.contentEl.querySelector('textarea') as HTMLTextAreaElement;
    const before = source.value;

    save.click();
    await Promise.resolve();
    await Promise.resolve();

    expect(save.disabled).toBe(false);
    expect(source.value).toBe(before);
    expect(modal.contentEl.querySelector('textarea')).toBe(source);
  });
});

describe('conversion progress cancellation', () => {
  it('aborts when the progress dialog is closed before completion', () => {
    const controller = new AbortController();
    const modal = new ConversionProgressModal({} as never, controller);
    modal.open();

    modal.close();

    expect(controller.signal.aborted).toBe(true);
  });

  it('does not abort when conversion finishes normally', () => {
    const controller = new AbortController();
    const modal = new ConversionProgressModal({} as never, controller);
    modal.open();

    modal.finish();

    expect(controller.signal.aborted).toBe(false);
  });
});

describe('conversion modal stylesheet guarantees', () => {
  const css = readFileSync(path.resolve(__dirname, '..', 'styles.css'), 'utf8');

  it('never gives the dialog content a fixed viewport width', () => {
    expect(css).not.toMatch(/\.blackboard-conversion-modal\s*\{[^}]*width:\s*min\(880px,\s*92vw\)/);
    expect(css).toMatch(/\.modal\.blackboard-conversion-modal\s*\{[^}]*max-width:\s*calc\(100vw - 32px\)/);
    expect(css).toMatch(/\.blackboard-conversion-modal \.modal-content\s*\{[^}]*min-width:\s*0/);
  });

  it('scrolls wide math inside the preview instead of the dialog', () => {
    const block = css.match(/\.blackboard-conversion-preview-rendered\s*\{[^}]*\}/)?.[0] ?? '';
    expect(block).toContain('overflow: auto');
    expect(block).toContain('max-width: 100%');
    expect(css).toMatch(/\.blackboard-conversion-preview-rendered mjx-container[^{]*\{[^}]*overflow-x:\s*auto/);
  });

  it('lets region rows wrap so the selectors stay reachable on narrow windows', () => {
    const block = css.match(/\.blackboard-conversion-region\s*\{[^}]*\}/)?.[0] ?? '';
    expect(block).toContain('flex-wrap: wrap');
    expect(block).toContain('min-width: 0');
  });
});
