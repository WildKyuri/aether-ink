import type { AppSettings, DocumentSummary, OpenDocument, SaveStatus } from '../shared/api';
import type { ConversionDraft, ConversionScope } from '../core/recognition';
import { DEFAULT_CORNELL_PROPORTIONS, type PageGuide, type PageGuideMode } from '../core/page-guide';
import { DEFAULT_PRECISION_INK } from '../core/precision-ink';
import { ToolManager } from '../core/tool-manager';
import { Editor } from './editor';
import { convertToMarkdown } from './conversion';
import { renderPreview } from './preview';
import { bindFloatingToolbar } from './floating-toolbar';

const el = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Falta el elemento #${id}`);
  return node as T;
};

const surface = el('surface');
const docList = el('doc-list');
const docRow = el<HTMLTemplateElement>('doc-row');
const appLayout = el('app');
const sidebarToggle = el('sidebar-toggle');
const titleLabel = el('doc-title');
const saveState = el('save-state');
const panButton = el('pan');
const toolbarCurrentTool = el('toolbar-current-tool');
const colorInput = el<HTMLInputElement>('color');
const sizeInput = el<HTMLInputElement>('size');
const sizeDot = el('size-dot');
const zoomLevel = el('zoom-level');
const guideSelect = el<HTMLSelectElement>('page-guide');
const renameDialog = el<HTMLDialogElement>('rename-dialog');
const renameName = el<HTMLInputElement>('rename-name');

const ocrDialog = el<HTMLDialogElement>('ocr-dialog');
const ocrPreview = el<HTMLTextAreaElement>('ocr-preview');
const ocrProgress = el('ocr-progress');
const ocrWarnings = el('ocr-warnings');
const ocrMeta = el('ocr-meta');
const ocrRun = el<HTMLButtonElement>('ocr-run');
const ocrGrouping = el<HTMLSelectElement>('ocr-math-grouping');
const ocrCancel = el<HTMLButtonElement>('ocr-cancel');
const ocrExport = el<HTMLButtonElement>('ocr-export');
const ocrCopy = el<HTMLButtonElement>('ocr-copy');
const ocrRendered = el('ocr-rendered');
const ocrReferences = el('ocr-references');
const ocrReferencesBox = el<HTMLDetailsElement>('ocr-references-box');

const settingsDialog = el<HTMLDialogElement>('settings-dialog');
const writingMode = el<HTMLSelectElement>('set-writing-mode');
const writingSmoothing = el<HTMLInputElement>('set-writing-smoothing');
const writingPressure = el<HTMLInputElement>('set-writing-pressure');
const settingsError = el('settings-error');
const ocrStatus = el('ocr-status');

const STATUS_LABEL: Record<SaveStatus, string> = {
  saved: 'Guardado',
  saving: 'Guardando…',
  error: 'Error al guardar',
  conflict: 'Conflicto: el archivo cambió fuera',
  readonly: 'Solo lectura',
  recovered: 'Recuperado de copia de seguridad',
};

let settings: AppSettings;
let current: OpenDocument | null = null;
let draft: ConversionDraft | null = null;
/** The document the draft belongs to; switching documents never rebinds an OCR result. */
let draftSource: { id: string; name: string } | null = null;
let draftReferences: Array<{ label: string; png: string }> = [];
let pendingSaves = 0;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let ocrAbort: AbortController | null = null;

const tools = new ToolManager();

const editor = new Editor(
  surface,
  {
    canEdit: () => !!current && !current.readonly,
    onChange: () => scheduleSave(),
    onToolChange: () => syncToolbar(),
    onSelectionChange: () => {},
    undo: () => editor.undo(),
    redo: () => editor.redo(),
    convertSelection: () => openOcr('selection'),
  },
  tools,
);

editor.engine.onScaleChange = (scale) => {
  zoomLevel.textContent = `${Math.round(scale * 100)} %`;
};

function setStatus(status: SaveStatus | 'idle', detail?: string): void {
  saveState.dataset.state = status;
  const label = detail ?? (status === 'idle' ? '—' : STATUS_LABEL[status]);
  saveState.title = saveState.textContent = label;
}

function scheduleSave(): void {
  if (!current || current.readonly) return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void commitSave();
  }, 400);
}

async function commitSave(): Promise<void> {
  const doc = current;
  if (!doc || doc.readonly) return;
  if (!doc.file) return;
  pendingSaves++;
  setStatus('saving');
  try {
    await window.aether.documents.save(doc.id, doc.token, JSON.stringify(editor.buildFile()));
  } catch (error) {
    setStatus('error', error instanceof Error ? error.message : String(error));
  } finally {
    pendingSaves--;
  }
}

async function flush(): Promise<void> {
  if (!current) return;
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
    await commitSave();
  }
  await window.aether.documents.flush(current.id);
}

function syncToolbar(): void {
  const tool = tools.activeTool;
  const pan = editor.handActive;
  let activeButton: HTMLElement = panButton;
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-tool]')) {
    const pressed = !pan && button.dataset.tool === tool;
    button.setAttribute('aria-pressed', String(pressed));
    if (pressed) activeButton = button;
  }
  panButton.setAttribute('aria-pressed', String(pan));
  const selecting = tool === 'selection';
  const lasso = el('selection-lasso');
  el('ink-controls').hidden = selecting;
  lasso.hidden = !selecting;
  lasso.setAttribute('aria-pressed', String(editor.selection.lasso));
  toolbarCurrentTool.textContent = selecting && editor.selection.lasso && !pan
    ? 'Lazo' : activeButton.getAttribute('aria-label');
  colorInput.disabled = pan || (tool !== 'pen' && tool !== 'highlighter');
  sizeInput.disabled = pan || tool === 'selection';
  colorInput.value = tools.activeColor;
  sizeInput.min = tool === 'pen' ? '0.5' : '2';
  sizeInput.max = tool === 'pen' ? '64' : '128';
  sizeInput.value = String(tools.activeSize);
  sizeDot.style.setProperty('--dot-size', `${Math.max(2, Math.min(tools.activeSize, 14))}px`);
}

function toggleSidebar(): void {
  const collapsed = appLayout.classList.toggle('sidebar-collapsed');
  const label = collapsed ? 'Expandir biblioteca' : 'Contraer biblioteca';
  sidebarToggle.setAttribute('aria-expanded', String(!collapsed));
  sidebarToggle.setAttribute('aria-label', label);
  sidebarToggle.title = `${label} (Ctrl+B)`;
  sidebarToggle.focus();
}

function guideFor(mode: PageGuideMode): PageGuide {
  return {
    mode,
    visible: true,
    cornell: { ...DEFAULT_CORNELL_PROPORTIONS },
  };
}

async function applyDocument(doc: OpenDocument): Promise<void> {
  current = doc;
  editor.selection.clearSelection();
  editor.open(doc.file);
  guideSelect.value = doc.file.pageGuide?.mode ?? 'free';
  titleLabel.title = titleLabel.textContent = doc.name;
  document.title = `${doc.name} — Aether Ink`;
  if (doc.readonly && doc.recovery) {
    const accepted = window.confirm(
      `Se recuperó una copia de seguridad (${doc.recovery.strokeCount} trazos, ` +
      `${new Date(doc.recovery.savedAt).toLocaleString()}).\n\n` +
      '¿Usar esta copia y seguir editando el documento?',
    );
    if (accepted) {
      await window.aether.documents.confirmRecovery(doc.id, doc.token);
      doc = { ...doc, readonly: false, recovery: null };
      current = doc;
    }
  }
  surface.style.visibility = '';
  surface.style.pointerEvents = doc.readonly ? 'none' : '';
  if (doc.readonly) {
    setStatus('readonly', doc.warnings[0] ?? 'Solo lectura: no se sobrescribirá el archivo.');
  } else {
    setStatus('saved');
  }
  void refreshList();
}

async function openDocument(id: string): Promise<void> {
  await flush();
  const doc = await window.aether.documents.open(id);
  await applyDocument(doc);
}

async function refreshList(): Promise<void> {
  const docs = await window.aether.documents.list();
  docList.replaceChildren();
  for (const doc of docs) {
    docList.appendChild(listItem(doc));
  }
}

function listItem(doc: DocumentSummary): HTMLLIElement {
  const item = docRow.content.querySelector('li')!.cloneNode(true) as HTMLLIElement;
  const open = item.querySelector<HTMLButtonElement>('.doc-open')!;
  const more = item.querySelector<HTMLButtonElement>('.doc-more')!;
  const menu = item.querySelector<HTMLElement>('.doc-menu')!;
  const menuLabel = `Acciones de ${doc.name}`;
  more.setAttribute('aria-label', menuLabel);
  menu.setAttribute('aria-label', menuLabel);
  more.popoverTargetElement = menu;
  const anchor = `--document-${CSS.escape(doc.id)}`;
  more.style.setProperty('anchor-name', anchor);
  menu.style.setProperty('position-anchor', anchor);
  item.addEventListener('contextmenu', (event) => {
    if (menu.contains(event.target as Node)) return;
    event.preventDefault();
    if (!menu.matches(':popover-open')) {
      more.focus();
      more.click();
    }
  });

  if (current?.id === doc.id) {
    item.classList.add('selected');
    open.setAttribute('aria-current', 'true');
  }
  open.querySelector('span')!.textContent = doc.name;
  open.title = doc.name;
  open.addEventListener('click', () => {
    void openDocument(doc.id).catch((error) => setStatus('error', String(error)));
  });

  menu.querySelector('[data-action="rename"]')!.addEventListener('click', () => {
    menu.hidePopover();
    renameName.value = doc.name;
    renameDialog.returnValue = '';
    renameDialog.addEventListener('close', () => {
      if (renameDialog.returnValue !== 'rename') return;
      const name = renameName.value.trim();
      if (!name || name === doc.name) return;
      void (async () => {
        if (current?.id === doc.id) await flush();
        await window.aether.documents.rename(doc.id, name);
        if (current?.id === doc.id) {
          const reopened = await window.aether.documents.open(doc.id);
          await applyDocument(reopened);
        } else {
          await refreshList();
        }
      })().catch((error) => setStatus('error', String(error)));
    }, { once: true });
    renameDialog.showModal();
    renameName.select();
  });

  menu.querySelector('[data-action="reveal"]')!.addEventListener('click', () => {
    menu.hidePopover();
    void window.aether.documents.reveal(doc.id).catch((error) => setStatus('error', String(error)));
  });

  menu.querySelector('[data-action="trash"]')!.addEventListener('click', () => {
    menu.hidePopover();
    if (!window.confirm(`¿Mover "${doc.name}" a la papelera?`)) return;
    void (async () => {
      await window.aether.documents.moveToTrash(doc.id);
      if (current?.id === doc.id) {
        current = null;
        const next = (await window.aether.documents.list())[0];
        if (next) await openDocument(next.id);
        else {
          titleLabel.title = titleLabel.textContent = 'Sin documento';
          document.title = 'Aether Ink';
          surface.style.visibility = 'hidden';
          setStatus('idle');
        }
      }
      await refreshList();
    })().catch((error) => setStatus('error', String(error)));
  });

  return item;
}

function openOcr(scope?: ConversionScope): void {
  if (!current) return;
  if (current.readonly) {
    setStatus('readonly', 'El documento es de solo lectura; no se puede convertir.');
    return;
  }
  ocrAbort?.abort();
  ocrAbort = null;
  ocrRun.disabled = false;
  ocrCancel.hidden = true;
  const chosen: ConversionScope = scope ?? (editor.hasSelection() ? 'selection' : 'full');
  for (const radio of ocrDialog.querySelectorAll<HTMLInputElement>('input[name="scope"]')) {
    radio.checked = radio.value === chosen;
  }
  ocrPreview.value = '';
  ocrWarnings.hidden = true;
  ocrWarnings.textContent = '';
  ocrMeta.textContent = '';
  ocrExport.disabled = true;
  ocrCopy.disabled = true;
  ocrRendered.replaceChildren();
  draftReferences = [];
  renderReferences();
  ocrProgress.textContent = 'Listo. El texto se puede editar antes de exportar.';
  draft = null;
  draftSource = null;
  // Non-modal: the panel never blocks the canvas, so editing can continue during OCR.
  if (!ocrDialog.open) ocrDialog.show();
}

function draftMarkdown(): string {
  return ocrPreview.value.trim();
}

function paintPreview(): void {
  ocrRendered.innerHTML = renderPreview(ocrPreview.value, draft?.assets ?? []);
  ocrCopy.disabled = !draftMarkdown();
}

function renderReferences(): void {
  ocrReferences.replaceChildren();
  for (const reference of draftReferences) {
    const figure = document.createElement('figure');
    const image = document.createElement('img');
    image.src = `data:image/png;base64,${reference.png}`;
    image.alt = `Imagen procesada de ${reference.label}`;
    const caption = document.createElement('figcaption');
    caption.textContent = reference.label;
    figure.append(image, caption);
    ocrReferences.append(figure);
  }
  ocrReferencesBox.hidden = draftReferences.length === 0;
  ocrReferencesBox.open = false;
}

function captureReference(label: string, png: string): void {
  if (draftReferences.length >= 24) return;
  draftReferences.push({ label, png });
  renderReferences();
}

function selectedScope(): ConversionScope {
  const checked = ocrDialog.querySelector<HTMLInputElement>('input[name="scope"]:checked');
  return checked?.value === 'selection' ? 'selection' : 'full';
}

async function runOcr(): Promise<void> {
  if (!current || ocrAbort) return;
  if (selectedScope() === 'selection' && !editor.hasSelection()) {
    ocrProgress.textContent = 'No hay trazos seleccionados.';
    return;
  }
  const doc = current;
  const controller = new AbortController();
  ocrAbort = controller;
  ocrRun.disabled = true;
  ocrCancel.hidden = false;
  ocrExport.disabled = true;
  ocrCopy.disabled = true;
  ocrWarnings.hidden = true;
  ocrMeta.textContent = '';
  draftReferences = [];
  renderReferences();
  ocrProgress.textContent = 'Preparando la imagen…';
  const active = () => ocrAbort === controller && ocrDialog.open;
  try {
    const result = await convertToMarkdown(
      {
        documentId: doc.id, documentName: doc.name, editor, scope: selectedScope(),
        mathGrouping: ocrGrouping.value === 'separate' ? 'separate' : 'auto',
      },
      controller.signal,
      (message) => { if (active()) ocrProgress.textContent = message; },
      (label, png) => { if (active()) captureReference(label, png); },
    );
    if (!active()) return;
    controller.signal.throwIfAborted();
    draft = result;
    draftSource = { id: doc.id, name: doc.name };
    ocrPreview.value = result.markdown;
    paintPreview();
    const warnings = result.diagnostics.warnings;
    if (warnings.length > 0) {
      ocrWarnings.textContent = warnings.join('\n');
      ocrWarnings.hidden = false;
    }
    ocrMeta.textContent =
      `${result.format === 'cornell' ? 'Cornell' : 'Markdown'} · ${result.diagnostics.strokeCount} trazos · ` +
      `${result.regions.length} región(es) · ${(result.diagnostics.durationMs / 1000).toFixed(1)} s · ` +
      `origen: ${doc.name}`;
    const incomplete = result.diagnostics.regions.some((region) => region.kind === 'unknown');
    ocrProgress.textContent = incomplete
      ? 'Reconocimiento terminado con regiones pendientes. Revisa los avisos antes de exportar.'
      : 'Reconocimiento terminado. Revisa y edita el texto.';
    ocrExport.disabled = false;
    ocrCopy.disabled = !draftMarkdown();
  } catch (error) {
    if (!active()) return;
    const aborted = error instanceof DOMException && error.name === 'AbortError';
    ocrProgress.textContent = aborted
      ? 'Reconocimiento cancelado.'
      : `Error: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    if (ocrAbort === controller) {
      ocrAbort = null;
      ocrRun.disabled = false;
      ocrCancel.hidden = true;
    }
  }
}

async function copyMarkdown(): Promise<void> {
  const markdown = ocrPreview.value;
  if (!markdown.trim()) {
    ocrProgress.textContent = 'El Markdown está vacío; no hay nada que copiar.';
    return;
  }
  try {
    await navigator.clipboard.writeText(markdown);
    ocrProgress.textContent = 'Markdown copiado al portapapeles.';
  } catch (error) {
    ocrProgress.textContent = `No se pudo copiar: ${error instanceof Error ? error.message : String(error)}`;
  }
}

async function exportDraft(): Promise<void> {
  const exportedDraft = draft;
  const source = draftSource;
  if (!exportedDraft || !source) return;
  const markdown = ocrPreview.value.trim();
  if (!markdown) {
    ocrProgress.textContent = 'El Markdown está vacío; no se exportó nada.';
    return;
  }
  try {
    const folder = await window.aether.export.pickFolder();
    if (!folder) return;
    const result = await window.aether.export.markdown({
      documentName: source.name,
      markdown,
      assetFolder: exportedDraft.destination.assetFolder,
      assets: exportedDraft.assets.map((asset) => ({
        fileName: asset.fileName,
        mimeType: 'image/svg+xml' as const,
        data: typeof asset.data === 'string' ? asset.data : '',
      })),
      folder,
    });
    if (result && draft === exportedDraft && !ocrAbort) {
      ocrMeta.textContent = `Exportado: ${result.notePath}`;
      ocrProgress.textContent = 'Nota exportada. Los recursos SVG quedaron junto a ella.';
    }
  } catch (error) {
    if (draft === exportedDraft && !ocrAbort) {
      ocrProgress.textContent = `Error al exportar: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
}

function fillSettings(): void {
  el<HTMLInputElement>('set-url').value = settings.ollamaBaseUrl;
  el<HTMLInputElement>('set-model').value = settings.ollamaModel;
  el<HTMLInputElement>('set-timeout').value = String(settings.ollamaTimeoutSeconds);
  el<HTMLInputElement>('set-retries').value = String(settings.ollamaMaxRetries);
  writingMode.value = settings.writingMode;
  writingSmoothing.value = String(settings.writingSmoothing);
  writingPressure.value = String(settings.writingPressureCurve);
  syncWritingFields();
}

function syncWritingFields(): void {
  writingSmoothing.disabled = writingPressure.disabled = writingMode.value === 'classic';
}

function applyWritingSettings(): void {
  editor.writingInk = settings.writingMode === 'classic' ? undefined : {
    version: 1, smoothing: settings.writingSmoothing, pressureCurve: settings.writingPressureCurve,
  };
}

async function checkOcr(): Promise<void> {
  ocrStatus.textContent = 'Comprobando Ollama…';
  try {
    const status = await window.aether.ocr.status();
    ocrStatus.textContent = status.available
      ? `Ollama disponible. Modelo: ${status.model}.`
      : `OCR no disponible: ${status.error ?? 'modelo ausente'}`;
  } catch (error) {
    ocrStatus.textContent = `No se pudo comprobar Ollama: ${String(error)}`;
  }
}

function bindUi(): void {
  bindFloatingToolbar(el('drawing-area'), el('writing-toolbar'), el('view-toolbar'), surface);
  sidebarToggle.addEventListener('click', toggleSidebar);
  panButton.addEventListener('click', () => {
    editor.setPanMode(!editor.panMode);
  });

  el('new-doc').addEventListener('click', () => {
    void (async () => {
      const summary = await window.aether.documents.create('Pizarra');
      await refreshList();
      await openDocument(summary.id);
    })().catch((error) => setStatus('error', String(error)));
  });

  el('import-doc').addEventListener('click', () => {
    void (async () => {
      const summary = await window.aether.documents.import();
      if (!summary) return;
      await refreshList();
      await openDocument(summary.id);
    })().catch((error) => setStatus('error', String(error)));
  });

  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-tool]')) {
    button.addEventListener('click', () => {
      const tool = button.dataset.tool as 'selection' | 'pen' | 'highlighter' | 'eraser';
      if (tool === 'selection') editor.selection.lasso = false;
      editor.setTool(tool);
    });
  }
  el('selection-lasso').addEventListener('click', () => {
    editor.selection.interrupt();
    editor.selection.lasso = !editor.selection.lasso;
    syncToolbar();
    surface.focus({ preventScroll: true });
  });

  colorInput.addEventListener('change', () => {
    tools.setColor(colorInput.value);
    void window.aether.settings.update({ penColor: tools.penColor, highlighterColor: tools.highlighterColor });
  });
  sizeInput.addEventListener('change', () => {
    const value = Number(sizeInput.value);
    if (Number.isFinite(value) && value >= Number(sizeInput.min) && value <= Number(sizeInput.max)) {
      tools.setSize(value);
      const patch = tools.activeTool === 'pen'
        ? { penSize: value }
        : tools.activeTool === 'highlighter'
          ? { highlighterSize: value }
          : { eraserSize: value };
      void window.aether.settings.update(patch);
    }
    syncToolbar();
  });

  el('undo').addEventListener('click', () => editor.undo());
  el('redo').addEventListener('click', () => editor.redo());
  el('zoom-in').addEventListener('click', () => editor.zoomIn());
  el('zoom-out').addEventListener('click', () => editor.zoomOut());
  el('zoom-reset').addEventListener('click', () => editor.resetView());

  guideSelect.addEventListener('change', () => {
    if (!current) return;
    editor.setPageGuide(guideFor(guideSelect.value as PageGuideMode));
  });

  el('clear').addEventListener('click', () => {
    if (!current) return;
    if (!window.confirm('¿Borrar todos los trazos de esta pizarra?')) return;
    editor.clearAll();
  });

  el('ocr').addEventListener('click', () => openOcr());

  el('export').addEventListener('click', () => {
    if (draft) {
      void exportDraft();
      return;
    }
    openOcr();
  });

  el('settings').addEventListener('click', () => {
    settingsError.hidden = true;
    fillSettings();
    settingsDialog.showModal();
    void checkOcr();
  });

  writingMode.addEventListener('change', syncWritingFields);
  el('settings-reset-writing').addEventListener('click', () => {
    writingMode.value = 'precision';
    writingSmoothing.value = String(DEFAULT_PRECISION_INK.smoothing);
    writingPressure.value = String(DEFAULT_PRECISION_INK.pressureCurve);
    syncWritingFields();
  });
  el('settings-save').addEventListener('click', () => {
    settingsError.hidden = true;
    if (!writingSmoothing.reportValidity() || !writingPressure.reportValidity()) return;
    void (async () => {
      settings = await window.aether.settings.update({
        writingMode: writingMode.value === 'classic' ? 'classic' : 'precision',
        writingSmoothing: writingSmoothing.valueAsNumber,
        writingPressureCurve: writingPressure.valueAsNumber,
        ollamaBaseUrl: el<HTMLInputElement>('set-url').value.trim(),
        ollamaModel: el<HTMLInputElement>('set-model').value.trim(),
        ollamaTimeoutSeconds: Number(el<HTMLInputElement>('set-timeout').value),
        ollamaMaxRetries: Number(el<HTMLInputElement>('set-retries').value),
      });
      applyWritingSettings();
      fillSettings();
      await checkOcr();
    })().catch((error) => {
      settingsError.textContent = `No se guardaron los ajustes: ${String(error)}`;
      settingsError.hidden = false;
    });
  });

  ocrDialog.addEventListener('close', () => { if (!ocrDialog.open) ocrAbort?.abort(); });
  ocrDialog.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.defaultPrevented) {
      event.preventDefault();
      ocrDialog.close();
    }
  });
  ocrPreview.addEventListener('input', paintPreview);
  ocrRendered.addEventListener('click', (event) => {
    const anchor = (event.target as Element | null)?.closest('a');
    if (anchor) event.preventDefault();
  });
  ocrRun.addEventListener('click', () => { void runOcr(); });
  ocrCancel.addEventListener('click', () => ocrAbort?.abort());
  ocrCopy.addEventListener('click', () => { void copyMarkdown(); });
  ocrExport.addEventListener('click', () => { void exportDraft(); });

  document.addEventListener('keydown', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (event.defaultPrevented || document.querySelector('dialog[open]:modal') ||
        target?.closest('input, textarea, select, [contenteditable="true"]')) return;
    const mod = event.ctrlKey || event.metaKey;
    if (mod && event.key.toLowerCase() === 'b') {
      event.preventDefault();
      if (!event.repeat) toggleSidebar();
      return;
    }
    if (mod && event.key.toLowerCase() === 's') {
      event.preventDefault();
      void flush();
      return;
    }
    if (mod && event.key.toLowerCase() === 'n') {
      event.preventDefault();
      el('new-doc').click();
      return;
    }
    if (mod && event.shiftKey && event.key.toLowerCase() === 'o') {
      event.preventDefault();
      openOcr();
      return;
    }
    if (mod && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      if (event.shiftKey) editor.redo();
      else editor.undo();
      return;
    }
    if (mod && event.key.toLowerCase() === 'y') {
      event.preventDefault();
      editor.redo();
      return;
    }
    if (!mod && !event.altKey && !event.shiftKey) {
      const key = event.key.toLowerCase();
      const mapped = { v: 'selection', l: 'selection', 1: 'pen', 2: 'eraser', 3: 'highlighter' } as const;
      const tool = mapped[key as keyof typeof mapped];
      if (tool) {
        event.preventDefault();
        if (event.repeat) return;
        if (tool === 'selection') {
          editor.selection.interrupt();
          editor.selection.lasso = key === 'l' && (tools.activeTool !== 'selection' || !editor.selection.lasso);
        }
        editor.setTool(tool);
        surface.focus({ preventScroll: true });
      }
    }
  });

  window.addEventListener('beforeunload', () => {
    void flush();
  });

  window.aether.documents.onSaveState((event) => {
    if (!current || event.id !== current.id) return;
    if (event.error && (event.status === 'error' || event.status === 'conflict')) {
      setStatus(event.status, event.error);
      return;
    }
    setStatus(event.status);
  });

  window.aether.documents.onExternalChange((payload) => {
    if (!current || payload.id !== current.id) return;
    if (pendingSaves > 0) return;
    editor.reload(payload.file);
  });
}

async function boot(): Promise<void> {
  settings = await window.aether.settings.get();
  applyWritingSettings();
  tools.setDefaults({
    activeTool: 'pen',
    penColor: settings.penColor,
    penSize: settings.penSize,
    highlighterColor: settings.highlighterColor,
    highlighterSize: settings.highlighterSize,
    eraserSize: settings.eraserSize,
  });
  syncToolbar();
  bindUi();

  let docs = await window.aether.documents.list();
  if (docs.length === 0) {
    await window.aether.documents.create('Pizarra');
    docs = await window.aether.documents.list();
  }
  const preferred = docs.find((doc) => doc.id === settings.lastDocumentId) ?? docs[0];
  if (preferred) await openDocument(preferred.id);
  await refreshList();
}

void boot().catch((error) => {
  setStatus('error', error instanceof Error ? error.message : String(error));
  console.error('[aether-ink] fallo al iniciar', error);
});
