import type {
  AppSettings,
  BoardSummary,
  FolderSummary,
  LibraryTree,
  NotebookPageInfo,
  NotebookSummary,
  OpenDocument,
  OpenPage,
  SaveStatus,
} from '../shared/api';
import type { BlackboardFile } from '../core/entities';
import type { ConversionDraft, MathGrouping } from '../core/recognition';
import { cornellFrontmatter } from '../core/recognition/cornell-assembler';
import { DEFAULT_CORNELL_PROPORTIONS, type PageGuide, type PageGuideMode, type PageRuling } from '../core/page-guide';
import type { ViewTransform } from '../core/geometry';
import type { StrokeManager } from '../core/stroke-manager';
import { DEFAULT_PRECISION_INK } from '../core/precision-ink';
import { exportSvg } from '../core/export-service';
import { ToolManager } from '../core/tool-manager';
import { Editor } from './editor';
import { convertToMarkdown, convertFileToMarkdown } from './conversion';
import { convertNotebookPages, mergeNotebookPages } from './notebook-ocr';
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
const notebookRow = el<HTMLTemplateElement>('notebook-row');
const folderRow = el<HTMLTemplateElement>('folder-row');
const pageRow = el<HTMLTemplateElement>('page-row');
const appLayout = el('app');
const sidebarToggle = el('sidebar-toggle');
const titleLabel = el('doc-title');
const pageTitle = el('page-title');
const saveState = el('save-state');
const panButton = el('pan');
const toolbarCurrentTool = el('toolbar-current-tool');
const colorInput = el<HTMLInputElement>('color');
const sizeInput = el<HTMLInputElement>('size');
const sizeDot = el('size-dot');
const zoomLevel = el('zoom-level');
const guideSelect = el<HTMLSelectElement>('page-guide');
const rulingSelect = el<HTMLSelectElement>('page-ruling');
const renameDialog = el<HTMLDialogElement>('rename-dialog');
const renameName = el<HTMLInputElement>('rename-name');
const renameTitle = el('rename-title');
const searchInput = el<HTMLInputElement>('library-search');
const pagePanel = el('page-panel');
const pageList = el('page-list');
const pageIndicator = el('page-indicator');
const pageNav = el('page-nav');
const pagePrev = el<HTMLButtonElement>('page-prev');
const pageNext = el<HTMLButtonElement>('page-next');
const pagePanelOpen = el<HTMLButtonElement>('page-panel-open');
const pageRestore = el<HTMLButtonElement>('page-restore');
const transferDialog = el<HTMLDialogElement>('transfer-dialog');
const transferTitle = el('transfer-title');
const transferTarget = el<HTMLSelectElement>('transfer-target');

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
const ocrExportPages = el<HTMLInputElement>('ocr-export-pages');
const ocrExportPagesBox = el('ocr-export-pages-box');
const ocrPagePreview = el<HTMLSelectElement>('ocr-page-preview');
const ocrPagePreviewBox = el('ocr-page-preview-box');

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

const LAST_OPEN = 'aether-ink:last-open';
const LAST_PAGES = 'aether-ink:last-pages';
const COLLAPSED_FOLDERS = 'aether-ink:collapsed-folders';
const PAGE_PANEL = 'aether-ink:page-panel-collapsed';

interface NotebookContext {
  id: string;
  name: string;
  pages: NotebookPageInfo[];
}

interface PageResult {
  id: string;
  name: string;
  position: number;
  markdown: string;
  assets: ConversionDraft['assets'];
  assetFolder: string;
  format: ConversionDraft['format'];
}

interface NotebookDraft {
  kind: 'notebook';
  notebookId: string;
  name: string;
  markdown: string;
  pages: PageResult[];
  assets: ConversionDraft['assets'];
  incomplete: boolean;
  canCombine: boolean;
  warnings: string[];
  strokeCount: number;
  durationMs: number;
  regions: number;
}

type Draft = (ConversionDraft & { kind: 'single' }) | NotebookDraft;

let settings: AppSettings;
let tree: LibraryTree = { folders: [], boards: [], notebooks: [] };
let current: OpenDocument | OpenPage | null = null;
let notebook: NotebookContext | null = null;
let activePageId: string | null = null;
let draft: Draft | null = null;
/** The document the draft belongs to; switching documents never rebinds an OCR result. */
let draftSource: { id: string; name: string } | null = null;
let draftReferences: Array<{ label: string; png: string }> = [];
let pendingSaves = 0;
let saveRequest = Promise.resolve();
let saveRejected = false;
let editorPaused = false;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let ocrAbort: AbortController | null = null;
const thumbnails = new Map<string, string>();
const thumbnailJobs = new Set<string>();
let panelCollapsed = localStorage.getItem(PAGE_PANEL) === '1';
/** Pan/zoom survives page switches inside a session, keyed by document id. */
const views = new Map<string, ViewTransform>();
const histories = new Map<string, StrokeManager>();

const tools = new ToolManager();

const editor = new Editor(
  surface,
  {
    canEdit: () => !!current && !current.readonly && !editorPaused,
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

function isPage(doc: OpenDocument | OpenPage | null): doc is OpenPage {
  return !!doc && 'kind' in doc && doc.kind === 'page';
}

function lastPages(): Record<string, string> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(LAST_PAGES) ?? '{}');
    return value && typeof value === 'object' ? value as Record<string, string> : {};
  } catch {
    return {};
  }
}

function rememberPage(notebookId: string, pageId: string): void {
  const map = lastPages();
  map[notebookId] = pageId;
  localStorage.setItem(LAST_PAGES, JSON.stringify(map));
  localStorage.setItem(LAST_OPEN, JSON.stringify({ kind: 'page', id: notebookId, pageId }));
}

function rememberBoard(id: string): void {
  localStorage.setItem(LAST_OPEN, JSON.stringify({ kind: 'board', id }));
}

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
    queueSave();
  }, 400);
}

function queueSave(): void {
  const doc = current;
  if (!doc || doc.readonly) return;
  const json = JSON.stringify(editor.buildFile());
  pendingSaves++;
  setStatus('saving');
  saveRequest = saveRequest.then(async () => {
    await window.aether.documents.save(doc.id, doc.token, json);
    saveRejected = false;
  }).catch((error) => {
    saveRejected = true;
    setStatus('error', String(error));
  }).finally(() => {
    pendingSaves--;
  });
}

async function flush(): Promise<void> {
  const doc = current;
  if (!doc) return;
  if (saveTimer || saveRejected) {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    queueSave();
  }
  await saveRequest;
  if (saveRejected) throw new Error('El guardado fue rechazado.');
  await window.aether.documents.flush(doc.id);
}

async function withPausedEditor<T>(run: () => Promise<T>): Promise<T> {
  if (editorPaused) throw new Error('Espera a que termine la operación sobre el documento.');
  editor.interruptInput();
  editorPaused = true;
  try {
    await flush();
    return await run();
  } finally {
    editorPaused = false;
  }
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

function guideFor(mode: PageGuideMode, ruling: PageRuling): PageGuide {
  return {
    mode,
    visible: true,
    ruling,
    cornell: { ...DEFAULT_CORNELL_PROPORTIONS },
  };
}

function applyChrome(doc: OpenDocument | OpenPage): void {
  if (isPage(doc)) {
    notebook = { id: doc.notebookId, name: doc.notebookName, pages: [...doc.pages] };
    activePageId = doc.id;
    appLayout.classList.add('has-pages');
    const index = notebook.pages.findIndex((page) => page.id === doc.id);
    titleLabel.title = titleLabel.textContent = doc.notebookName;
    document.title = `${doc.notebookName} — Aether Ink`;
    pageTitle.hidden = false;
    pageTitle.textContent = `Página ${index + 1} — ${doc.name}`;
    pageNav.hidden = false;
    pageIndicator.textContent = `${index + 1} / ${notebook.pages.length}`;
    pagePrev.disabled = index <= 0;
    pageNext.disabled = index < 0 || index >= notebook.pages.length - 1;
    applyPanelState();
    renderPages();
    void refreshThumbnails();
    rememberPage(doc.notebookId, doc.id);
  } else {
    notebook = null;
    activePageId = null;
    appLayout.classList.remove('has-pages');
    pagePanel.hidden = true;
    pagePanelOpen.hidden = true;
    pageTitle.hidden = true;
    pageTitle.textContent = '';
    pageNav.hidden = true;
    titleLabel.title = titleLabel.textContent = doc.name;
    document.title = `${doc.name} — Aether Ink`;
    rememberBoard(doc.id);
  }
}

function applyPanelState(): void {
  if (!notebook) return;
  appLayout.classList.toggle('page-panel-collapsed', panelCollapsed);
  pagePanel.hidden = panelCollapsed;
  pagePanelOpen.hidden = !panelCollapsed;
}

async function applyDocument(doc: OpenDocument | OpenPage): Promise<void> {
  if (current) {
    views.set(current.id, editor.engine.getViewTransform());
    if (isPage(current)) histories.set(current.id, editor.engine.strokeManager);
  }
  current = doc;
  editor.selection.clearSelection();
  const history = histories.get(doc.id);
  histories.delete(doc.id);
  const sameStrokes = history && JSON.stringify(history.strokes) === JSON.stringify(doc.file.strokes);
  editor.open(doc.file, sameStrokes ? history : undefined, views.get(doc.id));
  guideSelect.value = doc.file.pageGuide?.mode ?? 'free';
  rulingSelect.value = doc.file.pageGuide?.ruling ?? 'none';
  applyChrome(doc);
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
      setStatus('saving');
      await window.aether.documents.flush(doc.id);
    }
  }
  surface.style.visibility = '';
  surface.style.pointerEvents = doc.readonly ? 'none' : '';
  if (doc.readonly) {
    setStatus('readonly', doc.warnings[0] ?? 'Solo lectura: no se sobrescribirá el archivo.');
  } else {
    setStatus('saved');
  }
  void refreshTree();
}

async function openDocument(id: string): Promise<void> {
  await withPausedEditor(async () => applyDocument(await window.aether.documents.open(id)));
}

async function openPage(notebookId: string, pageId: string): Promise<void> {
  await withPausedEditor(async () => applyDocument(await window.aether.notebooks.openPage(notebookId, pageId)));
}

async function openNotebook(id: string): Promise<void> {
  await withPausedEditor(async () => {
    const { pages } = await window.aether.notebooks.open(id);
    const remembered = lastPages()[id];
    const target = pages.find((page) => page.id === remembered && page.available) ??
      pages.find((page) => page.available) ?? pages[0] ?? await window.aether.notebooks.addPage(id);
    await applyDocument(await window.aether.notebooks.openPage(id, target.id));
  });
}

async function refreshTree(): Promise<void> {
  try {
    tree = await window.aether.library.tree();
    renderTree();
  } catch (error) {
    setStatus('error', String(error));
  }
}

function collapsedFolders(): Set<string> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(COLLAPSED_FOLDERS) ?? '[]');
    return new Set(Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

function saveCollapsedFolders(set: Set<string>): void {
  localStorage.setItem(COLLAPSED_FOLDERS, JSON.stringify([...set]));
}

function renderTree(): void {
  const query = searchInput.value.trim().toLowerCase();
  docList.replaceChildren();
  if (query) {
    const matches: Array<{ kind: 'board' | 'notebook' | 'folder'; entry: BoardSummary | NotebookSummary | FolderSummary }> = [];
    for (const folder of tree.folders) {
      if (folder.name.toLowerCase().includes(query)) matches.push({ kind: 'folder', entry: folder });
    }
    for (const item of tree.notebooks) {
      if (item.name.toLowerCase().includes(query)) matches.push({ kind: 'notebook', entry: item });
    }
    for (const item of tree.boards) {
      if (item.name.toLowerCase().includes(query)) matches.push({ kind: 'board', entry: item });
    }
    if (matches.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'muted';
      empty.style.padding = '8px 9px';
      empty.textContent = 'Sin resultados.';
      docList.append(empty);
      return;
    }
    for (const match of matches) {
      if (match.kind === 'board') docList.append(boardItem(match.entry as BoardSummary, 0));
      else if (match.kind === 'notebook') docList.append(notebookItem(match.entry as NotebookSummary, 0));
      else docList.append(folderItem(match.entry as FolderSummary, 0));
    }
    return;
  }
  renderFolderContents(null, 0);
}

function renderFolderContents(parentId: string | null, depth: number): void {
  const collapsed = collapsedFolders();
  for (const folder of tree.folders.filter((candidate) => candidate.parentId === parentId)
    .sort((a, b) => a.name.localeCompare(b.name))) {
    docList.append(folderItem(folder, depth, collapsed));
    if (!collapsed.has(folder.id)) renderFolderContents(folder.id, depth + 1);
  }
  for (const item of tree.notebooks.filter((candidate) => candidate.folderId === parentId)) {
    docList.append(notebookItem(item, depth));
  }
  for (const item of tree.boards.filter((candidate) => candidate.folderId === parentId)) {
    docList.append(boardItem(item, depth));
  }
}

function indent(item: HTMLElement, depth: number): void {
  if (depth > 0) item.style.paddingInlineStart = `${depth * 10}px`;
}

function bindNodeDrag(item: HTMLElement, kind: 'board' | 'notebook', id: string): void {
  item.draggable = true;
  item.addEventListener('dragstart', (event) => {
    event.dataTransfer?.setData('application/x-aether-node', JSON.stringify({ kind, id }));
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
  });
}

function bindFolderDrag(item: HTMLElement, id: string): void {
  item.draggable = true;
  item.addEventListener('dragstart', (event) => {
    event.dataTransfer?.setData('application/x-aether-folder', id);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
  });
}

function acceptFolderDrop(item: HTMLElement, folderId: string | null): void {
  item.addEventListener('dragover', (event) => {
    const types = event.dataTransfer?.types;
    if (!types?.includes('application/x-aether-node') &&
        !types?.includes('application/x-aether-folder')) return;
    event.preventDefault();
    item.classList.add('drop-target');
  });
  item.addEventListener('dragleave', () => item.classList.remove('drop-target'));
  item.addEventListener('drop', (event) => {
    item.classList.remove('drop-target');
    const folderRaw = event.dataTransfer?.getData('application/x-aether-folder');
    if (folderRaw) {
      event.preventDefault();
      void window.aether.library.moveFolder(folderRaw, folderId)
        .then(() => refreshTree())
        .catch((error) => setStatus('error', String(error)));
      return;
    }
    const raw = event.dataTransfer?.getData('application/x-aether-node');
    if (!raw) return;
    event.preventDefault();
    try {
      const value = JSON.parse(raw) as { kind?: unknown; id?: unknown };
      if ((value.kind !== 'board' && value.kind !== 'notebook') || typeof value.id !== 'string') return;
      void window.aether.library.move(value.id, value.kind, folderId)
        .then(() => refreshTree())
        .catch((error) => setStatus('error', String(error)));
    } catch {
      // Ignore drags from other apps.
    }
  });
}

function boardItem(doc: BoardSummary, depth: number): HTMLLIElement {
  const item = docRow.content.querySelector('li')!.cloneNode(true) as HTMLLIElement;
  indent(item, depth);
  bindNodeDrag(item, 'board', doc.id);
  acceptFolderDrop(item, doc.folderId);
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
  bindFolderMove(menu, 'board', doc.id);
  item.addEventListener('contextmenu', (event) => {
    if (menu.contains(event.target as Node)) return;
    event.preventDefault();
    if (!menu.matches(':popover-open')) {
      more.focus();
      more.click();
    }
  });
  if (current && !isPage(current) && current.id === doc.id) {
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
    void renameBoard(doc);
  });
  menu.querySelector('[data-action="convert"]')!.addEventListener('click', () => {
    menu.hidePopover();
    void (async () => {
      const target = await chooseTarget(
        'Convertir la pizarra en página de cuaderno',
        tree.notebooks.map((entry) => ({ id: entry.id, name: entry.name })),
      );
      if (!target) return;
      if (!window.confirm(`¿Convertir «${doc.name}» y mover la pizarra original a la papelera?`)) return;
      const page = await changeLibrary(
        () => window.aether.notebooks.convertBoard(target, doc.id), current?.id === doc.id && !isPage(current),
      );
      await openPage(target, page.id);
    })().catch((error) => setStatus('error', String(error)));
  });
  menu.querySelector('[data-action="reveal"]')!.addEventListener('click', () => {
    menu.hidePopover();
    void window.aether.documents.reveal(doc.id).catch((error) => setStatus('error', String(error)));
  });
  menu.querySelector('[data-action="trash"]')!.addEventListener('click', () => {
    menu.hidePopover();
    if (!window.confirm(`¿Mover "${doc.name}" a la papelera?`)) return;
    void (async () => {
      const wasCurrent = current?.id === doc.id && !isPage(current);
      await changeLibrary(() => window.aether.documents.moveToTrash(doc.id), wasCurrent);
      await refreshTree();
      if (wasCurrent) await openFallback();
    })().catch((error) => setStatus('error', String(error)));
  });
  return item;
}

function notebookItem(entry: NotebookSummary, depth: number): HTMLLIElement {
  const item = notebookRow.content.querySelector('li')!.cloneNode(true) as HTMLLIElement;
  indent(item, depth);
  bindNodeDrag(item, 'notebook', entry.id);
  // A board dropped on a notebook becomes a page (explicit import, copy only).
  item.addEventListener('dragover', (event) => {
    if (!event.dataTransfer?.types.includes('application/x-aether-node')) return;
    event.preventDefault();
    item.classList.add('drop-target');
  });
  item.addEventListener('dragleave', () => item.classList.remove('drop-target'));
  item.addEventListener('drop', (event) => {
    item.classList.remove('drop-target');
    const raw = event.dataTransfer?.getData('application/x-aether-node');
    if (!raw) return;
    try {
      const value = JSON.parse(raw) as { kind?: unknown; id?: unknown };
      if (value.kind !== 'board' || typeof value.id !== 'string') return;
      event.preventDefault();
      const boardId = value.id;
      void withPausedEditor(() => window.aether.notebooks.importBoard(entry.id, boardId))
        .then((page) => openPage(entry.id, page.id))
        .catch((error) => setStatus('error', String(error)));
    } catch {
      // Ignore.
    }
  });
  const open = item.querySelector<HTMLButtonElement>('.doc-open')!;
  const more = item.querySelector<HTMLButtonElement>('.doc-more')!;
  const menu = item.querySelector<HTMLElement>('.doc-menu')!;
  const label = `Acciones de ${entry.name}`;
  more.setAttribute('aria-label', label);
  menu.setAttribute('aria-label', label);
  more.popoverTargetElement = menu;
  const anchor = `--notebook-${CSS.escape(entry.id)}`;
  more.style.setProperty('anchor-name', anchor);
  menu.style.setProperty('position-anchor', anchor);
  bindFolderMove(menu, 'notebook', entry.id);
  item.addEventListener('contextmenu', (event) => {
    if (menu.contains(event.target as Node)) return;
    event.preventDefault();
    if (!menu.matches(':popover-open')) {
      more.focus();
      more.click();
    }
  });
  if (isPage(current) && current.notebookId === entry.id) {
    item.classList.add('selected');
    open.setAttribute('aria-current', 'true');
  }
  open.querySelector('span')!.textContent = entry.name;
  open.title = entry.name;
  open.querySelector('.doc-meta')!.textContent = `${entry.pageCount}`;
  open.addEventListener('click', () => {
    void openNotebook(entry.id).catch((error) => setStatus('error', String(error)));
  });
  menu.querySelector('[data-action="rename"]')!.addEventListener('click', () => {
    menu.hidePopover();
    void (async () => {
      const name = await askName('Renombrar cuaderno', entry.name);
      if (!name || name === entry.name) return;
      await window.aether.library.renameNotebook(entry.id, name);
      if (isPage(current) && current.notebookId === entry.id) {
        const reopened = await window.aether.notebooks.open(entry.id);
        if (notebook) notebook.name = reopened.name;
        titleLabel.title = titleLabel.textContent = reopened.name;
        document.title = `${reopened.name} — Aether Ink`;
      }
      await refreshTree();
    })().catch((error) => setStatus('error', String(error)));
  });
  menu.querySelector('[data-action="trash"]')!.addEventListener('click', () => {
    menu.hidePopover();
    if (!window.confirm(`¿Mover el cuaderno "${entry.name}" a la papelera?`)) return;
    void (async () => {
      const wasCurrent = isPage(current) && current.notebookId === entry.id;
      await changeLibrary(() => window.aether.library.moveNotebookToTrash(entry.id), wasCurrent);
      await refreshTree();
      if (wasCurrent) await openFallback();
    })().catch((error) => setStatus('error', String(error)));
  });
  return item;
}

function folderItem(folder: FolderSummary, depth: number, collapsed?: Set<string>): HTMLLIElement {
  const item = folderRow.content.querySelector('li')!.cloneNode(true) as HTMLLIElement;
  indent(item, depth);
  bindFolderDrag(item, folder.id);
  acceptFolderDrop(item, folder.id);
  const open = item.querySelector<HTMLButtonElement>('.doc-open')!;
  const more = item.querySelector<HTMLButtonElement>('.doc-more')!;
  const menu = item.querySelector<HTMLElement>('.doc-menu')!;
  const collapsedSet = collapsed ?? collapsedFolders();
  open.setAttribute('aria-expanded', String(!collapsedSet.has(folder.id)));
  open.querySelector('span')!.textContent = folder.name;
  open.addEventListener('click', () => {
    const set = collapsedFolders();
    if (set.has(folder.id)) set.delete(folder.id);
    else set.add(folder.id);
    saveCollapsedFolders(set);
    renderTree();
  });
  more.popoverTargetElement = menu;
  const anchor = `--folder-${CSS.escape(folder.id)}`;
  more.style.setProperty('anchor-name', anchor);
  menu.style.setProperty('position-anchor', anchor);
  bindFolderMove(menu, 'folder', folder.id);
  item.addEventListener('contextmenu', (event) => {
    if (menu.contains(event.target as Node)) return;
    event.preventDefault();
    if (!menu.matches(':popover-open')) {
      more.focus();
      more.click();
    }
  });
  menu.querySelector('[data-action="rename"]')!.addEventListener('click', () => {
    menu.hidePopover();
    void (async () => {
      const name = await askName('Renombrar carpeta', folder.name);
      if (!name || name === folder.name) return;
      await window.aether.library.renameFolder(folder.id, name);
      await refreshTree();
    })().catch((error) => setStatus('error', String(error)));
  });
  menu.querySelector('[data-action="subfolder"]')!.addEventListener('click', () => {
    menu.hidePopover();
    void createFolder(folder.id);
  });
  menu.querySelector('[data-action="delete"]')!.addEventListener('click', () => {
    menu.hidePopover();
    if (!window.confirm(`¿Eliminar la carpeta "${folder.name}"? Su contenido se moverá a la carpeta superior.`)) return;
    void window.aether.library.deleteFolder(folder.id)
      .then(() => refreshTree())
      .catch((error) => setStatus('error', String(error)));
  });
  return item;
}

async function renameBoard(doc: BoardSummary): Promise<void> {
  const name = await askName('Renombrar pizarra', doc.name);
  if (!name || name === doc.name) return;
  const wasCurrent = current?.id === doc.id && !isPage(current);
  await changeLibrary(() => window.aether.documents.rename(doc.id, name), wasCurrent);
  if (wasCurrent) {
    await openDocument(doc.id);
  } else {
    await refreshTree();
  }
}

async function changeLibrary<T>(run: () => Promise<T>, closesDocument: boolean): Promise<T> {
  return withPausedEditor(async () => {
    const result = await run();
    if (closesDocument && current) {
      views.set(current.id, editor.engine.getViewTransform());
      if (isPage(current)) histories.set(current.id, editor.engine.strokeManager);
      current = null;
    }
    return result;
  });
}

async function createBoard(folderId: string | null = null): Promise<void> {
  const name = await askName('Nueva pizarra', 'Pizarra');
  if (!name) return;
  const summary = await window.aether.documents.create(name);
  if (folderId) await window.aether.library.move(summary.id, 'board', folderId);
  await refreshTree();
  await openDocument(summary.id);
}

async function createNotebook(folderId: string | null = null): Promise<void> {
  const name = await askName('Nuevo cuaderno', 'Cuaderno');
  if (!name) return;
  const entry = await window.aether.library.createNotebook(name, folderId);
  await refreshTree();
  await openNotebook(entry.id);
}

async function createFolder(parentId: string | null = null): Promise<void> {
  const name = await askName(parentId ? 'Nueva subcarpeta' : 'Nueva carpeta', 'Carpeta');
  if (!name) return;
  await window.aether.library.createFolder(name, parentId);
  await refreshTree();
}

async function openFallback(): Promise<void> {
  const last = localStorage.getItem(LAST_OPEN);
  let candidate: { kind?: string; id?: string; pageId?: string } | null = null;
  try { candidate = last ? JSON.parse(last) : null; } catch { candidate = null; }
  if (candidate?.kind === 'page' && typeof candidate.id === 'string' &&
      tree.notebooks.some((entry) => entry.id === candidate!.id)) {
    await openNotebook(candidate.id);
    return;
  }
  if (candidate?.kind === 'board' && typeof candidate.id === 'string' &&
      tree.boards.some((entry) => entry.id === candidate!.id)) {
    await openDocument(candidate.id);
    return;
  }
  const notebookEntry = tree.notebooks[0];
  if (notebookEntry) {
    await openNotebook(notebookEntry.id);
    return;
  }
  const board = tree.boards[0];
  if (board) {
    await openDocument(board.id);
    return;
  }
  current = null;
  notebook = null;
  titleLabel.title = titleLabel.textContent = 'Sin documento';
  pageTitle.hidden = true;
  pageNav.hidden = true;
  pagePanel.hidden = true;
  appLayout.classList.remove('has-pages');
  document.title = 'Aether Ink';
  surface.style.visibility = 'hidden';
  setStatus('idle');
}

function askName(title: string, initial: string, optional = false): Promise<string | null> {
  renameTitle.textContent = title;
  renameName.value = initial;
  renameName.required = !optional;
  renameDialog.returnValue = '';
  renameDialog.showModal();
  renameName.select();
  return new Promise((resolve) => {
    const done = (): void => {
      renameDialog.removeEventListener('close', done);
      if (renameDialog.returnValue !== 'rename') resolve(null);
      else resolve(renameName.value.trim() || (optional ? '' : null));
    };
    renameDialog.addEventListener('close', done);
  });
}

function chooseTarget(title: string, candidates: Array<{ id: string; name: string }>): Promise<string | null> {
  if (candidates.length === 0) throw new Error('No hay elementos disponibles.');
  transferTitle.textContent = title;
  transferTarget.replaceChildren();
  for (const candidate of candidates) {
    const option = document.createElement('option');
    option.value = candidate.id;
    option.textContent = candidate.name;
    transferTarget.append(option);
  }
  transferDialog.returnValue = '';
  transferDialog.showModal();
  return new Promise((resolve) => {
    const done = (): void => {
      transferDialog.removeEventListener('close', done);
      resolve(transferDialog.returnValue === 'go' ? transferTarget.value : null);
    };
    transferDialog.addEventListener('close', done);
  });
}

function bindFolderMove(menu: HTMLElement, kind: 'board' | 'notebook' | 'folder', id: string): void {
  menu.querySelector('[data-action="folder"]')!.addEventListener('click', () => {
    menu.hidePopover();
    void (async () => {
      const choices = [{ id: '', name: 'Biblioteca (raíz)' }, ...tree.folders.filter((folder) => folder.id !== id)];
      const target = await chooseTarget('Mover a carpeta', choices);
      if (target === null) return;
      if (kind === 'folder') await window.aether.library.moveFolder(id, target || null);
      else await window.aether.library.move(id, kind, target || null);
      await refreshTree();
    })().catch((error) => setStatus('error', String(error)));
  });
}

/* ---------- Page panel ---------- */

function thumbUrl(file: BlackboardFile): string {
  const svg = exportSvg(file.strokes, { type: 'blank', color: 'transparent', grid: false, gridSize: 0 });
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function setThumbnail(pageId: string): void {
  const image = pageList.querySelector<HTMLImageElement>(
    `[data-page-id="${CSS.escape(pageId)}"] .page-thumb`,
  );
  if (!image) return;
  const url = thumbnails.get(pageId);
  if (url) image.src = url;
}

function scheduleThumbnail(pageId: string): void {
  if (!current || !notebook) return;
  if (pageId === activePageId && isPage(current)) {
    thumbnails.set(pageId, thumbUrl(editor.buildFile()));
    setThumbnail(pageId);
    return;
  }
  void refreshThumbnail(pageId);
}

async function refreshThumbnail(pageId: string): Promise<void> {
  if (!notebook || thumbnailJobs.has(pageId)) return;
  const page = notebook.pages.find((candidate) => candidate.id === pageId);
  if (!page?.available) return;
  thumbnailJobs.add(pageId);
  try {
    const file = await window.aether.notebooks.pageFile(notebook.id, pageId);
    thumbnails.set(pageId, thumbUrl(file));
    setThumbnail(pageId);
  } catch {
    // A missing page keeps its placeholder; the manifest entry is preserved.
  } finally {
    thumbnailJobs.delete(pageId);
  }
}

async function refreshThumbnails(): Promise<void> {
  if (!notebook) return;
  // Two at a time: a large notebook must not build every page at once.
  const queue = notebook.pages.filter((page) => page.available && !thumbnails.has(page.id));
  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (cursor < queue.length) {
      const page = queue[cursor++];
      await refreshThumbnail(page.id);
    }
  };
  await Promise.all([worker(), worker()]);
}

function renderPages(): void {
  if (!notebook) return;
  const previousScroll = pageList.scrollTop;
  pageList.replaceChildren();
  for (const page of notebook.pages) {
    const item = pageRow.content.querySelector('.page-item')!.cloneNode(true) as HTMLElement;
    item.dataset.pageId = page.id;
    const open = item.querySelector<HTMLButtonElement>('.page-open')!;
    const image = item.querySelector<HTMLImageElement>('.page-thumb')!;
    const url = thumbnails.get(page.id);
    image.src = url ?? 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22/%3E';
    image.alt = page.name;
    item.querySelector('.page-number')!.textContent = `${page.position + 1}`;
    item.querySelector('.page-name')!.textContent = page.name;
    if (page.id === activePageId) {
      item.classList.add('selected');
      open.setAttribute('aria-current', 'true');
    }
    open.addEventListener('click', () => {
      if (page.id === activePageId) return;
      void openPage(notebook!.id, page.id).catch((error) => setStatus('error', String(error)));
    });
    open.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      const moreButton = item.querySelector<HTMLButtonElement>('.page-more');
      if (moreButton) { moreButton.focus(); moreButton.click(); }
    });
    const more = item.querySelector<HTMLButtonElement>('.page-more')!;
    const menu = item.querySelector<HTMLElement>('.page-menu')!;
    more.popoverTargetElement = menu;
    const anchor = `--page-${CSS.escape(page.id)}`;
    more.style.setProperty('anchor-name', anchor);
    menu.style.setProperty('position-anchor', anchor);
    bindPageMenu(menu, page);
    bindPageDrag(item, page);
    pageList.append(item);
  }
  pageList.scrollTop = previousScroll;
  pageList.querySelector('.page-item.selected')?.scrollIntoView({ block: 'nearest' });
  const id = notebook.id;
  pageRestore.hidden = true;
  void window.aether.notebooks.deletedPages(id).then((pages) => {
    if (notebook?.id === id) pageRestore.hidden = pages.length === 0;
  }).catch((error) => setStatus('error', String(error)));
}

function bindPageMenu(menu: HTMLElement, page: NotebookPageInfo): void {
  for (const [action, delta] of [['up', -1], ['down', 1]] as const) {
    const button = menu.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)!;
    const context = notebook!;
    const destination = page.position + delta;
    button.disabled = destination < 0 || destination >= context.pages.length;
    button.addEventListener('click', () => {
      menu.hidePopover();
      const order = context.pages.map((candidate) => candidate.id);
      [order[page.position], order[destination]] = [order[destination], order[page.position]];
      void window.aether.notebooks.reorderPages(context.id, order)
        .then(() => reloadNotebook())
        .catch((error) => setStatus('error', String(error)));
    });
  }
  menu.querySelector('[data-action="rename"]')!.addEventListener('click', () => {
    menu.hidePopover();
    void (async () => {
      const name = await askName('Renombrar página', page.name, true);
      if (name === null || name === page.name) return;
      await window.aether.notebooks.renamePage(notebook!.id, page.id, name);
      await reloadNotebook();
    })().catch((error) => setStatus('error', String(error)));
  });
  menu.querySelector('[data-action="duplicate"]')!.addEventListener('click', () => {
    menu.hidePopover();
    const id = notebook!.id;
    void withPausedEditor(() => window.aether.notebooks.duplicatePage(id, page.id))
      .then(() => reloadNotebook())
      .catch((error) => setStatus('error', String(error)));
  });
  menu.querySelector('[data-action="before"]')!.addEventListener('click', () => {
    menu.hidePopover();
    void addPage(page.id, 'before');
  });
  menu.querySelector('[data-action="after"]')!.addEventListener('click', () => {
    menu.hidePopover();
    void addPage(page.id, 'after');
  });
  menu.querySelector('[data-action="move"]')!.addEventListener('click', () => {
    menu.hidePopover();
    void (async () => {
      if (!notebook) return;
      const candidates = tree.notebooks.filter((entry) => entry.id !== notebook!.id);
      const target = await chooseTarget('Mover página a otro cuaderno', candidates);
      if (!target) return;
      const id = notebook.id;
      await changeLibrary(() => window.aether.notebooks.movePage(id, page.id, target), activePageId === page.id);
      await reloadNotebook();
      await refreshTree();
    })().catch((error) => setStatus('error', String(error)));
  });
  menu.querySelector('[data-action="copy"]')!.addEventListener('click', () => {
    menu.hidePopover();
    void (async () => {
      if (!notebook) return;
      const candidates = tree.notebooks.filter((entry) => entry.id !== notebook!.id);
      const target = await chooseTarget('Copiar página a otro cuaderno', candidates);
      if (!target) return;
      const id = notebook.id;
      await withPausedEditor(() => window.aether.notebooks.copyPage(id, page.id, target));
      await reloadNotebook();
      await refreshTree();
    })().catch((error) => setStatus('error', String(error)));
  });
  menu.querySelector('[data-action="delete"]')!.addEventListener('click', () => {
    menu.hidePopover();
    if (!window.confirm(`¿Eliminar la página "${page.name}"? Se moverá a la papelera de la biblioteca.`)) return;
    void (async () => {
      const id = notebook!.id;
      await changeLibrary(() => window.aether.notebooks.deletePage(id, page.id), activePageId === page.id);
      thumbnails.delete(page.id);
      await reloadNotebook();
      await refreshTree();
    })().catch((error) => setStatus('error', String(error)));
  });
}

function bindPageDrag(item: HTMLElement, page: NotebookPageInfo): void {
  item.addEventListener('dragstart', (event) => {
    event.dataTransfer?.setData('application/x-aether-page', page.id);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    item.classList.add('dragging');
  });
  item.addEventListener('dragend', () => item.classList.remove('dragging'));
  item.addEventListener('dragover', (event) => {
    if (!event.dataTransfer?.types.includes('application/x-aether-page')) return;
    event.preventDefault();
    item.classList.add('drop-target');
  });
  item.addEventListener('dragleave', () => item.classList.remove('drop-target'));
  item.addEventListener('drop', (event) => {
    item.classList.remove('drop-target');
    const dragged = event.dataTransfer?.getData('application/x-aether-page');
    if (!dragged || !notebook || dragged === page.id) return;
    event.preventDefault();
    const order = notebook.pages.map((candidate) => candidate.id).filter((id) => id !== dragged);
    const index = order.indexOf(page.id);
    order.splice(index, 0, dragged);
    void window.aether.notebooks.reorderPages(notebook.id, order)
      .then(() => reloadNotebook())
      .catch((error) => setStatus('error', String(error)));
  });
}

async function reloadNotebook(preferPageId?: string): Promise<void> {
  if (!notebook) return;
  const id = notebook.id;
  const info = await window.aether.notebooks.open(id);
  if (notebook?.id !== id) return;
  const currentId = preferPageId ?? activePageId;
  const target = info.pages.find((page) => page.id === currentId && page.available) ??
    info.pages.find((page) => page.available) ?? info.pages[0];
  notebook = { id: info.id, name: info.name, pages: [...info.pages] };
  if (!target) {
    // Every page was removed: keep the notebook open with a blank page.
    await window.aether.notebooks.addPage(notebook.id);
    await openNotebook(notebook.id);
    return;
  }
  if (target.id === activePageId && isPage(current)) {
    current = { ...current, name: target.name, notebookName: info.name, pages: info.pages };
    pageTitle.textContent = `Página ${target.position + 1} — ${target.name}`;
    pagePrev.disabled = target.position === 0;
    pageNext.disabled = target.position === info.pages.length - 1;
    renderPages();
    pageIndicator.textContent = `${target.position + 1} / ${notebook.pages.length}`;
    void refreshThumbnails();
  } else {
    await openPage(notebook.id, target.id);
  }
}

async function addPage(afterPageId: string | null, side: 'before' | 'after' = 'after'): Promise<void> {
  if (!notebook) return;
  const order = notebook.pages.map((page) => page.id);
  const anchor = afterPageId ?? activePageId;
  const insertAfter = side === 'after' ? anchor : (() => {
    const index = order.indexOf(anchor ?? '');
    return index > 0 ? order[index - 1] : null;
  })();
  const page = await window.aether.notebooks.addPage(
    notebook.id,
    insertAfter,
    undefined,
    editor.engine.getPageGuide(),
  );
  await reloadNotebook(page.id);
}

/* ---------- Navigation ---------- */

async function stepPage(delta: number): Promise<void> {
  if (!notebook || !activePageId) return;
  const index = notebook.pages.findIndex((page) => page.id === activePageId);
  const target = notebook.pages[index + delta];
  if (!target) return;
  await openPage(notebook.id, target.id);
}

/* ---------- OCR ---------- */

function openOcr(scope?: 'full' | 'selection' | 'notebook'): void {
  if (!current) return;
  if (current.readonly) {
    setStatus('readonly', 'El documento es de solo lectura; no se puede convertir.');
    return;
  }
  if (ocrAbort) {
    if (!ocrDialog.open) ocrDialog.show();
    return;
  }
  ocrRun.disabled = false;
  ocrCancel.hidden = true;
  const notebookScope = document.getElementById('notebook-scope');
  if (notebookScope) notebookScope.hidden = !notebook;
  const chosen = scope ?? (editor.hasSelection() ? 'selection' : 'full');
  for (const radio of ocrDialog.querySelectorAll<HTMLInputElement>('input[name="scope"]')) {
    radio.checked = radio.value === chosen && !(radio.value === 'notebook' && !notebook);
    if (radio.value === 'notebook' && !notebook) radio.checked = false;
  }
  ocrPreview.value = '';
  ocrWarnings.hidden = true;
  ocrWarnings.textContent = '';
  ocrMeta.textContent = '';
  ocrExport.disabled = true;
  ocrCopy.disabled = true;
  ocrExportPagesBox.hidden = true;
  ocrPagePreviewBox.hidden = true;
  ocrExportPages.checked = false;
  ocrRendered.replaceChildren();
  draftReferences = [];
  renderReferences();
  ocrProgress.textContent = 'Listo. El texto se puede editar antes de exportar.';
  draft = null;
  draftSource = null;
  if (!ocrDialog.open) ocrDialog.show();
}

function draftMarkdown(): string {
  return ocrPreview.value.trim();
}

function paintPreview(): void {
  const page = draft?.kind === 'notebook' ? draft.pages[Number(ocrPagePreview.value)] : undefined;
  const assets = page?.assets ?? draft?.assets ?? [];
  ocrRendered.innerHTML = renderPreview(ocrPreview.value, assets);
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

function selectedScope(): 'full' | 'selection' | 'notebook' {
  const checked = ocrDialog.querySelector<HTMLInputElement>('input[name="scope"]:checked');
  if (checked?.value === 'notebook' && notebook) return 'notebook';
  return checked?.value === 'selection' ? 'selection' : 'full';
}

async function runNotebookOcr(doc: OpenPage, controller: AbortController, active: () => boolean): Promise<void> {
  const grouping: MathGrouping = ocrGrouping.value === 'separate' ? 'separate' : 'auto';
  const started = Date.now();
  const frozen = await withPausedEditor(() => window.aether.notebooks.snapshot(doc.notebookId));
  let outcome;
  try {
    if (!active()) return;
    outcome = await convertNotebookPages({
      pages: frozen.pages,
      load: async (page) => {
        if (!page.file) throw new Error('Página ilegible.');
        return page.file;
      },
      convert: (page, file, signal, report) => convertFileToMarkdown(
        { id: page.id, name: page.name, file }, signal, report,
        { mathGrouping: grouping, profile: frozen.ocrProfile },
      ),
      signal: controller.signal,
      onProgress: (message) => { if (active()) ocrProgress.textContent = message; },
    });
  } finally {
    await window.aether.ocr.releaseProfile(frozen.ocrProfile);
  }
  if (!active()) return;
  const { results, warnings, cancelled, incomplete, strokeCount, regions } = outcome;
  if (!results.length) {
    ocrProgress.textContent = cancelled ? 'Reconocimiento cancelado.' : 'No se pudo reconocer ninguna página.';
    ocrWarnings.textContent = warnings.join('\n');
    ocrWarnings.hidden = !warnings.length;
    return;
  }
  const allCornell = results.every((page) => page.format === 'cornell');
  const canCombine = !incomplete && (allCornell || results.every((page) => page.format !== 'cornell'));
  const frontmatter = canCombine && allCornell ? cornellFrontmatter() : '';
  const combinedFolder = `assets-${doc.notebookId.slice(0, 8)}`;
  const merged = mergeNotebookPages(results, combinedFolder);
  const body = merged.body.join('\n\n---\n\n');
  if (!active()) return;
  draft = {
    kind: 'notebook',
    notebookId: doc.notebookId,
    name: frozen.name,
    markdown: `${frontmatter}${body}\n`,
    pages: results,
    assets: merged.assets,
    incomplete,
    canCombine,
    warnings,
    strokeCount,
    durationMs: Date.now() - started,
    regions,
  };
  draftSource = { id: doc.notebookId, name: frozen.name };
  ocrPagePreview.replaceChildren(new Option('Cuaderno', '-1'));
  results.forEach((page, index) => ocrPagePreview.add(new Option(page.name, String(index))));
  ocrPagePreviewBox.hidden = false;
  ocrPreview.value = draft.markdown;
  paintPreview();
  ocrWarnings.textContent = warnings.join('\n');
  ocrWarnings.hidden = warnings.length === 0;
  ocrMeta.textContent =
    `Cuaderno · ${results.length}/${frozen.pages.length} páginas · ${strokeCount} trazos · ` +
    `${regions} región(es) · ${((Date.now() - started) / 1000).toFixed(1)} s · origen: ${frozen.name}`;
  ocrProgress.textContent = cancelled ? 'Reconocimiento cancelado. Se conservaron las páginas procesadas.' : incomplete
    ? 'Conversión incompleta: se conservaron las páginas procesadas. Revisa los avisos.'
    : `Reconocimiento terminado. ${results.length} página(s) listas para revisar.`;
  ocrExport.disabled = false;
  ocrExportPagesBox.hidden = false;
  ocrExportPages.checked = !canCombine;
  ocrExportPages.disabled = !canCombine;
  ocrCopy.disabled = !draftMarkdown();
}

async function runOcr(): Promise<void> {
  if (!current || ocrAbort) return;
  const scope = selectedScope();
  if (scope === 'selection' && !editor.hasSelection()) {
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
  draft = null;
  draftSource = null;
  ocrPreview.value = '';
  ocrRendered.replaceChildren();
  ocrExportPagesBox.hidden = true;
  ocrPagePreviewBox.hidden = true;
  draftReferences = [];
  renderReferences();
  ocrProgress.textContent = 'Preparando la imagen…';
  const active = (): boolean => ocrAbort === controller && ocrDialog.open;
  try {
    if (scope === 'notebook') {
      if (!isPage(doc)) {
        ocrProgress.textContent = 'Abre una página de cuaderno para reconocer el cuaderno completo.';
        return;
      }
      await runNotebookOcr(doc, controller, active);
      return;
    }
    const result = await convertToMarkdown(
      {
        documentId: doc.id, documentName: doc.name, editor, scope,
        mathGrouping: ocrGrouping.value === 'separate' ? 'separate' : 'auto',
      },
      controller.signal,
      (message) => { if (active()) ocrProgress.textContent = message; },
      (label, png) => { if (active()) captureReference(label, png); },
    );
    if (!active()) return;
    controller.signal.throwIfAborted();
    draft = { ...result, kind: 'single' };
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

function exportAssets(assets: ConversionDraft['assets']): Array<{ fileName: string; mimeType: 'image/svg+xml'; data: string }> {
  return assets.map((asset) => ({
    fileName: asset.fileName,
    mimeType: 'image/svg+xml' as const,
    data: typeof asset.data === 'string' ? asset.data : '',
  }));
}

async function exportDraft(): Promise<void> {
  const exportedDraft = draft;
  const source = draftSource;
  if (!exportedDraft || !source) return;
  const markdown = (exportedDraft.kind === 'notebook' ? exportedDraft.markdown : ocrPreview.value).trim();
  if (!markdown && exportedDraft.kind !== 'notebook') {
    ocrProgress.textContent = 'El Markdown está vacío; no se exportó nada.';
    return;
  }
  try {
    const folder = await window.aether.export.pickFolder();
    if (!folder) return;
    if (exportedDraft.kind === 'notebook') {
      const pagesOnly = !exportedDraft.canCombine || ocrExportPages.checked;
      const width = String(exportedDraft.pages.at(-1)!.position + 1).length;
      const pageRequests = pagesOnly ? exportedDraft.pages.map((page) => ({
        documentName: `${String(page.position + 1).padStart(width, '0')} - ${page.name}`,
        markdown: page.markdown,
        assetFolder: page.assetFolder,
        assets: exportAssets(page.assets),
      })) : [];
      const result = await window.aether.export.bundle({
        folder,
        note: pagesOnly ? null : {
          documentName: source.name,
          markdown,
          assetFolder: `assets-${source.id.slice(0, 8)}`,
          assets: exportAssets(exportedDraft.assets),
        },
        pages: pageRequests,
      });
      if (result && draft === exportedDraft && !ocrAbort) {
        ocrMeta.textContent = `Exportado: ${result.note?.notePath ?? `${result.pages.length} páginas en ${folder}`}`;
        ocrProgress.textContent = 'Cuaderno exportado con sus recursos SVG.';
      }
      return;
    }
    const result = await window.aether.export.markdown({
      documentName: source.name,
      markdown,
      assetFolder: exportedDraft.destination.assetFolder,
      assets: exportAssets(exportedDraft.assets),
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

/* ---------- Settings ---------- */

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

/* ---------- Wiring ---------- */

function bindUi(): void {
  bindFloatingToolbar(el('drawing-area'), el('writing-toolbar'), el('view-toolbar'), surface);
  sidebarToggle.addEventListener('click', toggleSidebar);
  panButton.addEventListener('click', () => {
    editor.setPanMode(!editor.panMode);
  });

  const newMenu = el('new-menu');
  const newDoc = el('new-doc');
  newDoc.setAttribute('popovertarget', 'new-menu');
  newDoc.style.setProperty('anchor-name', '--new-menu');
  newMenu.style.setProperty('position-anchor', '--new-menu');
  newMenu.addEventListener('click', (event) => {
    const button = (event.target as Element | null)?.closest<HTMLButtonElement>('[data-new]');
    if (!button) return;
    newMenu.hidePopover();
    if (button.dataset.new === 'board') void createBoard();
    else if (button.dataset.new === 'notebook') void createNotebook();
    else void createFolder();
  });

  searchInput.addEventListener('input', renderTree);
  // Dropping on the empty area moves the item back to the library root.
  docList.addEventListener('dragover', (event) => {
    const types = event.dataTransfer?.types;
    if (types?.includes('application/x-aether-node') || types?.includes('application/x-aether-folder')) {
      event.preventDefault();
    }
  });
  docList.addEventListener('drop', (event) => {
    if (event.target !== docList) return;
    const folderRaw = event.dataTransfer?.getData('application/x-aether-folder');
    if (folderRaw) {
      event.preventDefault();
      void window.aether.library.moveFolder(folderRaw, null)
        .then(() => refreshTree())
        .catch((error) => setStatus('error', String(error)));
      return;
    }
    const raw = event.dataTransfer?.getData('application/x-aether-node');
    if (!raw) return;
    event.preventDefault();
    try {
      const value = JSON.parse(raw) as { kind?: unknown; id?: unknown };
      if ((value.kind !== 'board' && value.kind !== 'notebook') || typeof value.id !== 'string') return;
      void window.aether.library.move(value.id, value.kind, null)
        .then(() => refreshTree())
        .catch((error) => setStatus('error', String(error)));
    } catch {
      // Ignore.
    }
  });

  el('import-doc').addEventListener('click', () => {
    void (async () => {
      const summary = await window.aether.documents.import();
      if (!summary) return;
      await refreshTree();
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

  const applyGuide = (): void => {
    if (!current) return;
    editor.setPageGuide(guideFor(
      guideSelect.value as PageGuideMode,
      rulingSelect.value as PageRuling,
    ));
  };
  guideSelect.addEventListener('change', applyGuide);
  rulingSelect.addEventListener('change', applyGuide);

  pagePrev.addEventListener('click', () => { void stepPage(-1); });
  pageNext.addEventListener('click', () => { void stepPage(1); });
  el('page-add').addEventListener('click', () => { void addPage(activePageId); });
  pageRestore.addEventListener('click', () => {
    const id = notebook?.id;
    if (!id) return;
    void (async () => {
      const pages = await window.aether.notebooks.deletedPages(id);
      const pageId = await chooseTarget('Recuperar página eliminada', pages);
      if (!pageId) return;
      const page = await window.aether.notebooks.restorePage(id, pageId);
      if (page) await openPage(id, page.id);
    })().catch((error) => setStatus('error', String(error)));
  });
  el('page-panel-open').addEventListener('click', () => {
    panelCollapsed = false;
    localStorage.setItem(PAGE_PANEL, '0');
    applyPanelState();
  });
  el('page-panel-collapse').addEventListener('click', () => {
    panelCollapsed = true;
    localStorage.setItem(PAGE_PANEL, '1');
    applyPanelState();
  });
  pagePanel.addEventListener('dragover', (event) => {
    if (!event.dataTransfer?.types.includes('application/x-aether-page')) return;
    event.preventDefault();
  });
  pagePanel.addEventListener('drop', (event) => {
    const dragged = event.dataTransfer?.getData('application/x-aether-page');
    if (!dragged || !notebook || event.target !== pagePanel && event.target !== pageList) return;
    event.preventDefault();
    const order = notebook.pages.map((page) => page.id).filter((id) => id !== dragged);
    order.push(dragged);
    void window.aether.notebooks.reorderPages(notebook.id, order)
      .then(() => reloadNotebook())
      .catch((error) => setStatus('error', String(error)));
  });

  el('clear').addEventListener('click', () => {
    if (!current) return;
    if (!window.confirm('¿Borrar todos los trazos de esta página?')) return;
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
  ocrPagePreview.addEventListener('change', () => {
    if (draft?.kind !== 'notebook') return;
    ocrPreview.value = draft.pages[Number(ocrPagePreview.value)]?.markdown ?? draft.markdown;
    paintPreview();
  });
  ocrPreview.addEventListener('input', () => {
    if (draft?.kind === 'notebook') {
      const page = draft.pages[Number(ocrPagePreview.value)];
      if (page) page.markdown = ocrPreview.value;
      else draft.markdown = ocrPreview.value;
    }
    paintPreview();
  });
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
      void flush().catch((error) => setStatus('error', String(error)));
      return;
    }
    if (mod && event.key.toLowerCase() === 'n') {
      event.preventDefault();
      el('new-doc').click();
      return;
    }
    if (mod && event.key === 'Enter' && notebook) {
      event.preventDefault();
      void addPage(activePageId);
      return;
    }
    if (mod && event.key === 'PageDown' && notebook) {
      event.preventDefault();
      void stepPage(1);
      return;
    }
    if (mod && event.key === 'PageUp' && notebook) {
      event.preventDefault();
      void stepPage(-1);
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
    void flush().catch(() => {});
  });
  window.aether.documents.onCloseRequest(() => {
    void (async () => {
      try {
        await withPausedEditor(() => window.aether.documents.closeWindow(true));
      } catch (error) {
        setStatus('error', String(error));
        await window.aether.documents.closeWindow(false);
      }
    })();
  });

  window.aether.documents.onSaveState((event) => {
    if (!current || event.id !== current.id) return;
    if (event.error && (event.status === 'error' || event.status === 'conflict')) {
      setStatus(event.status, event.error);
      return;
    }
    setStatus(event.status);
    if (event.status === 'saved' && isPage(current) && !saveTimer) scheduleThumbnail(current.id);
  });

  window.aether.documents.onExternalChange((payload) => {
    if (!current || payload.id !== current.id) return;
    if (pendingSaves > 0) return;
    editor.reload(payload.file);
    guideSelect.value = payload.file.pageGuide?.mode ?? 'free';
    rulingSelect.value = payload.file.pageGuide?.ruling ?? 'none';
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
  await window.aether.documents.readyToEdit();
  await refreshTree();

  if (tree.boards.length === 0 && tree.notebooks.length === 0) {
    await window.aether.documents.create('Pizarra');
    await refreshTree();
  }

  let opened = false;
  const last = localStorage.getItem(LAST_OPEN);
  try {
    const value = last ? JSON.parse(last) as { kind?: string; id?: string } : null;
    if (value?.kind === 'board' && typeof value.id === 'string' &&
        tree.boards.some((entry) => entry.id === value.id)) {
      await openDocument(value.id);
      opened = true;
    } else if (value?.kind === 'page' && typeof value.id === 'string' &&
        tree.notebooks.some((entry) => entry.id === value.id)) {
      await openNotebook(value.id);
      opened = true;
    }
  } catch {
    opened = false;
  }
  if (!opened) {
    const preferredBoard = tree.boards.find((doc) => doc.id === settings.lastDocumentId);
    if (preferredBoard) await openDocument(preferredBoard.id);
    else if (tree.notebooks[0]) await openNotebook(tree.notebooks[0].id);
    else if (tree.boards[0]) await openDocument(tree.boards[0].id);
  }
  await refreshTree();
}

void boot().catch((error) => {
  setStatus('error', error instanceof Error ? error.message : String(error));
  console.error('[aether-ink] fallo al iniciar', error);
});
