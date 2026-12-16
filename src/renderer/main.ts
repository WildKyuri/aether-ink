import type {
  AppSettings,
  BoardSummary,
  FolderSummary,
  LibraryTree,
  MarkdownExportRequest,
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
import { insertRelative } from '../core/insertion';
import { bindPointerSort } from './pointer-sort';
import { bindRowMenu, bindRowMenus } from './row-menu';
import { bindExportDialog, type ExportChoice } from './export-dialog';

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
const ocrPagePreview = el<HTMLSelectElement>('ocr-page-preview');
const ocrPagePreviewBox = el('ocr-page-preview-box');
const showExport = bindExportDialog(el<HTMLDialogElement>('export-dialog'), window.aether.export);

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
const PAGE_VIEWS = 'aether-ink:page-views';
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

type OcrScope = 'full' | 'selection' | 'notebook';
type Draft = (ConversionDraft & { kind: 'single'; markdown: string }) | NotebookDraft;
interface DraftSource { id: string; name: string; scope: OcrScope; key: string }

let settings: AppSettings;
let tree: LibraryTree = { folders: [], boards: [], notebooks: [], order: [] };
let treeRefreshDeferred = false;
let current: OpenDocument | OpenPage | null = null;
let notebook: NotebookContext | null = null;
let activePageId: string | null = null;
let draft: Draft | null = null;
/** The document the draft belongs to; switching documents never rebinds an OCR result. */
let draftSource: DraftSource | null = null;
const drafts = new Map<string, { draft: Draft; source: DraftSource }>();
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
const savedPageViews = new Map<string, ViewTransform>();
try {
  const saved: unknown = JSON.parse(localStorage.getItem(PAGE_VIEWS) ?? '[]');
  if (Array.isArray(saved)) {
    for (const entry of saved) {
      if (!Array.isArray(entry) || typeof entry[0] !== 'string') continue;
      const view = entry[1];
      if (view && Number.isFinite(view.scale) && view.scale > 0 &&
          Number.isFinite(view.offsetX) && Number.isFinite(view.offsetY)) savedPageViews.set(entry[0], view);
    }
  }
} catch { /* the editor can still fit pages without storage */ }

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

function rememberView(doc: OpenDocument | OpenPage): void {
  const view = editor.engine.getViewTransform();
  views.set(doc.id, view);
  if (!isPage(doc)) return;
  savedPageViews.set(doc.id, view);
  try { localStorage.setItem(PAGE_VIEWS, JSON.stringify([...savedPageViews])); }
  catch { /* the current session keeps the view in memory */ }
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
    rememberView(current);
    if (isPage(current)) histories.set(current.id, editor.engine.strokeManager);
  }
  current = doc;
  editor.selection.clearSelection();
  const history = histories.get(doc.id);
  histories.delete(doc.id);
  const sameStrokes = history && JSON.stringify(history.strokes) === JSON.stringify(doc.file.strokes);
  editor.open(doc.file, sameStrokes ? history : undefined, views.get(doc.id) ?? savedPageViews.get(doc.id));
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
  if (docList.querySelector('.doc-menu:popover-open')) {
    treeRefreshDeferred = true;
    return;
  }
  treeRefreshDeferred = false;
  const query = searchInput.value.trim().toLowerCase();
  const nodes = new Map([
    ...tree.folders.map((folder) => [folder.id, { ...folder, kind: 'folder' as const }] as const),
    ...tree.notebooks.map((entry) => [entry.id, entry] as const),
    ...tree.boards.map((entry) => [entry.id, entry] as const),
  ] as Array<readonly [string, BoardSummary | NotebookSummary | (FolderSummary & { kind: 'folder' })]>);
  const collapsed = collapsedFolders();
  const siblings = new Map<string | null, string[]>();
  for (const id of tree.order) {
    const node = nodes.get(id);
    if (!node) continue;
    const parent = node.kind === 'folder' ? node.parentId : node.folderId;
    const group = query ? null : parent;
    const ordered = siblings.get(group);
    if (ordered) ordered.push(id);
    else siblings.set(group, [id]);
  }
  const append = (parent: string | null, depth: number): void => {
    for (const id of siblings.get(parent) ?? []) {
      const node = nodes.get(id)!;
      if (query && !node.name.toLowerCase().includes(query)) continue;
      if (node.kind === 'folder') {
        docList.append(folderItem(node, depth, collapsed));
        if (!query && !collapsed.has(id)) append(id, depth + 1);
      } else {
        docList.append(node.kind === 'board' ? boardItem(node, depth) : notebookItem(node, depth));
      }
    }
  };
  const scroll = docList.scrollTop;
  docList.replaceChildren();
  append(null, 0);
  docList.scrollTop = scroll;
  if (query && !docList.children.length) {
    const empty = document.createElement('li');
    empty.className = 'muted';
    empty.textContent = 'Sin resultados.';
    docList.append(empty);
  }
}

function indent(item: HTMLElement, depth: number): void {
  if (depth > 0) item.style.paddingInlineStart = `${depth * 10}px`;
}

function boardItem(doc: BoardSummary, depth: number): HTMLLIElement {
  const item = docRow.content.querySelector('li')!.cloneNode(true) as HTMLLIElement;
  indent(item, depth);
  item.dataset.sortId = doc.id;
  item.dataset.sortKind = 'board';
  const open = item.querySelector<HTMLButtonElement>('.doc-open')!;
  const more = item.querySelector<HTMLButtonElement>('.doc-more')!;
  const menu = item.querySelector<HTMLElement>('.doc-menu')!;
  bindRowMenu(item, more, menu, doc.id, doc.name);
  bindFolderMove(menu, doc.id);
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
  bindNotebookTransfer(menu, doc);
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
  item.dataset.sortId = entry.id;
  item.dataset.sortKind = 'notebook';
  const open = item.querySelector<HTMLButtonElement>('.doc-open')!;
  const more = item.querySelector<HTMLButtonElement>('.doc-more')!;
  const menu = item.querySelector<HTMLElement>('.doc-menu')!;
  bindRowMenu(item, more, menu, entry.id, entry.name);
  bindFolderMove(menu, entry.id);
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
  item.dataset.sortId = folder.id;
  item.dataset.sortKind = 'folder';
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
  bindRowMenu(item, more, menu, folder.id, folder.name);
  bindFolderMove(menu, folder.id);
  menu.querySelector('[data-action="rename"]')!.addEventListener('click', () => {
    menu.hidePopover();
    void (async () => {
      const name = await askName('Renombrar carpeta', folder.name);
      if (!name || name === folder.name) return;
      await window.aether.library.renameFolder(folder.id, name);
      await refreshTree();
    })().catch((error) => setStatus('error', String(error)));
  });
  for (const [action, create] of [['subfolder', createFolder], ['new-notebook', createNotebook], ['new-board', createBoard]] as const) {
    menu.querySelector(`[data-action="${action}"]`)!.addEventListener('click', () => {
      menu.hidePopover();
      const expanded = collapsedFolders();
      expanded.delete(folder.id);
      saveCollapsedFolders(expanded);
      void create(folder.id).catch((error) => setStatus('error', String(error)));
    });
  }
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
      rememberView(current);
      if (isPage(current)) histories.set(current.id, editor.engine.strokeManager);
      current = null;
    }
    return result;
  });
}

async function createBoard(folderId: string | null = null): Promise<void> {
  const name = await askName('Nueva pizarra', 'Pizarra');
  if (!name) return;
  const summary = await window.aether.documents.create(name, folderId);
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

function chooseNotebook(action: 'copy' | 'move', name: string, source?: string): Promise<{
  id: string; after?: string | null;
} | null> {
  const dialog = el<HTMLDialogElement>('notebook-transfer');
  const folder = el<HTMLSelectElement>('notebook-transfer-folder');
  const book = el<HTMLSelectElement>('notebook-transfer-book');
  const position = el<HTMLSelectElement>('notebook-transfer-position');
  const submit = el<HTMLButtonElement>('notebook-transfer-submit');
  const help = el('notebook-transfer-help');
  const choices = tree.notebooks.filter((entry) => entry.id !== source);
  el('notebook-transfer-title').textContent = `${action === 'copy' ? 'Copiar' : 'Mover'} «${name}» a cuaderno`;
  submit.textContent = action === 'copy' ? 'Copiar' : 'Mover';
  folder.replaceChildren(new Option('Biblioteca (raíz)', ''));
  const ancestors = new Map(tree.folders.map((entry) => [entry.id, entry]));
  for (const entry of tree.folders) {
    const labels = [entry.name];
    const seen = new Set([entry.id]);
    for (let id = entry.parentId; id && !seen.has(id); id = ancestors.get(id)?.parentId ?? null) {
      seen.add(id);
      const parent = ancestors.get(id);
      if (parent) labels.unshift(parent.name);
    }
    folder.add(new Option(labels.join(' / '), entry.id));
  }
  folder.value = choices[0]?.folderId ?? '';
  const listeners = new AbortController();
  let revision = 0;
  async function positions(): Promise<void> {
    const generation = ++revision;
    const id = book.value;
    position.replaceChildren();
    position.disabled = submit.disabled = true;
    help.textContent = id ? 'Cargando posiciones…' : 'No hay un cuaderno de destino en esta carpeta.';
    if (!id) return;
    try {
      const { pages } = await window.aether.notebooks.open(id);
      if (generation !== revision || listeners.signal.aborted) return;
      position.add(new Option('Al final', ''));
      if (pages.length) position.add(new Option('Al principio', 'first'));
      for (const page of pages.slice(0, -1)) position.add(new Option(`Después de ${page.position + 1}: ${page.name}`, page.id));
      position.disabled = submit.disabled = false;
      help.textContent = action === 'copy' ? 'El original se conserva.' : source
        ? 'Se retirará la página del cuaderno de origen después de guardar el destino.'
        : 'La pizarra independiente se enviará a la papelera después de guardar la página.';
    } catch (error) {
      if (generation === revision && !listeners.signal.aborted) help.textContent = String(error);
    }
  }
  function books(): void {
    book.replaceChildren(...choices.filter((entry) => (entry.folderId ?? '') === folder.value)
      .map((entry) => new Option(entry.name, entry.id)));
    book.disabled = !book.options.length;
    void positions();
  }
  folder.addEventListener('change', books, { signal: listeners.signal });
  book.addEventListener('change', () => { void positions(); }, { signal: listeners.signal });
  dialog.returnValue = '';
  books();
  dialog.showModal();
  return new Promise((resolve) => dialog.addEventListener('close', () => {
    listeners.abort();
    resolve(dialog.returnValue === 'go' && !submit.disabled
      ? { id: book.value, after: position.value === 'first' ? null : position.value || undefined } : null);
  }, { once: true }));
}

function bindNotebookTransfer(menu: HTMLElement, item: { id: string; name: string }, source?: string): void {
  for (const action of ['copy', 'move'] as const) {
    menu.querySelector(`[data-action="${action}"]`)!.addEventListener('click', () => {
      menu.hidePopover();
      void (async () => {
        const target = await chooseNotebook(action, item.name, source);
        if (!target) return;
        const moving = action === 'move';
        const active = current?.id === item.id;
        const api = window.aether.notebooks;
        const page = await changeLibrary(() => source
          ? (moving ? api.movePage(source, item.id, target.id, target.after) : api.copyPage(source, item.id, target.id, target.after))
          : (moving ? api.convertBoard(target.id, item.id, target.after) : api.importBoard(target.id, item.id, target.after)),
        moving && active);
        if (moving && active) await openPage(target.id, page.id);
        else if (moving && source && notebook?.id === source) await reloadNotebook();
        await refreshTree();
      })().catch((error) => setStatus('error', String(error)));
    });
  }
}

function bindFolderMove(menu: HTMLElement, id: string): void {
  menu.querySelector('[data-action="folder"]')!.addEventListener('click', () => {
    menu.hidePopover();
    void (async () => {
      const choices = [{ id: '', name: 'Biblioteca (raíz)' }, ...tree.folders.filter((folder) => folder.id !== id)];
      const target = await chooseTarget('Mover a carpeta', choices);
      if (target === null) return;
      await window.aether.library.place(id, target || null, 'inside');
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
    item.dataset.sortId = page.id;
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
    const more = item.querySelector<HTMLButtonElement>('.page-more')!;
    const menu = item.querySelector<HTMLElement>('.page-menu')!;
    bindRowMenu(item, more, menu, page.id, page.name);
    bindPageMenu(menu, page);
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
      const order = insertRelative(context.pages.map(({ id }) => id), page.id, context.pages[destination].id,
        delta < 0 ? 'before' : 'after');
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
  bindNotebookTransfer(menu, page, notebook!.id);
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

function sourceFor(doc: OpenDocument | OpenPage, scope: OcrScope): DraftSource {
  if (scope === 'notebook' && isPage(doc)) {
    return { id: doc.notebookId, name: notebook?.name ?? doc.notebookName, scope, key: `notebook:${doc.notebookId}` };
  }
  const selection = scope === 'selection' ? [...editor.selection.getSelectedIds()].sort() : [];
  return { id: doc.id, name: doc.name, scope, key: JSON.stringify([scope, doc.id, selection]) };
}

function rememberDraft(value: Draft, source: DraftSource): void {
  draft = value;
  draftSource = source;
  drafts.delete(source.key);
  drafts.set(source.key, { draft: value, source });
  if (drafts.size > 8) drafts.delete(drafts.keys().next().value!);
}

function showDraft(): void {
  if (!draft) return;
  ocrPagePreviewBox.hidden = draft.kind !== 'notebook';
  if (draft.kind === 'notebook') {
    ocrPagePreview.replaceChildren(new Option('Cuaderno', '-1'));
    draft.pages.forEach((page, index) => ocrPagePreview.add(new Option(page.name, String(index))));
  }
  ocrPreview.value = draft.markdown;
  ocrExport.disabled = false;
  paintPreview();
}

function openOcr(scope?: OcrScope): void {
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
  ocrPagePreviewBox.hidden = true;
  ocrRendered.replaceChildren();
  draftReferences = [];
  renderReferences();
  ocrProgress.textContent = 'Listo. El texto se puede editar antes de exportar.';
  const cached = drafts.get(sourceFor(current, chosen).key);
  draft = cached?.draft ?? null;
  draftSource = cached?.source ?? null;
  if (!ocrDialog.open) ocrDialog.show();
  if (cached) {
    showDraft();
    ocrProgress.textContent = `Borrador guardado en esta sesión · ${cached.source.name}`;
  }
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

function selectedScope(): OcrScope {
  const checked = ocrDialog.querySelector<HTMLInputElement>('input[name="scope"]:checked');
  if (checked?.value === 'notebook' && notebook) return 'notebook';
  return checked?.value === 'selection' ? 'selection' : 'full';
}

async function runNotebookOcr(doc: OpenPage, controller: AbortController, active: () => boolean): Promise<void> {
  const source = sourceFor(doc, 'notebook');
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
  rememberDraft({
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
  }, { ...source, name: frozen.name });
  showDraft();
  ocrWarnings.textContent = warnings.join('\n');
  ocrWarnings.hidden = warnings.length === 0;
  ocrMeta.textContent =
    `Cuaderno · ${results.length}/${frozen.pages.length} páginas · ${strokeCount} trazos · ` +
    `${regions} región(es) · ${((Date.now() - started) / 1000).toFixed(1)} s · origen: ${frozen.name}`;
  ocrProgress.textContent = cancelled ? 'Reconocimiento cancelado. Se conservaron las páginas procesadas.' : incomplete
    ? 'Conversión incompleta: se conservaron las páginas procesadas. Revisa los avisos.'
    : `Reconocimiento terminado. ${results.length} página(s) listas para revisar.`;
}

async function runOcr(): Promise<void> {
  if (!current || ocrAbort) return;
  const scope = selectedScope();
  if (scope === 'selection' && !editor.hasSelection()) {
    ocrProgress.textContent = 'No hay trazos seleccionados.';
    return;
  }
  const doc = current;
  const source = sourceFor(doc, scope);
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
    rememberDraft({ ...result, kind: 'single' }, source);
    showDraft();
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

function noteRequest(name: string, markdown: string, assetFolder: string, assets: ConversionDraft['assets']): MarkdownExportRequest {
  return { documentName: name, markdown, assetFolder, assets: exportAssets(assets) };
}

function pageRequest(page: PageResult, name = page.name): MarkdownExportRequest {
  return noteRequest(name, page.markdown, page.assetFolder, page.assets);
}

function notebookChoices(label: string, recognized: NotebookDraft): ExportChoice[] {
  const width = String(recognized.pages.at(-1)!.position + 1).length;
  return [
    { label: 'Markdown · Cuaderno, una nota por página', content: { notes: recognized.pages.map((page) =>
      pageRequest(page, `${String(page.position + 1).padStart(width, '0')} - ${page.name}`)) } },
    { label: 'Markdown · Cuaderno en una sola nota', content: recognized.canCombine
      ? { notes: [noteRequest(label, recognized.markdown, `assets-${recognized.notebookId.slice(0, 8)}`, recognized.assets)] }
      : { unavailable: 'El cuaderno tiene formatos mixtos o una conversión parcial. Exporta por separado.' } },
  ];
}

function exportFromPreview(): void {
  if (!draft || !draftSource) return;
  if (draft.kind === 'single') {
    showExport(draftSource.name, [{
      label: draftSource.scope === 'selection' ? 'Markdown · Selección reconocida' : 'Markdown · Página reconocida',
      content: { notes: [noteRequest(draftSource.name, draft.markdown, draft.destination.assetFolder, draft.assets)] },
    }]);
    return;
  }
  const choices = notebookChoices(draftSource.name, draft);
  const page = draft.pages[Number(ocrPagePreview.value)];
  if (page) choices.unshift({ label: `Markdown · ${page.name}`, content: { notes: [pageRequest(page)] } });
  showExport(draftSource.name, choices);
}

function exportCurrent(): void {
  const doc = current;
  if (!doc) return;
  const choices: ExportChoice[] = [];
  const selection = editor.selection.snapshotSelectedStrokes();
  const book = isPage(doc) ? drafts.get(sourceFor(doc, 'notebook').key)?.draft : undefined;
  const recognizedBook = book?.kind === 'notebook' ? book : undefined;
  const recognize = (scope: OcrScope) => ({ recognize: () => { openOcr(scope); void runOcr(); } });
  for (const [scope, label] of [['selection', 'Selección actual'], ['full', 'Página actual']] as const) {
    if (scope === 'selection' && !selection.length) continue;
    const saved = drafts.get(sourceFor(doc, scope).key)?.draft;
    const page = scope === 'full' ? recognizedBook?.pages.find(({ id }) => id === doc.id) : undefined;
    const request = saved?.kind === 'single'
      ? noteRequest(doc.name, saved.markdown, saved.destination.assetFolder, saved.assets)
      : page && pageRequest(page, doc.name);
    choices.push({ label: `Markdown · ${label}`, content: request ? { notes: [request] } : doc.readonly
      ? { unavailable: 'El documento es de solo lectura.' } : recognize(scope) });
  }
  if (isPage(doc)) {
    if (recognizedBook) choices.push(...notebookChoices(recognizedBook.name, recognizedBook));
    else {
      const content = doc.readonly ? { unavailable: 'El documento es de solo lectura.' } : recognize('notebook');
      choices.push({ label: 'Markdown · Cuaderno, una nota por página', content },
        { label: 'Markdown · Cuaderno en una sola nota (si es compatible)', content });
    }
  }
  const file = editor.buildFile();
  if (selection.length) choices.push({
    label: 'SVG vectorial · Selección actual',
    content: { vector: { name: `${doc.name} - selección`, serialize: () => JSON.stringify({ ...file, strokes: selection }) } },
  });
  choices.push({ label: 'SVG vectorial · Página actual', content: file.strokes.length
    ? { vector: { name: doc.name, serialize: () => JSON.stringify(file) } } : { unavailable: 'La página no tiene trazos.' } });
  showExport(isPage(doc) ? `${notebook?.name ?? doc.notebookName} · ${doc.name}` : doc.name, choices);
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
  bindRowMenus(document);
  docList.addEventListener('toggle', () => {
    if (treeRefreshDeferred) renderTree();
  }, true);
  bindPointerSort(docList, (source, target) => {
    const id = source.dataset.sortId!;
    void (async () => {
      if (target.position === 'inside' && target.id && target.element.dataset.sortKind === 'notebook') {
        const notebookId = target.id;
        const page = await withPausedEditor(() => window.aether.notebooks.importBoard(notebookId, id));
        await openPage(notebookId, page.id);
        return;
      }
      await window.aether.library.place(id, target.id, target.position);
      if (target.position === 'inside' && target.id) {
        const expanded = collapsedFolders();
        expanded.delete(target.id);
        saveCollapsedFolders(expanded);
      }
      await refreshTree();
    })().catch((error) => setStatus('error', String(error)));
  });
  bindPointerSort(pageList, (source, target) => {
    const context = notebook;
    if (!context) return;
    const order = insertRelative(context.pages.map(({ id }) => id), source.dataset.sortId!, target.id,
      target.position === 'after' ? 'after' : 'before');
    void window.aether.notebooks.reorderPages(context.id, order)
      .then(() => { if (notebook?.id === context.id) return reloadNotebook(); })
      .catch((error) => setStatus('error', String(error)));
  });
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

  el('clear').addEventListener('click', () => {
    if (!current) return;
    if (!window.confirm('¿Borrar todos los trazos de esta página?')) return;
    editor.clearAll();
  });

  el('ocr').addEventListener('click', () => openOcr());

  el('export').addEventListener('click', exportCurrent);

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
    } else if (draft) draft.markdown = ocrPreview.value;
    paintPreview();
  });
  ocrRendered.addEventListener('click', (event) => {
    const anchor = (event.target as Element | null)?.closest('a');
    if (anchor) event.preventDefault();
  });
  ocrRun.addEventListener('click', () => { void runOcr(); });
  ocrCancel.addEventListener('click', () => ocrAbort?.abort());
  ocrCopy.addEventListener('click', () => { void copyMarkdown(); });
  ocrExport.addEventListener('click', exportFromPreview);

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
    if (current) rememberView(current);
    void flush().catch(() => {});
  });
  window.aether.documents.onCloseRequest(() => {
    void (async () => {
      try {
        if (current) rememberView(current);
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
