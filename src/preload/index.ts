import { contextBridge, ipcRenderer } from 'electron';
import type { AetherApi, SaveStateEvent } from '../shared/api';
import type { BlackboardFile } from '../core/entities';

function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T): void => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => { ipcRenderer.removeListener(channel, listener); };
}

/** The only bridge between the sandboxed renderer and the main process. */
const api: AetherApi = {
  app: {
    info: () => ipcRenderer.invoke('app:info'),
  },
  documents: {
    list: () => ipcRenderer.invoke('documents:list'),
    create: (name, folderId) => ipcRenderer.invoke('documents:create', name, folderId),
    open: (id: string) => ipcRenderer.invoke('documents:open', id),
    save: (id: string, token: string, json: string) =>
      ipcRenderer.invoke('documents:save', id, token, json),
    flush: (id: string) => ipcRenderer.invoke('documents:flush', id),
    import: () => ipcRenderer.invoke('documents:import'),
    rename: (id: string, name: string) => ipcRenderer.invoke('documents:rename', id, name),
    moveToTrash: (id: string) => ipcRenderer.invoke('documents:moveToTrash', id),
    reveal: (id: string) => ipcRenderer.invoke('documents:reveal', id),
    confirmRecovery: (id: string, token: string) =>
      ipcRenderer.invoke('documents:confirmRecovery', id, token),
    readyToEdit: () => ipcRenderer.invoke('documents:readyToEdit'),
    closeWindow: (saved) => ipcRenderer.invoke('documents:closeWindow', saved),
    onCloseRequest: (callback) => subscribe('documents:close-request', callback),
    onSaveState: (callback: (event: SaveStateEvent) => void) =>
      subscribe('documents:save-state', callback),
    onExternalChange: (callback: (payload: { id: string; file: BlackboardFile }) => void) =>
      subscribe('documents:external-change', callback),
  },
  library: {
    tree: () => ipcRenderer.invoke('library:tree'),
    place: (id, target, placement) => ipcRenderer.invoke('library:place', id, target, placement),
    createFolder: (name, parentId) => ipcRenderer.invoke('library:createFolder', name, parentId),
    renameFolder: (id, name) => ipcRenderer.invoke('library:renameFolder', id, name),
    moveFolder: (id, parentId) => ipcRenderer.invoke('library:moveFolder', id, parentId),
    deleteFolder: (id) => ipcRenderer.invoke('library:deleteFolder', id),
    move: (id, kind, folderId) => ipcRenderer.invoke('library:move', id, kind, folderId),
    createNotebook: (name, folderId) => ipcRenderer.invoke('library:createNotebook', name, folderId),
    renameNotebook: (id, name) => ipcRenderer.invoke('library:renameNotebook', id, name),
    moveNotebookToTrash: (id) => ipcRenderer.invoke('library:moveNotebookToTrash', id),
  },
  notebooks: {
    open: (id) => ipcRenderer.invoke('notebooks:open', id),
    openPage: (notebookId, pageId) => ipcRenderer.invoke('notebooks:openPage', notebookId, pageId),
    pageFile: (notebookId, pageId) => ipcRenderer.invoke('notebooks:pageFile', notebookId, pageId),
    snapshot: (notebookId) => ipcRenderer.invoke('notebooks:snapshot', notebookId),
    deletedPages: (notebookId) => ipcRenderer.invoke('notebooks:deletedPages', notebookId),
    addPage: (notebookId, afterPageId, name, pageGuide) =>
      ipcRenderer.invoke('notebooks:addPage', notebookId, afterPageId, name, pageGuide),
    duplicatePage: (notebookId, pageId) => ipcRenderer.invoke('notebooks:duplicatePage', notebookId, pageId),
    renamePage: (notebookId, pageId, name) =>
      ipcRenderer.invoke('notebooks:renamePage', notebookId, pageId, name),
    reorderPages: (notebookId, orderedIds) =>
      ipcRenderer.invoke('notebooks:reorderPages', notebookId, orderedIds),
    deletePage: (notebookId, pageId) => ipcRenderer.invoke('notebooks:deletePage', notebookId, pageId),
    restorePage: (notebookId, pageId) => ipcRenderer.invoke('notebooks:restorePage', notebookId, pageId),
    movePage: (fromNotebook, pageId, toNotebook, afterPageId) =>
      ipcRenderer.invoke('notebooks:movePage', fromNotebook, pageId, toNotebook, afterPageId),
    copyPage: (fromNotebook, pageId, toNotebook, afterPageId) =>
      ipcRenderer.invoke('notebooks:copyPage', fromNotebook, pageId, toNotebook, afterPageId),
    importBoard: (notebookId, boardId, afterPageId) =>
      ipcRenderer.invoke('notebooks:importBoard', notebookId, boardId, afterPageId),
    convertBoard: (notebookId, boardId, afterPageId) =>
      ipcRenderer.invoke('notebooks:convertBoard', notebookId, boardId, afterPageId),
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    update: (patch) => ipcRenderer.invoke('settings:update', patch),
  },
  ocr: {
    status: () => ipcRenderer.invoke('ocr:status'),
    run: (request) => ipcRenderer.invoke('ocr:run', request),
    cancel: (requestId) => ipcRenderer.invoke('ocr:cancel', requestId),
    releaseProfile: (profile) => ipcRenderer.invoke('ocr:releaseProfile', profile),
  },
  export: {
    pickFolder: () => ipcRenderer.invoke('export:pickFolder'),
    markdown: (request) => ipcRenderer.invoke('export:markdown', request),
    bundle: (request) => ipcRenderer.invoke('export:bundle', request),
    vector: (name, json, folder) => ipcRenderer.invoke('export:vector', name, json, folder),
    openFolder: (folder) => ipcRenderer.invoke('export:openFolder', folder),
  },
};

contextBridge.exposeInMainWorld('aether', api);
