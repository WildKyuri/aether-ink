import { App, Component, FuzzySuggestModal, MarkdownRenderer, Modal, Notice, TFile } from 'obsidian';
import type {
  ConversionDraft,
  ConversionFormat,
  ConversionProgress,
  ConversionScope,
  CornellBlockContent,
  CornellHeadingLevel,
  CornellRegionKind,
  OutputAsset,
  RegionKind,
} from '../domain/recognition';
import type { DrawingSurface } from './drawing-surface';
import type { SurfaceManager } from './surface-manager';
import type { ConvertBlackboardUseCase } from '../application/recognition/convert-blackboard';
import type { ObsidianConversionWriter } from '../infrastructure/recognition/obsidian-output-writer';
import type { RegionAssetExporter } from '../domain/recognition';
import { initialClassification, renderConversion } from '../application/recognition/render-conversion';
import { buildRegionAssets, isGraphicKind, sortedRegions } from '../application/recognition/assets';
import { captureConversionTarget } from '../application/recognition/capture-conversion-target';
import {
  assembleCornellMarkdown,
  assemblePlainMarkdownFromCornell,
  cornellFrontmatter,
} from '../application/recognition/cornell-assembler';

const KIND_OPTIONS: ReadonlyArray<{ value: RegionKind; label: string }> = [
  { value: 'text', label: 'Texto' },
  { value: 'math', label: 'Matemáticas' },
  { value: 'table', label: 'Tabla' },
  { value: 'graphic', label: 'Gráfico' },
  { value: 'unknown', label: 'Pendiente' },
];

const CORNELL_REGION_OPTIONS: ReadonlyArray<{ value: CornellRegionKind; label: string }> = [
  { value: 'header', label: 'Título' },
  { value: 'cue', label: 'Clave' },
  { value: 'notes', label: 'Desarrollo' },
  { value: 'summary', label: 'Resumen' },
  { value: 'margin', label: 'Margen' },
];

const HEADING_OPTIONS: ReadonlyArray<{ value: CornellHeadingLevel; label: string }> = [
  { value: 1, label: 'H1 · texto plano' },
  { value: 2, label: 'H2 · *texto*' },
  { value: 3, label: 'H3 · **texto**' },
  { value: 4, label: 'H4 · `texto`' },
];

export class ConversionProgressModal extends Modal {
  private statusEl!: HTMLElement;
  private progressEl!: HTMLProgressElement;
  private completed = false;

  constructor(app: App, private controller: AbortController) {
    super(app);
  }

  onOpen(): void {
    this.contentEl.empty();
    // The width belongs to Obsidian's `.modal` box; setting it on `.modal-content`
    // made the content wider than its parent and produced horizontal overflow.
    if (this.modalEl) this.modalEl.addClass('blackboard-conversion-modal');
    this.contentEl.addClass('blackboard-conversion-body');
    this.contentEl.createEl('h2', { text: 'Caelestia-Ink: Convertir a nota' });
    this.statusEl = this.contentEl.createDiv({ cls: 'blackboard-conversion-status', text: 'Preparando conversión…' });
    this.progressEl = this.contentEl.createEl('progress');
    this.progressEl.max = 4;
    this.progressEl.value = 0;
    const actions = this.contentEl.createDiv({ cls: 'blackboard-conversion-actions' });
    const cancel = actions.createEl('button', { text: 'Cancelar' });
    cancel.addEventListener('click', () => {
      this.controller.abort();
      this.close();
    });
  }

  update(progress: ConversionProgress): void {
    if (!this.statusEl || !this.progressEl) return;
    this.statusEl.textContent = progress.message;
    this.progressEl.max = progress.total;
    this.progressEl.value = progress.completed;
  }

  finish(): void {
    this.completed = true;
    this.close();
  }

  onClose(): void {
    if (!this.completed) this.controller.abort();
    this.contentEl.empty();
  }
}

/**
 * Format is chosen before OCR because a Cornell page is recognised region by region. `auto`
 * resolves from the captured page guide, never from the destination note's properties.
 */
export class ConversionFormatModal extends Modal {
  private settled = false;
  private selected: ConversionFormat = 'auto';

  constructor(
    app: App,
    private hasCornellGuide: boolean,
    private resolveFormat: (format: ConversionFormat | null) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    this.contentEl.empty();
    if (this.modalEl) this.modalEl.addClass('blackboard-conversion-modal');
    this.contentEl.addClass('blackboard-conversion-body');
    this.contentEl.createEl('h2', { text: 'Formato de salida' });
    this.contentEl.createEl('p', {
      cls: 'blackboard-conversion-hint',
      text: this.hasCornellGuide
        ? 'La página tiene una guía Cornell. Automático usará Cornell estructurado.'
        : 'La página no tiene guía Cornell. Automático usará Markdown normal.',
    });
    const options: ReadonlyArray<{ value: ConversionFormat; label: string; hint: string }> = [
      {
        value: 'auto',
        label: 'Automático',
        hint: 'Deriva el formato de la geometría real de la página.',
      },
      {
        value: 'markdown',
        label: 'Markdown normal',
        hint: 'Un solo bloque de texto, sin callouts Cornell.',
      },
      {
        value: 'cornell',
        label: 'Cornell estructurado',
        hint: this.hasCornellGuide
          ? 'Título, claves, desarrollo y resumen según las regiones de la página.'
          : 'Requiere una guía Cornell; si no existe, se usará Markdown normal.',
      },
    ];
    const list = this.contentEl.createDiv({ cls: 'blackboard-conversion-formats' });
    for (const option of options) {
      const row = list.createEl('label', { cls: 'blackboard-conversion-format' });
      const input = row.createEl('input', { type: 'radio', attr: { name: 'conversion-format' } });
      input.value = option.value;
      input.checked = option.value === this.selected;
      input.addEventListener('change', () => {
        if (input.checked) this.selected = option.value;
      });
      const text = row.createDiv();
      text.createDiv({ text: option.label });
      text.createDiv({ cls: 'blackboard-conversion-hint', text: option.hint });
    }
    const actions = this.contentEl.createDiv({ cls: 'blackboard-conversion-actions' });
    const cancel = actions.createEl('button', { text: 'Cancelar' });
    cancel.addEventListener('click', () => {
      this.settle(null);
      this.close();
    });
    const accept = actions.createEl('button', { text: 'Continuar' });
    accept.addClass('mod-cta');
    accept.addEventListener('click', () => {
      this.settle(this.selected);
      this.close();
    });
  }

  onClose(): void {
    this.contentEl.empty();
    this.settle(null);
  }

  private settle(format: ConversionFormat | null): void {
    if (this.settled) return;
    this.settled = true;
    this.resolveFormat(format);
  }
}

function chooseConversionFormat(app: App, hasCornellGuide: boolean): Promise<ConversionFormat | null> {
  return new Promise((resolve) => new ConversionFormatModal(app, hasCornellGuide, resolve).open());
}

export class MarkdownPreviewModal extends Modal {
  private kinds: Map<string, RegionKind>;
  // Corrections typed in the preview. Only math regions read them, and they replace the
  // engine's LaTeX for that region in the generated note.
  private latexOverrides = new Map<string, string>();
  private assets: OutputAsset[] = [];
  private readonly component = new Component();
  private previewEl!: HTMLElement;
  private sourceEl!: HTMLTextAreaElement;
  private diagnosticsEl!: HTMLElement;
  private sourceVisible = false;
  private format: 'markdown' | 'cornell';
  private cornellBlocks: CornellBlockContent[] = [];
  private regionListEl: HTMLElement | null = null;
  private addCornellClass = false;

  constructor(
    app: App,
    private draft: ConversionDraft,
    private exporter: RegionAssetExporter,
    private writer: ObsidianConversionWriter,
  ) {
    super(app);
    this.kinds = initialClassification(draft.document);
    this.format = draft.cornell ? 'cornell' : 'markdown';
    if (draft.cornell) {
      this.cornellBlocks = [...draft.cornell.blocks]
        .sort((a, b) => a.readingOrder - b.readingOrder)
        .map((block) => ({ ...block }));
    }
  }

  onOpen(): void {
    this.contentEl.empty();
    // The width belongs to Obsidian's `.modal` box; setting it on `.modal-content`
    // made the content wider than its parent and produced horizontal overflow.
    if (this.modalEl) this.modalEl.addClass('blackboard-conversion-modal');
    this.contentEl.addClass('blackboard-conversion-body');
    this.component.load();
    this.contentEl.createEl('h2', { text: 'Convertir a nota' });
    this.contentEl.createEl('p', {
      cls: 'blackboard-conversion-destination',
      text: `Destino: ${this.draft.destination.notePath}`,
    });
    if (this.draft.document.simulated) {
      this.contentEl.createDiv({
        cls: 'blackboard-conversion-warning',
        text: `Motor de desarrollo (${this.draft.document.engineId}): contenido de muestra, sin reconocimiento manuscrito.`,
      });
    }
    this.buildFormatSelector();
    this.buildRegionList();
    this.buildPreview();
    this.buildDiagnostics();
    this.buildActions();
    this.rebuild();
  }

  onClose(): void {
    this.component.unload();
    this.contentEl.empty();
  }

  private buildFormatSelector(): void {
    const section = this.contentEl.createDiv({ cls: 'blackboard-conversion-section' });
    section.createEl('h3', { text: 'Formato' });
    const choices = section.createDiv({ cls: 'blackboard-conversion-format-choices' });
    const markdownChoice = choices.createEl('label');
    const markdownInput = markdownChoice.createEl('input', {
      type: 'radio',
      attr: { name: 'preview-conversion-format', value: 'markdown' },
    });
    markdownInput.checked = this.format === 'markdown';
    markdownChoice.createSpan({ text: 'Markdown normal' });
    const cornellChoice = choices.createEl('label');
    const cornellInput = cornellChoice.createEl('input', {
      type: 'radio',
      attr: { name: 'preview-conversion-format', value: 'cornell' },
    });
    cornellInput.checked = this.format === 'cornell';
    cornellInput.disabled = !this.draft.cornell;
    cornellChoice.createSpan({ text: 'Cornell estructurado' });
    const note = section.createEl('p', { cls: 'blackboard-conversion-hint' });
    const updateNote = (): void => {
      note.textContent = this.format === 'cornell'
        ? 'Callouts [!title], [!cue] y [!summary] generados desde la geometría de la página.'
        : this.draft.cornell
          ? 'Texto sin callouts. La estructura Cornell sigue disponible si vuelves a cambiarla.'
          : 'Sin geometría Cornell en esta página: solo Markdown normal.';
    };
    updateNote();
    if (this.draft.cornell && this.draft.destination.mode === 'append') {
      const row = section.createEl('label', { cls: 'blackboard-conversion-class-option' });
      const input = row.createEl('input', { type: 'checkbox' });
      input.checked = this.addCornellClass;
      input.addEventListener('change', () => {
        this.addCornellClass = input.checked;
      });
      row.createSpan({
        text: 'Añadir `cornell-note` a cssclasses de la nota destino (modifica su front matter)',
      });
      section.createEl('p', {
        cls: 'blackboard-conversion-hint',
        text: 'La clase cornell-note es necesaria para el procesado cornell. Se conservan las demás propiedades; un front matter inválido cancela el guardado.',
      });
    }
    const changeFormat = (format: 'markdown' | 'cornell'): void => {
      this.format = format;
      updateNote();
      this.rebuild();
    };
    markdownInput.addEventListener('change', () => {
      if (markdownInput.checked) changeFormat('markdown');
    });
    cornellInput.addEventListener('change', () => {
      if (cornellInput.checked && this.draft.cornell) changeFormat('cornell');
    });
  }

  private buildRegionList(): void {
    const section = this.contentEl.createDiv({ cls: 'blackboard-conversion-section' });
    section.createEl('h3', { text: 'Regiones' });
    this.regionListEl = section.createDiv({ cls: 'blackboard-conversion-regions' });
    this.renderRegionList();
  }

  private renderRegionList(): void {
    const list = this.regionListEl;
    if (!list) return;
    list.empty();
    if (this.draft.cornell) {
      this.renderCornellRegionList(list);
      return;
    }
    const hint = list.createEl('p', {
      cls: 'blackboard-conversion-hint',
      text: 'Cambia la clasificación si el motor se equivocó y corrige el LaTeX de cada ecuación. El Markdown se regenera al instante.',
    });
    hint.addClass('blackboard-conversion-list-hint');
    for (const region of sortedRegions(this.draft.regions)) {
      const row = list.createDiv({ cls: 'blackboard-conversion-region' });
      row.createSpan({
        cls: 'blackboard-conversion-region-name',
        text: `${region.id} · ${region.strokeIds.length} ${region.strokeIds.length === 1 ? 'trazo' : 'trazos'}`,
      });
      const select = row.createEl('select');
      for (const option of KIND_OPTIONS) {
        select.createEl('option', { value: option.value, text: option.label });
      }
      select.value = this.kinds.get(region.id) ?? 'unknown';

      // Editable transcription: the engine's reading is a starting point, not a verdict.
      // Typing here only changes this region's math block; it never touches the strokes.
      const latexRow = list.createDiv({ cls: 'blackboard-conversion-latex' });
      const engineLatex = this.draft.document.regions
        .find((entry) => entry.regionId === region.id)?.content.latex ?? '';
      const input = latexRow.createEl('input', {
        type: 'text',
        cls: 'blackboard-conversion-latex-input',
        placeholder: 'LaTeX de esta región',
      });
      input.value = this.latexOverrides.get(region.id) ?? engineLatex;
      input.disabled = select.value !== 'math';
      input.addEventListener('input', () => {
        this.latexOverrides.set(region.id, input.value);
        this.rebuild();
      });

      select.addEventListener('change', () => {
        this.kinds.set(region.id, select.value as RegionKind);
        input.disabled = select.value !== 'math';
        this.rebuild();
        new Notice('Vista previa regenerada con la nueva clasificación.');
      });
    }
    if (this.draft.regions.length === 0) {
      list.createEl('p', { cls: 'blackboard-conversion-hint', text: 'La pizarra no tiene trazos.' });
    }
  }

  private renderCornellRegionList(list: HTMLElement): void {
    list.createEl('p', {
      cls: 'blackboard-conversion-hint blackboard-conversion-list-hint',
      text: 'Corrige la región, el orden, la asociación clave-desarrollo, el nivel del título y el texto. El Markdown se regenera al instante.',
    });
    const cues = this.cornellBlocks.filter((block) => block.region === 'cue');
    this.cornellBlocks.forEach((block, index) => {
      const row = list.createDiv({ cls: 'blackboard-conversion-region blackboard-conversion-cornell-block' });
      const head = row.createDiv({ cls: 'blackboard-conversion-cornell-head' });
      head.createSpan({
        cls: 'blackboard-conversion-region-name',
        text: `${block.blockId} · ${block.strokeIds.length} ${block.strokeIds.length === 1 ? 'trazo' : 'trazos'}${block.ambiguous ? ' · ambigua' : ''}`,
      });
      const order = head.createDiv({ cls: 'blackboard-conversion-order' });
      const up = order.createEl('button', { text: '↑' });
      up.disabled = index === 0;
      up.addEventListener('click', () => this.moveBlock(index, -1));
      const down = order.createEl('button', { text: '↓' });
      down.disabled = index === this.cornellBlocks.length - 1;
      down.addEventListener('click', () => this.moveBlock(index, 1));

      const controls = row.createDiv({ cls: 'blackboard-conversion-cornell-controls' });

      const regionSelect = controls.createEl('select');
      for (const option of CORNELL_REGION_OPTIONS) {
        regionSelect.createEl('option', { value: option.value, text: option.label });
      }
      regionSelect.value = block.region;
      regionSelect.addEventListener('change', () => {
        const region = regionSelect.value as CornellRegionKind;
        this.updateBlock(index, {
          region,
          cueId: region === 'cue' ? block.blockId : region === 'notes' ? block.cueId ?? null : null,
          headingLevel: region === 'header' ? block.headingLevel ?? 1 : undefined,
        });
        this.renderRegionList();
        this.rebuild();
      });

      if (block.region === 'header') {
        const headingSelect = controls.createEl('select');
        for (const option of HEADING_OPTIONS) {
          headingSelect.createEl('option', { value: String(option.value), text: option.label });
        }
        headingSelect.value = String(block.headingLevel ?? 1);
        headingSelect.addEventListener('change', () => {
          this.updateBlock(index, { headingLevel: Number(headingSelect.value) as CornellHeadingLevel });
          this.rebuild();
        });
      }

      if (block.region === 'notes') {
        const cueSelect = controls.createEl('select');
        cueSelect.createEl('option', { value: '', text: 'Sin clave' });
        for (const cue of cues) {
          cueSelect.createEl('option', { value: cue.blockId, text: `Clave ${cue.blockId}` });
        }
        cueSelect.value = block.cueId ?? '';
        cueSelect.addEventListener('change', () => {
          this.updateBlock(index, { cueId: cueSelect.value || null });
          this.rebuild();
        });
      }

      const kindSelect = controls.createEl('select');
      for (const option of KIND_OPTIONS) {
        kindSelect.createEl('option', { value: option.value, text: option.label });
      }
      kindSelect.value = block.kind;
      kindSelect.addEventListener('change', () => {
        this.updateBlock(index, { kind: kindSelect.value as RegionKind });
        this.rebuild();
      });

      const textarea = row.createEl('textarea', {
        cls: 'blackboard-conversion-cornell-text',
        attr: { rows: '2' },
      });
      textarea.value = block.text;
      textarea.addEventListener('input', () => {
        const text = textarea.value;
        this.updateBlock(index, {
          text,
          kind: text.trim() ? 'text' : block.kind === 'text' ? 'unknown' : block.kind,
        }, false);
        this.rebuild();
      });
    });
  }

  private moveBlock(index: number, delta: number): void {
    const target = index + delta;
    if (target < 0 || target >= this.cornellBlocks.length) return;
    const next = [...this.cornellBlocks];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    this.cornellBlocks = next.map((block, order) => ({ ...block, readingOrder: order }));
    this.renderRegionList();
    this.rebuild();
  }

  private updateBlock(index: number, patch: Partial<CornellBlockContent>, refreshList = true): void {
    const block = this.cornellBlocks[index];
    if (!block) return;
    this.cornellBlocks[index] = { ...block, ...patch };
    if (refreshList) this.renderRegionList();
  }

  private buildPreview(): void {
    const section = this.contentEl.createDiv({ cls: 'blackboard-conversion-section' });
    const header = section.createDiv({ cls: 'blackboard-conversion-preview-header' });
    header.createEl('h3', { text: 'Vista previa' });
    const toggle = header.createEl('button', { text: 'Editar Markdown' });
    toggle.addEventListener('click', () => {
      this.sourceVisible = !this.sourceVisible;
      this.sourceEl.toggleClass('blackboard-conversion-hidden', !this.sourceVisible);
      toggle.textContent = this.sourceVisible ? 'Ocultar Markdown' : 'Editar Markdown';
      if (this.sourceVisible) this.sourceEl.focus();
    });
    this.previewEl = section.createDiv({ cls: 'blackboard-conversion-preview-rendered markdown-rendered' });
    this.sourceEl = section.createEl('textarea', {
      cls: 'blackboard-conversion-preview blackboard-conversion-hidden',
    });
    this.sourceEl.addEventListener('input', () => {
      this.markdownSourceChanged();
    });
  }

  private buildDiagnostics(): void {
    const details = this.contentEl.createEl('details', { cls: 'blackboard-conversion-diagnostics' });
    details.createEl('summary', { text: 'Diagnóstico (no se guarda en la nota)' });
    this.diagnosticsEl = details.createDiv();
  }

  private buildActions(): void {
    const actions = this.contentEl.createDiv({ cls: 'blackboard-conversion-actions' });
    const cancel = actions.createEl('button', { text: 'Cancelar' });
    cancel.addEventListener('click', () => this.close());
    const save = actions.createEl('button', {
      text: this.draft.destination.mode === 'append' ? 'Insertar en nota' : 'Guardar nota',
    });
    save.addClass('mod-cta');
    save.addEventListener('click', () => { void (async () => {
      save.disabled = true;
      try {
        await this.writer.write(this.draft.destination, this.sourceEl.value, this.assets, {
          addCornellClass: this.addCornellClass && this.format === 'cornell',
          cornellMarkers: this.format === 'cornell',
        });
        new Notice(
          this.draft.destination.mode === 'append'
            ? `Contenido insertado en: ${this.draft.destination.notePath}`
            : `Nota creada: ${this.draft.destination.notePath}`,
        );
        const file = this.app.vault.getAbstractFileByPath(this.draft.destination.notePath);
        this.close();
        if (this.draft.destination.mode !== 'append' && file instanceof TFile) {
          await this.app.workspace.getLeaf(false).openFile(file);
        }
      } catch (error) {
        save.disabled = false;
        const message = error instanceof Error ? error.message : String(error);
        new Notice(`No se pudo guardar la conversión: ${message}`, 8000);
      }
    })(); });
  }

  private markdownSourceChanged(): void {
    // Manual edits do not change the region map, so the asset list stays as generated.
    this.previewEl.empty();
    void MarkdownRenderer.render(
      this.app,
      this.sourceEl.value,
      this.previewEl,
      this.draft.destination.notePath,
      this.component,
    );
  }

  private rebuild(): void {
    const rendered = this.renderStructured();
    this.assets = [...rendered.assets];
    this.sourceEl.value = rendered.markdown;
    this.previewEl.empty();
    void MarkdownRenderer.render(
      this.app,
      rendered.markdown,
      this.previewEl,
      this.draft.destination.notePath,
      this.component,
    );
    this.renderDiagnostics();
  }

  private renderStructured(): { markdown: string; assets: readonly OutputAsset[] } {
    if (!this.draft.cornell) {
      return renderConversion(this.draft, this.kinds, this.exporter, this.latexOverrides);
    }
    const blocks = [...this.cornellBlocks].sort((a, b) => a.readingOrder - b.readingOrder);
    const document = {
      geometry: this.draft.cornell.geometry,
      blocks,
      warnings: this.draft.cornell.warnings,
    };
    const body = this.format === 'cornell'
      ? assembleCornellMarkdown(document, blocks, this.draft.destination.assetFolder)
      : assemblePlainMarkdownFromCornell(
        document,
        blocks,
        this.draft.destination.assetFolder,
      );
    const markdown = this.format === 'cornell' && this.draft.destination.mode !== 'append'
      ? `${cornellFrontmatter()}${body}`
      : body;
    const regions = blocks.map((block, order) => ({
      id: block.blockId,
      bounds: block.bounds,
      strokeIds: block.strokeIds,
      kind: block.kind,
      readingOrder: order,
      cornellRegion: block.region,
      headingLevel: block.headingLevel,
      cueId: block.cueId ?? null,
      ambiguous: block.ambiguous,
    }));
    const classification = new Map(blocks.map((block) => [block.blockId, block.kind]));
    return {
      markdown,
      assets: buildRegionAssets(this.draft.snapshot, regions, classification, this.exporter),
    };
  }

  private renderDiagnostics(): void {
    this.diagnosticsEl.empty();
    const list = this.diagnosticsEl.createEl('dl');
    const pair = (term: string, value: string) => {
      list.createEl('dt', { text: term });
      list.createEl('dd', { text: value });
    };
    pair('Motor', `${this.draft.diagnostics.engineId}${this.draft.diagnostics.simulated ? ' (simulado)' : ''}`);
    pair('Formato', this.format === 'cornell' ? 'Cornell estructurado' : 'Markdown normal');
    pair('Huella', this.draft.diagnostics.fingerprint);
    pair('Trazos', String(this.draft.diagnostics.strokeCount));
    pair('Regiones', String(this.draft.diagnostics.regionCount));
    pair('Duración', `${this.draft.diagnostics.durationMs} ms`);
    const regions = this.diagnosticsEl.createDiv({ cls: 'blackboard-conversion-diagnostic-regions' });
    for (const region of this.draft.diagnostics.regions) {
      const corrected = this.cornellBlocks.find((block) => block.blockId === region.regionId);
      const kind = corrected?.kind ?? this.kinds.get(region.regionId) ?? region.kind;
      const parts = [
        region.regionId,
        kind,
        `${region.strokeCount} trazos`,
        `sugerida: ${region.engineKind}`,
      ];
      if (typeof region.confidence === 'number') parts.push(`confianza ${region.confidence.toFixed(2)}`);
      if (isGraphicKind(kind)) parts.push('exporta SVG');
      regions.createDiv({ text: parts.join(' · ') });
    }
    for (const warning of this.draft.diagnostics.warnings) {
      regions.createDiv({ cls: 'blackboard-conversion-diagnostic-warning', text: warning });
    }
  }
}

export class MarkdownDestinationModal extends FuzzySuggestModal<TFile> {
  private settled = false;

  constructor(app: App, private resolveSelection: (path: string | null) => void) {
    super(app);
    this.setPlaceholder('Selecciona explícitamente la nota Markdown destino');
  }

  getItems(): TFile[] {
    return this.app.vault.getMarkdownFiles();
  }

  getItemText(file: TFile): string {
    return file.path;
  }

  onChooseItem(file: TFile): void {
    this.settle(file.path);
  }

  onClose(): void {
    // SuggestModal closes before FuzzySuggestModal dispatches onChooseItem. Resolving null
    // synchronously here wins that race and discards the file the user just chose. Defer the
    // cancellation one microtask so onChooseItem can preserve the explicit path first.
    queueMicrotask(() => this.settle(null));
  }

  private settle(path: string | null): void {
    if (this.settled) return;
    this.settled = true;
    this.resolveSelection(path);
  }
}

function chooseMarkdownDestination(app: App): Promise<string | null> {
  return new Promise((resolve) => new MarkdownDestinationModal(app, resolve).open());
}

export class ConversionController {
  private active: AbortController | null = null;

  constructor(
    private app: App,
    private surfaces: SurfaceManager,
    private useCase: ConvertBlackboardUseCase | null,
    private writer: ObsidianConversionWriter,
    private exporter: RegionAssetExporter,
    private loadUseCase?: () => Promise<ConvertBlackboardUseCase | null>,
  ) {}

  /** Document of the focused window, so a popout converts its own drawing. */
  private activeDocument(): Document {
    if (typeof activeWindow !== 'undefined' && activeWindow?.document) return activeWindow.document;
    return this.app.workspace.containerEl.ownerDocument;
  }

  async start(surface?: DrawingSurface, scope: ConversionScope = 'full'): Promise<void> {
    if (this.active) {
      new Notice('Ya hay una conversión en curso.');
      return;
    }
    const controller = new AbortController();
    this.active = controller;
    let progress: ConversionProgressModal | null = null;
    try {
      // Convert only the drawing the request came from (the toolbar's bound surface), never a
      // drawing left open behind a note or in another pane.
      const target = surface
        ? this.surfaces.conversionTargetForSurface(surface)
        : this.surfaces.conversionTargetForDocument(this.activeDocument());
      const sourcePath = target?.getSourcePath() ?? '';
      if (!target || !sourcePath) {
        new Notice('Activa una pizarra Blackboard antes de convertir.');
        return;
      }
      // Capture before opening any modal: selection edits, tab changes or surface teardown
      // during OCR must not alter the vector input that the user requested.
      const capturedTarget = captureConversionTarget(target, scope);
      if (!capturedTarget) {
        new Notice(
          scope === 'selection'
            ? 'Selecciona al menos un trazo antes de convertir la selección.'
            : 'La superficie no contiene trazos para reconocer.',
        );
        return;
      }
      const suggestedDestination = capturedTarget.getDestinationNotePath?.() ?? null;
      const notePath = suggestedDestination ?? await chooseMarkdownDestination(this.app);
      if (!notePath) {
        new Notice('Conversión cancelada: no se seleccionó una nota Markdown destino.');
        return;
      }
      const guideMode = capturedTarget.getFile().pageGuide?.mode;
      const hasCornellGuide = guideMode === 'a4-cornell' || guideMode === 'letter-cornell';
      const format = hasCornellGuide
        ? await chooseConversionFormat(this.app, true)
        : 'auto';
      if (format === null) {
        new Notice('Conversión cancelada: no se seleccionó un formato de salida.');
        return;
      }
      const useCase = this.useCase ?? (this.loadUseCase ? await this.loadUseCase() : null);
      if (!useCase) {
        new Notice('No hay un motor local configurado. Revisa Ajustes → Blackboard → Recognition.');
        return;
      }
      const destination = this.writer.planInsertion(notePath, sourcePath);
      const progressModal = new ConversionProgressModal(this.app, controller);
      progress = progressModal;
      progressModal.open();
      const draft = await useCase.execute(
        capturedTarget,
        destination,
        controller.signal,
        (value) => progressModal.update(value),
        { format },
      );
      progressModal.finish();
      new MarkdownPreviewModal(this.app, draft, this.exporter, this.writer).open();
    } catch (error) {
      progress?.finish();
      if (error instanceof DOMException && error.name === 'AbortError') {
        new Notice('Conversión cancelada.');
      } else {
        const message = error instanceof Error ? error.message : String(error);
        new Notice(
          `No se pudo convertir ${scope === 'selection' ? 'la selección' : 'la pizarra'}: ${message}`,
          8000,
        );
      }
    } finally {
      this.active = null;
    }
  }
}
