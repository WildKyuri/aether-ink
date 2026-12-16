import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { randomUUID } from 'node:crypto';
import { unwatchFile, watchFile } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  AppInfo,
  DocumentSummary,
  LibraryTree,
  MarkdownExportRequest,
  NotebookSummary,
  OpenDocument,
  OpenPage,
  SaveResult,
} from '../shared/api';
import { deserialize } from '../core/file-format';
import { createDefaultFile } from '../core/entities';
import { pageSize, validatePageGuide } from '../core/page-guide';
import { DocumentStore } from './document-store';
import type { SharedDocumentHandle } from './document-store';
import { exportBundle, exportMarkdown, exportVectorRequest } from './export-service';
import { FsDrawingRepository } from './fs-repository';
import { FsRecoveryStore } from './fs-recovery-store';
import { Library, type LibraryEntry } from './library';
import { sanitizeName } from './names';
import { NotebookService } from './notebook-service';
import { OcrService } from './ocr-service';
import { SettingsService } from './settings-service';

const SMOKE = process.env.AETHER_SMOKE === '1';
const INPUT_DEBUG = process.env.AETHER_INPUT_DEBUG === '1';
if (process.env.AETHER_USER_DATA) app.setPath('userData', process.env.AETHER_USER_DATA);
// Two instances sharing a library would fight over the same files. Smoke runs skip the lock
// so a dev window can stay open while the automated check uses its own data directory.
const singleInstance = SMOKE || app.requestSingleInstanceLock();
if (!singleInstance) app.quit();

/** Ozone switch as seen by Electron; confirm the actual backend with the compositor. */
function describeOzone(): string {
  const platform = app.commandLine.getSwitchValue('ozone-platform');
  const hint = app.commandLine.getSwitchValue('ozone-platform-hint');
  if (platform) return `ozone-platform=${platform}`;
  return hint ? `ozone-platform-hint=${hint}` : 'auto';
}
const ozoneBackend = describeOzone();

let win: BrowserWindow | null = null;
let library: Library;
let settings: SettingsService;
let store: DocumentStore;
let notebooks: NotebookService;
let ocr: OcrService;
let ocrProfile: { id: string; service: OcrService } | null = null;
let ocrRequest: { id: string; controller: AbortController } | null = null;
let exportsDir = '';
let selectedExportFolder: string | null = null;
let writtenExportFolder: string | null = null;
let flushed = false;
let editorReady = false;
let closePending = false;
let closeConfirmed = false;

interface Session {
  kind: 'board' | 'page';
  id: string;
  /** Notebook that owns the open page. Present only for page sessions. */
  notebookId?: string;
  token: string;
  path: string;
  handle: SharedDocumentHandle;
}

let session: Session | null = null;

function summary(entry: LibraryEntry): DocumentSummary {
  return { id: entry.id, name: entry.name, createdAt: entry.createdAt, updatedAt: entry.updatedAt };
}

async function libraryTree(): Promise<LibraryTree> {
  const notebooksOut: NotebookSummary[] = [];
  for (const entry of library.notebooks()) {
    notebooksOut.push({
      kind: 'notebook',
      id: entry.id,
      name: entry.name,
      folderId: entry.folderId,
      pageCount: await notebooks.pageCount(entry.id),
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
    });
  }
  return {
    order: library.orderedIds(),
    folders: library.folders(),
    boards: library.list().map((entry) => ({ ...summary(entry), kind: 'board' as const, folderId: entry.folderId })),
    notebooks: notebooksOut,
  };
}

function send(channel: string, payload: unknown): void {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function guard(event: IpcMainInvokeEvent): void {
  if (!win || event.sender !== win.webContents) throw new Error('Origen IPC no autorizado.');
}

function saveStatus(status: string, id: string, error?: unknown): void {
  const message = error instanceof Error ? error.message : error === undefined ? undefined : String(error);
  send('documents:save-state', { id, status, error: message });
}

async function closeSession(): Promise<void> {
  const current = session;
  if (!current) return;
  await store.flushPath(current.path, true);
  releaseSession(current);
}

function releaseSession(current: Session): void {
  if (session !== current) return;
  session = null;
  unwatchFile(current.path);
  current.handle.release();
}

async function openDocument(id: string): Promise<OpenDocument> {
  const entry = library.entry(id);
  if (!entry) throw new Error('El documento ya no existe en la biblioteca.');
  await closeSession();
  const path = library.pathOf(id);
  const handle = await store.acquire(path, repo());
  session = { kind: 'board', id, token: randomUUID(), path, handle };
  settings.update({ lastDocumentId: id }).catch(() => {});

  subscribeSession(path, id);
  const info = sessionInfo(handle);
  return {
    id,
    token: session.token,
    name: entry.name,
    file: handle.getFile(),
    ...info,
  };
}

async function openPage(notebookId: string, pageId: string): Promise<OpenPage> {
  const notebook = library.notebook(notebookId);
  if (!notebook) throw new Error('El cuaderno ya no existe en la biblioteca.');
  const opened = await notebooks.open(notebookId);
  const page = opened.pages.find((candidate) => candidate.id === pageId);
  if (!page) throw new Error('La página ya no existe en el cuaderno.');
  await closeSession();
  const path = notebooks.pagePath(notebookId, pageId);
  const handle = await store.acquire(path, repo());
  session = { kind: 'page', id: pageId, notebookId, token: randomUUID(), path, handle };

  subscribeSession(path, pageId);
  const info = sessionInfo(handle);
  return {
    kind: 'page',
    id: pageId,
    notebookId,
    notebookName: opened.name,
    pages: opened.pages,
    token: session.token,
    name: page.name,
    file: handle.getFile(),
    ...info,
  };
}

function sessionInfo(handle: SharedDocumentHandle): Pick<OpenDocument, 'readonly' | 'recovery' | 'warnings'> {
  const recovery = handle.getRecovery();
  const readonly = handle.isReadonly();
  const warnings: string[] = [];
  if (readonly && recovery) {
    warnings.push(`Contenido recuperado de una copia de seguridad (${recovery.strokeCount} trazos).`);
  } else if (readonly) {
    warnings.push('El archivo no se pudo leer; no se sobrescribirá hasta repararlo.');
  }
  return { readonly, recovery, warnings };
}

/** Watch external edits for whichever document the single window currently has open. */
function subscribeSession(path: string, id: string): void {
  if (!session) return;
  session.handle.subscribe(() => {
    const current = session;
    if (!current || current.path !== path) return;
    send('documents:external-change', { id, file: current.handle.getFile() });
  });
  watchFile(path, { interval: 1000 }, () => {
    void reconcilePath(id, path);
  });
}

function repo(): FsDrawingRepository {
  return new FsDrawingRepository();
}

async function reconcilePath(id: string, path: string): Promise<void> {
  if (!session || session.path !== path) return;
  const token = await store.beginReconcile(path);
  if (token === null) return;
  let content: string;
  try {
    content = await readFile(path, 'utf8');
  } catch {
    return; // a missing file is not an edit; the canonical state stays in memory
  }
  const result = store.reconcile(path, content, token);
  if (result === 'reread') {
    // A write settled between our stat and read; read once more with a fresh token.
    setTimeout(() => { void reconcilePath(id, path); }, 150);
  }
}

async function createWindow(): Promise<BrowserWindow> {
  const window = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#0b0d10',
    show: false,
    autoHideMenuBar: true,
    title: 'Aether Ink',
    icon: join(__dirname, '../renderer/aether-ink.png'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  win = window;
  editorReady = closePending = closeConfirmed = false;
  window.webContents.on('render-process-gone', () => { editorReady = false; });
  window.on('close', (event) => {
    if (!editorReady || closeConfirmed || flushed) return;
    event.preventDefault();
    if (!closePending) {
      closePending = true;
      send('documents:close-request', null);
    }
  });
  if (SMOKE || INPUT_DEBUG) {
    window.webContents.on('console-message', (_e, level, message) => console.log('RENDERER', level, message));
  }
  window.once('ready-to-show', () => window.show());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F5') {
      window.webContents.reload();
      event.preventDefault();
    }
    if (!app.isPackaged && input.control && input.shift && input.key.toLowerCase() === 'i') {
      window.webContents.toggleDevTools();
      event.preventDefault();
    }
  });
  await window.loadFile(
    join(__dirname, '../renderer/index.html'),
    INPUT_DEBUG ? { query: { inputDebug: '1' } } : undefined,
  );
  return window;
}

function registerIpc(): void {
  // Serialize navigation and structural writes across both notebooks and the library index.
  let operations = Promise.resolve();
  const organize = (channel: string, run: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown): void => {
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      guard(event);
      const result = operations.then(() => run(event, ...args));
      operations = result.then(() => {}, () => {});
      return result;
    });
  };
  ipcMain.handle('app:info', (event): AppInfo => {
    guard(event);
    return { version: app.getVersion(), platform: process.platform, libraryPath: library.drawingsDir };
  });

  ipcMain.handle('documents:list', (event) => {
    guard(event);
    return library.list().map(summary);
  });

  organize('documents:create', async (event, name: unknown, folder: unknown) => {
    guard(event);
    if (folder != null && typeof folder !== 'string') throw new Error('Carpeta inválida.');
    const entry = await library.create(sanitizeName(typeof name === 'string' ? name : 'Pizarra'), folder ?? null);
    return summary(entry);
  });

  organize('documents:open', async (event, id: unknown) => {
    guard(event);
    if (typeof id !== 'string') throw new Error('Documento inválido.');
    return openDocument(id);
  });

  ipcMain.handle('documents:save', async (event, id: unknown, token: unknown, json: unknown): Promise<SaveResult> => {
    guard(event);
    if (!session || session.id !== id || session.token !== token) {
      throw new Error('La sesión del documento cambió; el guardado fue rechazado.');
    }
    if (typeof json !== 'string') throw new Error('Contenido inválido.');
    if (session.handle.isReadonly()) throw new Error('El archivo es de solo lectura.');
    if (json.length > 64_000_000) throw new Error('El documento excede el tamaño permitido.');
    const parsed = deserialize(json);
    if (parsed.readonly || parsed.empty) throw new Error('El documento no se puede guardar: estructura inválida.');
    saveStatus('saving', session.id);
    session.handle.commit(parsed.file);
    return { status: 'queued' };
  });

  ipcMain.handle('documents:flush', async (event, id: unknown) => {
    guard(event);
    const active = session;
    if (active && active.id === id) await store.flushPath(active.path, true);
  });

  ipcMain.handle('documents:import', async (event) => {
    guard(event);
    const result = await dialog.showOpenDialog(win!, {
      title: 'Importar pizarra .blackboard',
      properties: ['openFile'],
      filters: [{ name: 'Pizarra Blackboard', extensions: ['blackboard', 'json'] }],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    const entry = await library.importFile(result.filePaths[0]);
    return summary(entry);
  });

  organize('documents:rename', async (event, id: unknown, name: unknown) => {
    guard(event);
    if (typeof id !== 'string' || typeof name !== 'string') throw new Error('Renombrado inválido.');
    const oldPath = library.pathOf(id);
    if (session?.kind === 'board' && session.id === id) await closeSession();
    const entry = await library.rename(id, sanitizeName(name));
    // Move the entry and its recovery slots with the file, so reopening the new path still
    // finds the snapshots written under the old name.
    await store.rename(oldPath, library.pathOf(entry.id));
    return summary(entry);
  });

  organize('documents:moveToTrash', async (event, id: unknown) => {
    guard(event);
    if (typeof id !== 'string') throw new Error('Documento inválido.');
    if (session?.kind === 'board' && session.id === id) await closeSession();
    const path = library.pathOf(id);
    await library.moveToTrash(id);
    await recovery().remove(path);
  });

  ipcMain.handle('documents:reveal', (event, id: unknown) => {
    guard(event);
    if (typeof id === 'string') shell.showItemInFolder(library.pathOf(id));
  });

  ipcMain.handle('documents:confirmRecovery', (event, id: unknown, token: unknown) => {
    guard(event);
    if (!session || session.id !== id || session.token !== token) throw new Error('Sesión inválida.');
    session.handle.confirmRecovery();
  });
  ipcMain.handle('documents:readyToEdit', (event) => {
    guard(event);
    editorReady = true;
  });
  ipcMain.handle('documents:closeWindow', (event, saved: unknown) => {
    guard(event);
    if (!closePending) return;
    closePending = false;
    if (saved !== true) return;
    closeConfirmed = true;
    win?.close();
  });

  ipcMain.handle('library:tree', async (event) => {
    guard(event);
    return libraryTree();
  });

  organize('library:place', (_event, id, target, placement) => {
    if (typeof id !== 'string' || (target !== null && typeof target !== 'string') ||
        (placement !== 'before' && placement !== 'after' && placement !== 'inside')) {
      throw new Error('Posición inválida.');
    }
    return library.place(id, target, placement);
  });

  organize('library:createFolder', async (event, name: unknown, parentId: unknown) => {
    guard(event);
    if (typeof name !== 'string') throw new Error('Nombre de carpeta inválido.');
    const entry = await library.createFolder(name, parentId === null ? null : String(parentId));
    return { ...entry };
  });

  organize('library:renameFolder', async (event, id: unknown, name: unknown) => {
    guard(event);
    if (typeof id !== 'string' || typeof name !== 'string') throw new Error('Renombrado inválido.');
    return { ...(await library.renameFolder(id, name)) };
  });

  organize('library:moveFolder', async (event, id: unknown, parentId: unknown) => {
    guard(event);
    if (typeof id !== 'string') throw new Error('Carpeta inválida.');
    await library.moveFolder(id, parentId === null ? null : String(parentId));
  });

  organize('library:deleteFolder', async (event, id: unknown) => {
    guard(event);
    if (typeof id !== 'string') throw new Error('Carpeta inválida.');
    await library.deleteFolder(id);
  });

  organize('library:move', async (event, id: unknown, kind: unknown, folderId: unknown) => {
    guard(event);
    if (typeof id !== 'string' || (kind !== 'board' && kind !== 'notebook')) throw new Error('Elemento inválido.');
    await library.move(id, kind, folderId === null ? null : String(folderId));
  });

  organize('library:createNotebook', async (event, name: unknown, folderId: unknown) => {
    guard(event);
    if (typeof name !== 'string') throw new Error('Nombre de cuaderno inválido.');
    const entry = await library.createNotebook(name, folderId === null ? null : String(folderId));
    return {
      kind: 'notebook' as const, id: entry.id, name: entry.name, folderId: entry.folderId,
      pageCount: 0, createdAt: entry.createdAt, updatedAt: entry.updatedAt,
    };
  });

  organize('library:renameNotebook', async (event, id: unknown, name: unknown) => {
    guard(event);
    if (typeof id !== 'string' || typeof name !== 'string') throw new Error('Renombrado inválido.');
    const entry = await library.renameNotebook(id, name);
    return {
      kind: 'notebook' as const, id: entry.id, name: entry.name, folderId: entry.folderId,
      pageCount: await notebooks.pageCount(entry.id), createdAt: entry.createdAt, updatedAt: entry.updatedAt,
    };
  });

  organize('library:moveNotebookToTrash', async (event, id: unknown) => {
    guard(event);
    if (typeof id !== 'string') throw new Error('Cuaderno inválido.');
    if (session?.kind === 'page' && session.notebookId === id) await closeSession();
    await library.moveNotebookToTrash(id);
  });

  ipcMain.handle('notebooks:open', async (event, id: unknown) => {
    guard(event);
    if (typeof id !== 'string') throw new Error('Cuaderno inválido.');
    return notebooks.open(id);
  });

  organize('notebooks:openPage', async (event, notebookId: unknown, pageId: unknown) => {
    guard(event);
    if (typeof notebookId !== 'string' || typeof pageId !== 'string') throw new Error('Página inválida.');
    return openPage(notebookId, pageId);
  });

  ipcMain.handle('notebooks:pageFile', async (event, notebookId: unknown, pageId: unknown) => {
    guard(event);
    if (typeof notebookId !== 'string' || typeof pageId !== 'string') throw new Error('Página inválida.');
    const loaded = await notebooks.pageFile(notebookId, pageId);
    if (loaded.readonly || loaded.empty) throw new Error('No se pudo leer la página.');
    return loaded.file;
  });

  organize('notebooks:snapshot', async (_event, notebookId) => {
    if (typeof notebookId !== 'string') throw new Error('Cuaderno inválido.');
    const profile = settings.get();
    if (session?.notebookId === notebookId) await store.flushPath(session.path, true);
    const capture = await notebooks.snapshot(notebookId);
    ocrProfile = { id: randomUUID(), service: new OcrService(() => profile) };
    return { ...capture, ocrProfile: ocrProfile.id };
  });

  ipcMain.handle('notebooks:deletedPages', (event, notebookId: unknown) => {
    guard(event);
    if (typeof notebookId !== 'string') throw new Error('Cuaderno inválido.');
    return notebooks.deletedPages(notebookId);
  });

  organize('notebooks:addPage', async (event, notebookId: unknown, afterPageId: unknown, name: unknown, guide: unknown) => {
    guard(event);
    if (typeof notebookId !== 'string') throw new Error('Cuaderno inválido.');
    const file = createDefaultFile();
    const pageGuide = validatePageGuide(guide);
    if (pageGuide) {
      file.pageGuide = pageGuide;
      const size = pageSize(pageGuide.mode);
      if (size) {
        file.width = size.width;
        file.height = size.height;
      }
    }
    return notebooks.addPage(notebookId, {
      afterPageId: typeof afterPageId === 'string' || afterPageId === null ? afterPageId : undefined,
      name: typeof name === 'string' ? name : undefined,
      file,
    });
  });

  organize('notebooks:duplicatePage', async (event, notebookId: unknown, pageId: unknown) => {
    guard(event);
    if (typeof notebookId !== 'string' || typeof pageId !== 'string') throw new Error('Página inválida.');
    await store.flushPath(notebooks.pagePath(notebookId, pageId), true);
    return notebooks.duplicatePage(notebookId, pageId);
  });

  organize('notebooks:renamePage', async (event, notebookId: unknown, pageId: unknown, name: unknown) => {
    guard(event);
    if (typeof notebookId !== 'string' || typeof pageId !== 'string' || typeof name !== 'string') {
      throw new Error('Página inválida.');
    }
    return notebooks.renamePage(notebookId, pageId, name);
  });

  organize('notebooks:reorderPages', async (event, notebookId: unknown, orderedIds: unknown) => {
    guard(event);
    if (typeof notebookId !== 'string' || !Array.isArray(orderedIds) ||
        !orderedIds.every((id): id is string => typeof id === 'string')) {
      throw new Error('Orden de páginas inválido.');
    }
    await notebooks.reorderPages(notebookId, orderedIds);
  });

  organize('notebooks:deletePage', async (event, notebookId: unknown, pageId: unknown) => {
    guard(event);
    if (typeof notebookId !== 'string' || typeof pageId !== 'string') throw new Error('Página inválida.');
    if (session?.notebookId === notebookId && session?.id === pageId) await closeSession();
    await notebooks.deletePage(notebookId, pageId);
  });

  organize('notebooks:restorePage', async (event, notebookId: unknown, pageId: unknown) => {
    guard(event);
    if (typeof notebookId !== 'string' || typeof pageId !== 'string') throw new Error('Página inválida.');
    return notebooks.restorePage(notebookId, pageId);
  });

  organize('notebooks:movePage', async (event, from: unknown, pageId: unknown, to: unknown, after: unknown) => {
    guard(event);
    if (typeof from !== 'string' || typeof pageId !== 'string' || typeof to !== 'string') {
      throw new Error('Página inválida.');
    }
    const active = session?.notebookId === from && session?.id === pageId ? session : null;
    if (active) await store.flushPath(active.path, true);
    const page = await notebooks.movePage(from, pageId, to, after === null || typeof after === 'string' ? after : undefined);
    if (active) releaseSession(active);
    return page;
  });

  organize('notebooks:copyPage', async (event, from: unknown, pageId: unknown, to: unknown, after: unknown) => {
    guard(event);
    if (typeof from !== 'string' || typeof pageId !== 'string' || typeof to !== 'string') {
      throw new Error('Página inválida.');
    }
    await store.flushPath(notebooks.pagePath(from, pageId), true);
    return notebooks.copyPage(from, pageId, to, after === null || typeof after === 'string' ? after : undefined);
  });

  organize('notebooks:importBoard', async (event, notebookId: unknown, boardId: unknown, after: unknown) => {
    guard(event);
    if (typeof notebookId !== 'string' || typeof boardId !== 'string') throw new Error('Pizarra inválida.');
    await store.flushPath(library.pathOf(boardId), true);
    return notebooks.importBoard(notebookId, boardId, after === null || typeof after === 'string' ? after : undefined);
  });

  organize('notebooks:convertBoard', async (event, notebookId: unknown, boardId: unknown, after: unknown) => {
    guard(event);
    if (typeof notebookId !== 'string' || typeof boardId !== 'string') throw new Error('Pizarra inválida.');
    const active = session?.kind === 'board' && session.id === boardId ? session : null;
    if (active) await store.flushPath(active.path, true);
    const page = await notebooks.convertBoard(notebookId, boardId, after === null || typeof after === 'string' ? after : undefined);
    if (active) releaseSession(active);
    return page;
  });

  ipcMain.handle('settings:get', (event) => {
    guard(event);
    return settings.get();
  });

  ipcMain.handle('settings:update', async (event, patch: unknown) => {
    guard(event);
    if (!patch || typeof patch !== 'object') return settings.get();
    return settings.update(patch);
  });

  ipcMain.handle('ocr:status', async (event) => {
    guard(event);
    return ocr.status();
  });

  ipcMain.handle('ocr:run', async (event, request: unknown) => {
    guard(event);
    const value = (request ?? {}) as { pngBase64?: unknown; sourcePath?: unknown; requestId?: unknown; profile?: unknown };
    if (typeof value.pngBase64 !== 'string' || typeof value.sourcePath !== 'string') {
      throw new Error('Solicitud de OCR inválida.');
    }
    const id = value.requestId ?? randomUUID();
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) throw new Error('ID de OCR inválido.');
    if (ocrRequest) {
      throw new Error('Ya hay un reconocimiento en curso.');
    }
    const service = value.profile === undefined ? ocr : ocrProfile?.id === value.profile ? ocrProfile?.service : null;
    if (!service) throw new Error('La configuración capturada para el OCR ya no está disponible.');
    const controller = new AbortController();
    ocrRequest = { id, controller };
    try {
      return await service.run({ pngBase64: value.pngBase64, sourcePath: value.sourcePath }, controller.signal);
    } finally {
      if (ocrRequest?.controller === controller) ocrRequest = null;
    }
  });

  ipcMain.handle('ocr:cancel', (event, id: unknown) => {
    guard(event);
    if (ocrRequest?.id === id) ocrRequest?.controller.abort();
  });

  ipcMain.handle('ocr:releaseProfile', (event, id: unknown) => {
    guard(event);
    if (ocrProfile?.id === id) ocrProfile = null;
  });

  ipcMain.handle('export:pickFolder', async (event) => {
    guard(event);
    await mkdir(exportsDir, { recursive: true });
    if (SMOKE) {
      selectedExportFolder = exportsDir;
      return exportsDir;
    }
    const result = await dialog.showOpenDialog(win!, {
      title: 'Carpeta de exportación',
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: selectedExportFolder ?? exportsDir,
    });
    if (result.canceled || !result.filePaths[0]) return null;
    return selectedExportFolder = result.filePaths[0];
  });

  ipcMain.handle('export:markdown', async (event, request: unknown) => {
    guard(event);
    const value = (request ?? {}) as {
      documentName?: unknown; markdown?: unknown; assets?: unknown; assetFolder?: unknown; folder?: unknown;
    };
    if (typeof value.documentName !== 'string' || typeof value.markdown !== 'string' ||
        typeof value.assetFolder !== 'string' || !Array.isArray(value.assets)) {
      throw new Error('Solicitud de exportación inválida.');
    }
    if (!selectedExportFolder || value.folder !== selectedExportFolder) {
      throw new Error('Elige la carpeta de exportación.');
    }
    if (!value.assets.every((asset): asset is { fileName: string; mimeType: 'image/svg+xml'; data: string } =>
        !!asset && typeof asset === 'object' &&
        typeof (asset as { fileName?: unknown }).fileName === 'string' &&
        (asset as { mimeType?: unknown }).mimeType === 'image/svg+xml' &&
        typeof (asset as { data?: unknown }).data === 'string')) {
      throw new Error('La exportación contiene un recurso inválido.');
    }
    const folder = selectedExportFolder;
    const result = await exportMarkdown({
      documentName: value.documentName,
      markdown: value.markdown,
      assets: value.assets,
      assetFolder: value.assetFolder,
      folder,
    }, exportsDir);
    if (result) writtenExportFolder = folder;
    return result;
  });

  ipcMain.handle('export:bundle', async (event, request: unknown) => {
    guard(event);
    if (!selectedExportFolder) throw new Error('Elige la carpeta de exportación.');
    const value = (request ?? {}) as { folder?: unknown; note?: unknown; pages?: unknown };
    const check = (candidate: unknown): candidate is MarkdownExportRequest => {
      if (!candidate || typeof candidate !== 'object') return false;
      const item = candidate as { documentName?: unknown; markdown?: unknown; assets?: unknown; assetFolder?: unknown };
      return typeof item.documentName === 'string' && typeof item.markdown === 'string' &&
        typeof item.assetFolder === 'string' && Array.isArray(item.assets);
    };
    if (value.folder !== selectedExportFolder || (value.note !== null && !check(value.note)) ||
        !Array.isArray(value.pages) || !value.pages.every(check) || (value.note === null && !value.pages.length)) {
      throw new Error('Solicitud de exportación inválida.');
    }
    return exportBundle({
      folder: selectedExportFolder,
      note: value.note,
      pages: value.pages,
    }, exportsDir);
  });

  let exportingVector = false;
  ipcMain.handle('export:vector', async (event, name: unknown, json: unknown, folder: unknown) => {
    guard(event);
    if (typeof name !== 'string' || typeof json !== 'string') {
      return { ok: false, message: 'No se recibieron datos válidos para exportar el dibujo.' };
    }
    if (!selectedExportFolder || folder !== selectedExportFolder) {
      return { ok: false, message: 'Elige de nuevo la carpeta de exportación.' };
    }
    if (exportingVector) return { ok: false, message: 'Ya se está guardando un SVG; espera a que termine.' };
    const selected = selectedExportFolder;
    exportingVector = true;
    try {
      const result = await exportVectorRequest(name, json, selected);
      if (result.ok) writtenExportFolder = selected;
      return result;
    } finally {
      exportingVector = false;
    }
  });

  ipcMain.handle('export:openFolder', async (event, folder: unknown) => {
    guard(event);
    if (!writtenExportFolder || folder !== writtenExportFolder) throw new Error('La carpeta aún no tiene una exportación confirmada.');
    const error = await shell.openPath(writtenExportFolder);
    if (error) throw new Error(`No se pudo abrir la carpeta: ${error}`);
  });
}

function recovery(): FsRecoveryStore {
  return recoveryStore;
}

let recoveryStore: FsRecoveryStore;

async function bootstrap(): Promise<void> {
  console.log('[aether-ink] entorno', JSON.stringify({
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    platform: process.platform,
    session: process.env.XDG_SESSION_TYPE ?? null,
    wayland: process.env.WAYLAND_DISPLAY ?? null,
    display: process.env.DISPLAY ?? null,
    ozone: ozoneBackend,
    inputDebug: INPUT_DEBUG,
    argv: process.argv.slice(1),
  }));
  const root = app.getPath('userData');
  const libraryRoot = join(root, 'library');
  library = new Library(
    join(libraryRoot, 'drawings'),
    join(libraryRoot, 'trash'),
    join(libraryRoot, 'index.json'),
    join(libraryRoot, 'notebooks'),
  );
  await library.init();
  settings = new SettingsService(join(root, 'settings.json'));
  await settings.load();
  recoveryStore = new FsRecoveryStore(join(root, 'recovery'));
  notebooks = new NotebookService(library, recoveryStore);
  await notebooks.recoverPendingMove().catch((error) => console.error('[aether-ink] traslado pendiente:', error));
  exportsDir = join(root, 'exports');

  store = new DocumentStore({
    recovery: recoveryStore,
    saveDelayMs: 250,
    snapshotIntervalMs: 30_000,
    onEvent: (event) => {
      if (!session || event.path !== session.path) return;
      switch (event.kind) {
        case 'saved':
          saveStatus('saved', session.id);
          if (session.kind === 'page' && session.notebookId) library.touchNotebook(session.notebookId);
          else library.touch(session.id);
          break;
        case 'save-failed':
          saveStatus('error', session.id, event.error);
          break;
        case 'save':
          saveStatus('error', session.id, event.error);
          break;
        case 'reconcile-conflict':
          saveStatus('conflict', session.id, 'El archivo cambió fuera de Aether Ink.');
          break;
        case 'reconcile-invalid':
        case 'reconcile-empty':
          saveStatus('error', session.id, 'Se ignoró un cambio externo ilegible.');
          break;
        case 'recovery':
          saveStatus('recovered', session.id, event.error);
          break;
        default:
          break;
      }
    },
  });
  ocr = new OcrService(() => settings.get());

  if (SMOKE) {
    const entries = library.list();
    if (entries.length === 0) await library.create('Prueba de humo');
  }

  Menu.setApplicationMenu(null);
  registerIpc();
  win = await createWindow();
  win.on('closed', () => { win = null; });
}

async function runSmoke(window: BrowserWindow): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 1200));
  const result = await window.webContents.executeJavaScript(`(async () => {
    const api = window.aether;
    if (!api) return { ok: false, error: 'preload ausente' };
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const info = await api.app.info();
    const settings = await api.settings.get();

    const docs = await api.documents.list();
    const target = docs[0];
    const item = [...document.querySelectorAll('#doc-list .doc-open')]
      .find((node) => node.textContent.trim() === target.name);
    item.click();
    await sleep(500);
    const canvas = document.querySelector('.aether-canvas-active');
    const sidebarToggle = document.getElementById('sidebar-toggle');
    const workspace = document.querySelector('.workspace');
    const expandedWidth = workspace.clientWidth;
    sidebarToggle.click();
    const sidebarOk = workspace.clientWidth > expandedWidth &&
      sidebarToggle.getAttribute('aria-expanded') === 'false';
    sidebarToggle.click();

    await document.fonts.ready;
    const brand = document.querySelector('.sidebar-header img.brand');
    const brandOk = brand?.alt === 'Aether Ink' && await brand.decode().then(() => true, () => false) &&
      brand.getBoundingClientRect().width > 0;
    const area = document.getElementById('drawing-area');
    const bar = document.getElementById('writing-toolbar');
    const view = document.getElementById('view-toolbar');
    const grip = document.getElementById('toolbar-grip');
    const toggleTools = document.getElementById('toolbar-toggle');
    const pad = Number.parseFloat(getComputedStyle(area).getPropertyValue('--floating-inset'));
    const areaBox = area.getBoundingClientRect();
    const barStart = bar.getBoundingClientRect();
    const centered = Math.abs((barStart.left + barStart.right) / 2 - (areaBox.left + areaBox.right) / 2) < 2 &&
      Math.abs(barStart.top - areaBox.top - pad) < 2;
    const gripBox = grip.getBoundingClientRect();
    const drag = (end) => {
      const pointer = { bubbles: true, cancelable: true, pointerId: 22, pointerType: 'pen' };
      grip.dispatchEvent(new PointerEvent('pointerdown', {
        ...pointer, button: -1, buttons: 1, pressure: 0.5,
        clientX: gripBox.left + 8, clientY: gripBox.top + 8,
      }));
      window.dispatchEvent(new PointerEvent('pointermove', {
        ...pointer, clientX: areaBox.left - 50, clientY: areaBox.bottom + 50, buttons: 1,
      }));
      window.dispatchEvent(new PointerEvent(end, pointer));
    };
    drag('pointercancel');
    const cancelOk = bar.getBoundingClientRect().left === barStart.left;
    drag('pointerup');
    const barMoved = bar.getBoundingClientRect();
    const dragOk = Math.abs(barMoved.left - areaBox.left - pad) < 2 &&
      Math.abs(barMoved.bottom + pad - view.getBoundingClientRect().top) < 2;
    toggleTools.click();
    const collapsed = document.getElementById('toolbar-tools').hidden &&
      toggleTools.getAttribute('aria-expanded') === 'false';
    toggleTools.click();

    const row = document.querySelector('.doc-item.selected');
    const more = row.querySelector('.doc-more');
    const menu = row.querySelector('.doc-menu');
    more.click();
    const menuBox = menu.getBoundingClientRect();
    const buttonBox = more.getBoundingClientRect();
    const menuOk = menu.matches(':popover-open') && menuBox.top >= buttonBox.bottom &&
      Math.abs(menuBox.left - buttonBox.left) < 2;
    if (!menuOk) console.warn('SMOKE menú', JSON.stringify({
      menu: menuBox.toJSON(), trigger: buttonBox.toJSON(), anchor: getComputedStyle(menu).positionAnchor,
    }));
    menu.hidePopover();
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    const contextOk = menu.matches(':popover-open');
    menu.querySelector('[data-action="rename"]').click();
    const renameDialog = document.getElementById('rename-dialog');
    const renaming = renameDialog.open;
    document.getElementById('rename-name').value = 'Humo renombrado';
    renameDialog.querySelector('button[value="rename"]').click();
    await sleep(500);
    const renameOk = renaming && !renameDialog.open &&
      document.getElementById('doc-title').textContent === 'Humo renombrado' &&
      (await api.documents.list()).some((doc) => doc.id === target.id && doc.name === 'Humo renombrado');

    const zoomLevel = document.getElementById('zoom-level');
    const initialZoom = Number.parseInt(zoomLevel.textContent, 10);
    document.getElementById('zoom-in').click();
    const zoomOk = Math.abs(Number.parseInt(zoomLevel.textContent, 10) - initialZoom * 1.25) < 1.5;
    document.getElementById('zoom-reset').click();
    const resetOk = Number.parseInt(zoomLevel.textContent, 10) === initialZoom;
    const penButton = document.querySelector('[data-tool="pen"]');
    penButton.focus();
    penButton.dispatchEvent(new PointerEvent('click', { bubbles: true, pointerType: 'pen' }));
    const penFocusOk = document.activeElement === canvas.parentElement;
    const rect = canvas.getBoundingClientRect();
    const fire = (type, x, y) => canvas.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 7, pointerType: 'pen', isPrimary: true,
      pressure: 0.6, clientX: rect.left + x, clientY: rect.top + y, buttons: type === 'pointerup' ? 0 : 1,
    }));
    fire('pointerdown', 240, 120);
    for (let i = 1; i <= 6; i++) fire('pointermove', 240 + i * 12, 120 + i * 8);
    fire('pointerup', 312, 168);

    // Exercise a generic event target, concurrent pointers, unpressed hover, and barrel clicks.
    const surface = document.getElementById('surface');
    const surfaceRect = surface.getBoundingClientRect();
    const barBox = bar.getBoundingClientRect();
    const gapX = barBox.left + 2;
    const gapY = barBox.top + 2;
    const gapOk = surface.contains(document.elementFromPoint(gapX, gapY));
    const penControl = document.querySelector('[data-tool="pen"]').getBoundingClientRect();
    const buttonHit = !!document.elementFromPoint(penControl.left + 8, penControl.top + 8)
      ?.closest('[data-tool="pen"]');
    const rootFire = (type, x, y, overrides = {}) => document.body.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 9, pointerType: 'pen',
      clientX: surfaceRect.left + x, clientY: surfaceRect.top + y,
      pressure: 0.42, buttons: 1, ...overrides,
    }));
    rootFire('pointerdown', gapX - surfaceRect.left, gapY - surfaceRect.top, { button: -1 });
    rootFire('pointerdown', 60, 180, { pointerId: 10, pointerType: 'mouse' });
    rootFire('pointerup', 60, 180, { pointerId: 10, buttons: 0, pressure: 0 });
    rootFire('pointermove', 80, 60, { buttons: 0, pressure: 0 });
    rootFire('pointermove', 90, 70);
    rootFire('pointercancel', 120, 80, { pointerType: '', buttons: 0, pressure: 0 });
    rootFire('pointerdown', 60, 200, { button: 2, buttons: 2, pressure: 0 });
    rootFire('pointerup', 60, 200, { button: 2, buttons: 0, pressure: 0 });
    for (let x = 0; x < 100; x++) {
      rootFire('pointermove', 30 + x, 200, { buttons: 0, pressure: 0 });
    }
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const debug = document.querySelector('.input-debug-body')?.textContent ?? '';
    const debugOk = !${INPUT_DEBUG} || (debug.includes('pointerdown pen #9') &&
      debug.includes('pointercancel (sin tipo) #9') && debug.includes('trazo confirmado'));
    const pan = document.getElementById('pan');
    const ink = document.querySelector('.aether-canvas-static');
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const beforePan = ink.toDataURL();
    pan.click();
    const panActive = pan.getAttribute('aria-pressed') === 'true';
    fire('pointerdown', 230, 200);
    fire('pointermove', 265, 215);
    fire('pointerup', 265, 215);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const panMoved = beforePan !== ink.toDataURL();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true }));
    const penActive = penButton.getAttribute('aria-pressed') === 'true';
    surface.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true }));
    const handHeld = surface.classList.contains('pan-mode') && pan.getAttribute('aria-pressed') === 'true';
    surface.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', key: ' ', bubbles: true }));
    const handRestored = !surface.classList.contains('pan-mode') && penButton.getAttribute('aria-pressed') === 'true';
    // At narrow window sizes a Cornell line can cross this crop and rasterize differently.
    const pageGuide = document.getElementById('page-guide');
    pageGuide.value = 'free';
    pageGuide.dispatchEvent(new Event('change', { bubbles: true }));
    const deviceScale = ink.width / surface.clientWidth;
    const cropX = Math.floor(205 * deviceScale), cropY = Math.floor(80 * deviceScale);
    const comparisonCanvas = document.createElement('canvas');
    comparisonCanvas.width = Math.ceil(200 * deviceScale);
    comparisonCanvas.height = Math.ceil(145 * deviceScale);
    const comparisonCtx = comparisonCanvas.getContext('2d', { willReadFrequently: true });
    const frameImage = async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const { width, height } = comparisonCanvas;
      comparisonCtx.clearRect(0, 0, width, height);
      comparisonCtx.drawImage(ink, cropX, cropY, width, height, 0, 0, width, height);
      return comparisonCtx.getImageData(0, 0, width, height).data;
    };
    const samePixels = (a, b) => a.every((value, index) => value === b[index]);
    const pixelDifference = (a, b) => {
      let count = 0, max = 0;
      let left = comparisonCanvas.width, top = comparisonCanvas.height, right = 0, bottom = 0;
      for (let i = 0; i < a.length; i += 4) {
        let delta = 0;
        for (let channel = 0; channel < 4; channel++) {
          delta = Math.max(delta, Math.abs(a[i + channel] - b[i + channel]));
        }
        if (!delta) continue;
        count++;
        max = Math.max(max, delta);
        const x = (i / 4) % comparisonCanvas.width;
        const y = Math.floor(i / 4 / comparisonCanvas.width);
        left = Math.min(left, x); top = Math.min(top, y);
        right = Math.max(right, x); bottom = Math.max(bottom, y);
      }
      return { count, max, left, top, right, bottom };
    };
    const beforeMarker = await frameImage();
    document.querySelector('[data-tool="highlighter"]').click();
    // Isolate the overlapping ink from the long stroke drawn through the toolbar gap.
    fire('pointerdown', 230, 119);
    for (let x = 245; x <= 365; x += 15) fire('pointermove', x, 119 + (x - 230) * 0.55);
    fire('pointerup', 365, 193.25);
    const withMarker = await frameImage();
    document.querySelector('[data-tool="eraser"]').click();
    // A fast lift with no intermediate move still erases across the whole sweep.
    fire('pointerdown', 302, 105);
    fire('pointerup', 302, 210);
    const erasedRegion = await frameImage();
    const undo = document.getElementById('undo');
    const redo = document.getElementById('redo');
    undo.click();
    const restoredDiff = pixelDifference(await frameImage(), withMarker);
    const originalRestored = restoredDiff.count === 0;
    redo.click();
    const erasedDiff = pixelDifference(await frameImage(), erasedRegion);
    const fullRepaintMatches = erasedDiff.count === 0;
    if (!originalRestored || !fullRepaintMatches) console.warn('SMOKE píxeles', JSON.stringify({ restoredDiff, erasedDiff, deviceScale }));
    undo.click();
    undo.click();
    const damageOk = !samePixels(withMarker, beforeMarker) && !samePixels(erasedRegion, withMarker) &&
      originalRestored && fullRepaintMatches && samePixels(await frameImage(), beforeMarker);
    fire('pointerdown', 302, 105);
    fire('pointermove', 302, 210);
    const previewErasesInk = !samePixels(await frameImage(), beforeMarker);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
    await api.documents.flush(target.id);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    const escapeRestoredInk = samePixels(await frameImage(), beforeMarker);
    const toolbarOk = centered && cancelOk && dragOk && collapsed && gapOk && buttonHit;
    const uiOk = brandOk && sidebarOk && menuOk && contextOk && renameOk && zoomOk && resetOk && panActive && panMoved &&
      penActive && penFocusOk && handHeld && handRestored && toolbarOk && damageOk;
    const key = (code, text, ctrlKey = false, type = 'keydown') =>
      surface.dispatchEvent(new KeyboardEvent(type, { code, key: text, ctrlKey, bubbles: true, cancelable: true }));
    key('KeyV', 'v');
    const selectionButton = document.querySelector('[data-tool="selection"]');
    const vOk = selectionButton.getAttribute('aria-pressed') === 'true';
    key('KeyL', 'l');
    const lassoOk = document.getElementById('selection-lasso').getAttribute('aria-pressed') === 'true';
    key('KeyV', 'v');
    const mouse = (type, button) => canvas.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerType: 'mouse', pointerId: 12, button,
      buttons: type === 'pointerdown' ? 1 : 0, clientX: rect.left + 311, clientY: rect.top + 159,
    }));
    mouse('pointerdown', 0);
    mouse('pointerup', 0);
    mouse('contextmenu', 2);
    const selectionMenu = document.querySelector('.aether-selection-menu');
    const menuOkVector = selectionMenu?.textContent.includes('Eliminar') &&
      selectionMenu.textContent.includes('Convertir selección a Markdown');
    key('Escape', 'Escape');
    key('Space', ' ');
    fire('pointerdown', 285, 150);
    fire('pointermove', 310, 175);
    fire('pointerup', 310, 175);
    key('Space', ' ', false, 'keyup');
    const beforeDuplicate = await frameImage();
    key('KeyD', 'd', true);
    const duplicateOk = !samePixels(await frameImage(), beforeDuplicate);
    key('KeyZ', 'z', true);
    const vectorOk = vOk && lassoOk && menuOkVector && duplicateOk &&
      selectionButton.getAttribute('aria-pressed') === 'true' &&
      samePixels(await frameImage(), beforeDuplicate);
    await sleep(900);
    await api.documents.flush(target.id);
    const reopened = await api.documents.open(target.id);
    const pen = reopened.file.strokes[1];
    const penOk = pen?.hasPressure && pen.points.length === 2 &&
      pen.points.every((point) => Math.abs(point[2] - 0.42) < 0.001);
    const previewNotSaved = previewErasesInk && escapeRestoredInk && reopened.file.strokes[0]?.points.length === 7;

    document.getElementById('settings').click();
    const mode = document.getElementById('set-writing-mode');
    const smoothing = document.getElementById('set-writing-smoothing');
    const curve = document.getElementById('set-writing-pressure');
    const saveSettings = async (accept) => {
      document.getElementById('settings-save').click();
      for (let i = 0; i < 50; i++) {
        if (accept(await api.settings.get())) return true;
        await sleep(20);
      }
      return false;
    };
    smoothing.value = '0.4';
    curve.value = '1.3';
    const customSaved = await saveSettings(value => value.writingSmoothing === 0.4 && value.writingPressureCurve === 1.3);
    mode.value = 'classic';
    mode.dispatchEvent(new Event('change'));
    const classicSaved = smoothing.disabled && curve.disabled &&
      await saveSettings(value => value.writingMode === 'classic');
    document.getElementById('settings-reset-writing').click();
    const defaultsSaved = !smoothing.disabled && !curve.disabled && await saveSettings(value =>
      value.writingMode === 'precision' && value.writingSmoothing === 0 && value.writingPressureCurve === 1);
    document.getElementById('settings-dialog').close();
    const unchanged = await api.documents.open(target.id);
    const writingOk = customSaved && classicSaved && defaultsSaved && pen?.ink?.version === 1 &&
      JSON.stringify(unchanged.file.strokes) === JSON.stringify(reopened.file.strokes);

    const other = await api.documents.create('Humo vacío');
    const otherOpen = await api.documents.open(other.id);
    await api.documents.flush(other.id);

    const ocrStatus = await api.ocr.status();
    let ocr = { ok: false, length: 0, error: '' };
    try {
      const c = document.createElement('canvas');
      c.width = 640; c.height = 200;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 640, 200);
      ctx.fillStyle = '#000'; ctx.font = '48px sans-serif';
      ctx.fillText('x = 2 + 3', 40, 110);
      const pngBase64 = c.toDataURL('image/png').split(',')[1];
      const text = await api.ocr.run({ pngBase64, sourcePath: 'humo.md' });
      ocr = { ok: text.markdown.length > 0, length: text.markdown.length, error: '' };
    } catch (error) {
      ocr = { ok: false, length: 0, error: String(error) };
    }

    let exported = '';
    try {
      const res = await api.export.markdown({
        documentName: 'Humo export', markdown: ['# Prueba', '', 'Texto.'].join(String.fromCharCode(10)), assets: [],
        assetFolder: 'assets-humo', folder: await api.export.pickFolder(),
      });
      exported = res ? res.notePath : '';
    } catch (error) {
      exported = 'ERROR ' + String(error);
    }

    return {
      ok: reopened.file.strokes.length === 2 && otherOpen.file.strokes.length === 0 &&
        !!penOk && debugOk && uiOk && previewNotSaved && writingOk && vectorOk,
      penOk,
      debugOk,
      ui: { brandOk, sidebarOk, menuOk, contextOk, renameOk, zoomOk, resetOk, panActive, panMoved, penActive },
      interaction: { penFocusOk, handHeld, handRestored },
      rendering: { damageOk, originalRestored, fullRepaintMatches },
      persistence: { previewNotSaved, writingOk },
      vector: { vOk, lassoOk, menuOk: menuOkVector, duplicateOk, vectorOk },
      toolbar: { centered, cancelOk, dragOk, collapsed, gapOk, buttonHit },
      strokesDrawn: reopened.file.strokes.length,
      strokesOther: otherOpen.file.strokes.length,
      canvas: !!document.querySelector('.aether-canvas-static'),
      toolButtons: document.querySelectorAll('[data-tool]').length,
      ocrAvailable: ocrStatus.available,
      ocrModel: settings.ollamaModel,
      ocrOk: ocr.ok,
      ocrChars: ocr.length,
      ocrError: ocr.error,
      exported,
      library: info.libraryPath,
    };
  })()`);
  const ok = !!(result && result.ok && result.canvas && result.toolButtons > 0 && result.ocrOk);
  if (process.env.AETHER_SMOKE_SHOT) {
    const image = await window.webContents.capturePage();
    await writeFile(process.env.AETHER_SMOKE_SHOT, image.toPNG());
  }
  if (ok) await window.webContents.executeJavaScript("document.getElementById('toolbar-toggle').click()");
  console.log('SMOKE', JSON.stringify(result));
  flushed = true;
  app.exit(ok ? 0 : 1);
}

async function runReopenSmoke(window: BrowserWindow): Promise<void> {
  const result = await window.webContents.executeJavaScript(`(async () => {
    const api = window.aether;
    const docs = await api.documents.list();
    let withStrokes = 0;
    let empty = 0;
    let canvas = false;
    for (const doc of docs) {
      const opened = await api.documents.open(doc.id);
      if (opened.file.strokes.length > 0) withStrokes++;
      else empty++;
      canvas = canvas || !!document.querySelector('.aether-canvas-static');
    }
    await document.fonts.ready;
    // XWayland may deliver the final window size after the first ResizeObserver pass.
    const area = document.getElementById('drawing-area');
    const toolbar = document.getElementById('writing-toolbar');
    const view = document.getElementById('view-toolbar');
    const pad = Number.parseFloat(getComputedStyle(area).getPropertyValue('--floating-inset'));
    const tools = document.getElementById('toolbar-tools');
    let toolbarRestored = false;
    let leftGap, bottomGap;
    for (let frame = 0; frame < 20 && !toolbarRestored; frame++) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const writing = toolbar.getBoundingClientRect();
      leftGap = writing.left - area.getBoundingClientRect().left;
      bottomGap = view.getBoundingClientRect().top - writing.bottom;
      toolbarRestored = tools.hidden && Math.abs(leftGap - pad) < 2 && Math.abs(bottomGap - pad) < 2;
    }
    if (!toolbarRestored) console.warn('SMOKE barra restaurada', JSON.stringify({ hidden: tools.hidden, leftGap, bottomGap, pad }));
    return { docs: docs.length, withStrokes, empty, canvas, toolbarRestored };
  })()`);
  const ok = !!(result && result.docs >= 2 && result.withStrokes >= 1 && result.empty >= 1 &&
    result.canvas && result.toolbarRestored);
  console.log('SMOKE-REOPEN', JSON.stringify(result));
  flushed = true;
  app.exit(ok ? 0 : 1);
}

if (singleInstance) app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});

if (singleInstance) app.whenReady().then(async () => {
  await bootstrap();
  if (SMOKE && win) {
    win.show();
    const smoke = process.env.AETHER_SMOKE_REOPEN === '1'
      ? runReopenSmoke(win)
      : runSmoke(win);
    void smoke.catch((error) => {
      console.error('SMOKE FAIL', error);
      flushed = true;
      app.exit(1);
    });
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' || SMOKE) app.quit();
});

app.on('before-quit', (event) => {
  if (flushed || !store) return;
  event.preventDefault();
  void (async () => {
    await closeSession().catch(() => {});
    await store.flushAll().catch(() => {});
    flushed = true;
    app.quit();
  })();
});

process.on('unhandledRejection', (error) => {
  console.error('[aether-ink] promesa rechazada sin manejar', error);
});
