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
    create: (name: string) => ipcRenderer.invoke('documents:create', name),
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
    onSaveState: (callback: (event: SaveStateEvent) => void) =>
      subscribe('documents:save-state', callback),
    onExternalChange: (callback: (payload: { id: string; file: BlackboardFile }) => void) =>
      subscribe('documents:external-change', callback),
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    update: (patch) => ipcRenderer.invoke('settings:update', patch),
  },
  ocr: {
    status: () => ipcRenderer.invoke('ocr:status'),
    run: (request) => ipcRenderer.invoke('ocr:run', request),
    cancel: (requestId) => ipcRenderer.invoke('ocr:cancel', requestId),
  },
  export: {
    pickFolder: () => ipcRenderer.invoke('export:pickFolder'),
    markdown: (request) => ipcRenderer.invoke('export:markdown', request),
  },
};

contextBridge.exposeInMainWorld('aether', api);
