import { App, Plugin, TFile, FuzzySuggestModal, Notice, MarkdownView, View } from 'obsidian';
import type { PluginSettings } from '../domain/entities';
import type { IDrawingRepository } from '../domain/ports';
import { CreateDrawingUseCase } from '../application/use-cases/create-drawing';
import { FILE_EXTENSION, VIEW_TYPE } from './blackboard-view';
import { mountBlackboardEmbed, releaseDetachedEmbeds } from './embed';
import type { SurfaceManager } from './surface-manager';
import type { ToolManager } from '../domain/tool-manager';
import type { DocumentStore } from '../application/document-store';
import { performanceDiagnostics } from '../application/performance-diagnostics';
// Aliased locally: esbuild's minified-identifier frequency analysis reads type-name
// characters, and the capital V in CanvasViewLike perturbs the release bundle's mangling.
import type { CanvasViewLike as CanvasHostLike } from '../types/obsidian-internals';

const refreshCanvas = new WeakMap<App, () => void>();

/**
 * The insert-drawing commands target a Markdown/Canvas host that can receive an embed. When the
 * standalone Blackboard view is active there is no such host, so the commands show a notice and
 * stop instead of creating a stray file and navigating away.
 */
function isBlackboardViewActive(app: App): boolean {
  return app.workspace?.getActiveViewOfType(View)?.getViewType?.() === VIEW_TYPE;
}

/**
 * Embed a `.blackboard` drawing into the active host, host-aware:
 * - Markdown view: insert a `![[name]]` embed at the cursor.
 * - Canvas: append to a selected text node, else create a file node at viewport center.
 * - Neither (no Markdown view is active and the most recent leaf is not a Canvas): open the
 *   drawing in a leaf so the user always sees a result.
 *
 * `name` is the wikilink target used by the Markdown/Canvas-text paths; `file` is the resolved
 * `TFile` needed by the Canvas-node and open-in-leaf paths (may be null when only a Markdown
 * insert is required, e.g. a freshly created drawing whose TFile is not yet resolved).
 */
export async function embedDrawingIntoHost(
  app: App,
  name: string,
  file: TFile | null,
): Promise<void> {
  const activeView = app.workspace.getActiveViewOfType(MarkdownView);
  if (activeView) {
    const editor = activeView.editor;
    const cursor = editor.getCursor();
    editor.replaceRange(`![[${name}]]\n`, cursor);
    return;
  }

  const leaf = app.workspace.getMostRecentLeaf();
  const view = leaf?.view as CanvasHostLike | undefined;
  if (view?.canvas) {
    const selectedNodes = Array.from(view.canvas.selection || []);
    const textNode = selectedNodes.find((n) => n.text !== undefined);
    if (textNode) {
      const currentText = textNode.text || '';
      textNode.setText(currentText + (currentText ? '\n' : '') + `![[${name}]]`);
      view.canvas.requestSave();
    } else if (file instanceof TFile) {
      const vp = view.canvas.getViewportBBox?.();
      view.canvas.createFileNode({
        pos: {
          x: vp ? (vp.minX + vp.maxX) / 2 - 200 : 0,
          y: vp ? (vp.minY + vp.maxY) / 2 - 150 : 0,
        },
        size: { width: 400, height: 300 },
        file,
      });
      refreshCanvas.get(app)?.();
    }
    return;
  }

  // No Markdown or Canvas host: open the drawing so the user always sees a result instead of
  // a silent, invisible operation.
  if (file instanceof TFile) await app.workspace.getLeaf(false).openFile(file);
}

export async function insertDrawingAtCursor(app: App, settings: PluginSettings, createDrawing: CreateDrawingUseCase): Promise<void> {
  if (isBlackboardViewActive(app)) {
    new Notice('Open a Markdown or canvas note to insert a drawing.');
    return;
  }
  const path = await createDrawing.execute(settings, 'fixed');
  const name = path.split('/').pop() || path;
  const created = app.vault.getAbstractFileByPath(path);
  await embedDrawingIntoHost(app, name, created instanceof TFile ? created : null);
}

/** Suggester listing every `.blackboard` file in the vault; selecting one runs `onChoose`. */
export class BlackboardFileSuggestModal extends FuzzySuggestModal<TFile> {
  constructor(app: App, private onChoose: (file: TFile) => void) {
    super(app);
    this.setPlaceholder('Select a drawing to insert');
  }
  getItems(): TFile[] {
    return this.app.vault.getFiles().filter((f) => f.extension === FILE_EXTENSION);
  }
  getItemText(file: TFile): string {
    return file.path;
  }
  onChooseItem(file: TFile): void {
    this.onChoose(file);
  }
}

/** Open the file picker and embed the chosen existing drawing into the active host. */
export function insertExistingDrawing(app: App): void {
  if (isBlackboardViewActive(app)) {
    new Notice('Open a Markdown or canvas note to insert a drawing.');
    return;
  }
  new BlackboardFileSuggestModal(app, (file) => {
    void embedDrawingIntoHost(app, file.name, file);
  }).open();
}

// Nodes waiting to mount, drained a couple per animation frame: a pan or zoom can bring a whole
// row of drawings into view at once, and mounting them all in one frame (bitmap allocation,
// parse, first render) stalls the Canvas for 100+ ms. Spread out, each frame stays short and
// every node is still drawable within a few frames of appearing.
const MOUNTS_PER_FRAME = 2;

function patchCanvasFileNodes(view: CanvasHostLike, enqueue: (el: HTMLElement, mount: () => void) => void,
  mountDrawing: (el: HTMLElement, path: string) => void): void {
  const started = performanceDiagnostics.begin();
  performanceDiagnostics.count('canvas.patch.calls');
  if (!view?.canvas) return;
  releaseDetachedEmbeds();

  let queued = 0;
  for (const node of view.canvas.nodes.values()) {
    performanceDiagnostics.count('canvas.nodes.scanned');
    if (!node.file || node.file.extension !== FILE_EXTENSION) continue;
    const contentEl = node.contentEl;
    if (!contentEl || contentEl.dataset.bbMounted === 'true') continue;
    // Only mount into content Obsidian has actually attached: off-screen and zoomed-out nodes
    // keep a detached contentEl (a placeholder is shown), and a drawing engine there would hold
    // full-size bitmaps and listeners for a node nobody can see.
    if (!contentEl.isConnected) continue;

    const hasPreview = contentEl.querySelector('.blackboard-preview-img') || contentEl.querySelector('.blackboard-placeholder');
    if (hasPreview) continue;

    // A Canvas file node can also be rendered by Obsidian's registered embedded
    // BlackboardView in the same content host. A live drawing surface (either an embed
    // engine or the embedded view) shows a `.blackboard-static` canvas. If one is already
    // present, skip: mounting a second engine would paint the in-progress stroke twice.
    if (contentEl.querySelector('.blackboard-static')) continue;

    const path = node.file.path;
    enqueue(contentEl, () => {
      if (node.contentEl === contentEl && node.file?.path === path) mountDrawing(contentEl, path);
    });
    queued++;
    // No automatic content-driven node sizing: a drawing must only ever resize when
    // the user resizes the node. Growing the node to match strokes made the node creep
    // larger as you drew near an edge.
  }
  if (queued > 0) performanceDiagnostics.count('canvas.nodes.queued', queued);
  performanceDiagnostics.end('canvas.patch.duration', started);
}

export function patchCanvas(app: App, plugin: Plugin, settings: PluginSettings, repo: IDrawingRepository, createDrawing: CreateDrawingUseCase, surfaceManager?: SurfaceManager, toolManager?: ToolManager, store?: DocumentStore): void {
  const mountQueue = new Map<HTMLElement, () => void>();
  const frames = new Map<Window, number>();
  const owner = (el: HTMLElement) => el.ownerDocument.defaultView ?? window;
  const schedule = (win: Window) => {
    if (frames.has(win)) return;
    frames.set(win, win.requestAnimationFrame(() => {
      frames.delete(win);
      performanceDiagnostics.count('canvas.mountQueue.drains');
      let mounted = 0;
      for (const [el, mount] of mountQueue) {
        if (owner(el) !== win) continue;
        mountQueue.delete(el);
        if (!el.isConnected || el.checkVisibility?.() === false ||
            el.dataset.bbMounted === 'true' || el.querySelector('.blackboard-static')) continue;
        mount();
        if (++mounted >= MOUNTS_PER_FRAME) break;
      }
      performanceDiagnostics.gauge('canvas.mountQueue.size', mountQueue.size);
      for (const el of mountQueue.keys()) {
        if (owner(el) === win) { schedule(win); break; }
      }
    }));
  };
  const enqueue = (el: HTMLElement, mount: () => void) => {
    mountQueue.set(el, mount);
    performanceDiagnostics.gauge('canvas.mountQueue.size', mountQueue.size);
    schedule(owner(el));
  };
  const clearQueue = (win?: Window) => {
    for (const [ownerWindow, id] of frames) {
      if (win && win !== ownerWindow) continue;
      ownerWindow.cancelAnimationFrame(id);
      frames.delete(ownerWindow);
    }
    for (const el of mountQueue.keys()) {
      if (!win || owner(el) === win) mountQueue.delete(el);
    }
    performanceDiagnostics.gauge('canvas.mountQueue.size', mountQueue.size);
  };
  let observed: HTMLElement | null = null;
  const observer = new MutationObserver(() => {
    performanceDiagnostics.count('canvas.mutations');
    refresh();
  });
  function refresh(): void {
    const view = app.workspace.getMostRecentLeaf()?.view as CanvasHostLike | undefined;
    const host = view?.canvas ? view.contentEl ?? null : null;
    if (host !== observed) {
      observer.disconnect();
      observed = host;
      if (host) observer.observe(host, { childList: true, subtree: true });
    }
    if (!view?.canvas) return;
    // The card-menu pencil button was removed: the floating toolbar's new/insert
    // buttons are the only on-screen entry points. Older versions added
    // #blackboard-add-drawing here, so remove any survivor and reloads heal the menu.
    view.canvas.cardMenuEl?.querySelector('#blackboard-add-drawing')?.remove();
    patchCanvasFileNodes(view, enqueue, (el, path) => {
      void mountBlackboardEmbed(repo, el, path, settings, surfaceManager, toolManager, store);
    });
  }
  refreshCanvas.set(app, refresh);
  plugin.registerEvent(app.workspace.on('layout-change', () => {
    performanceDiagnostics.count('workspace.layout-change.canvas');
    refresh();
  }));
  plugin.registerEvent(app.workspace.on('window-close', (_window, win) => {
    clearQueue(win);
    if (observed && owner(observed) === win) {
      observer.disconnect();
      observed = null;
    }
  }));

  // Tab switches fire this event once per pane change. Without coalescing, switching five tabs
  // left five pending 200 ms passes, each releasing embeds and walking every Canvas node: a
  // burst of redundant work right when the UI must stay responsive. Keep only the newest.
  let leafChangeTimer: number | null = null;
  plugin.registerEvent(app.workspace.on('active-leaf-change', () => {
    performanceDiagnostics.count('workspace.active-leaf-change.canvas');
    if (leafChangeTimer !== null) window.clearTimeout(leafChangeTimer);
    leafChangeTimer = window.setTimeout(() => {
      leafChangeTimer = null;
      performanceDiagnostics.gauge('canvas.leafChangeTimers.pending', 0);
      refresh();
    }, 200);
    performanceDiagnostics.gauge('canvas.leafChangeTimers.pending', 1);
  }));
  const initialTimer = window.setTimeout(refresh, 500);
  plugin.register(() => {
    if (leafChangeTimer !== null) window.clearTimeout(leafChangeTimer);
    leafChangeTimer = null;
    window.clearTimeout(initialTimer);
    observer.disconnect();
    clearQueue();
    if (refreshCanvas.get(app) === refresh) refreshCanvas.delete(app);
  });
}
