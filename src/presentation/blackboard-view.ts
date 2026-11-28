import { Notice, Scope, TextFileView, WorkspaceLeaf } from 'obsidian';
import type { KeymapEventHandler } from 'obsidian';
import type { BlackboardFile, PluginSettings, Stroke } from '../domain/entities';
import { FILE_EXTENSION } from '../domain/entities';
import { serialize, deserialize } from '../application/file-format';
import { DrawingEngine } from '../infrastructure/canvas-renderer';
import type { ToolManager } from '../domain/tool-manager';
import type { IDrawingRepository } from '../domain/ports';
import type { DocumentStore, SharedDocumentHandle } from '../application/document-store';
import { eraseStrokesAlongSegment } from '../application/eraser-service';
import { inputDebugEnabled, inputDebugLog } from '../dev/input-debug';

// Replaced by esbuild `define` (true in dev builds, false in production, where the
// branch and the src/dev module behind it are eliminated from the bundle).
declare const __DEV_BUILD__: boolean;
import type { SurfaceManager } from './surface-manager';
import { engineSurface, type DrawingSurface } from './drawing-surface';
import { ScrubbyZoom } from './scrubby-zoom';
import { SelectionController } from './selection-controller';
import { notifyReadonlyDocument } from './recovery-notice';
import { performanceDiagnostics } from '../application/performance-diagnostics';

export interface ConversionHistoryControls {
  undo(): void;
  redo(): void;
}

function dbgTarget(t: EventTarget | null): string {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return '?';
  const cls = typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/)[0] : '';
  return el.tagName.toLowerCase() + cls;
}


export const VIEW_TYPE = 'blackboard-view';

/** Screen-px margin kept around the drawing when the standalone view fits it to the pane. */
const STANDALONE_FIT_MARGIN = 16;
export { FILE_EXTENSION };
let liveBlackboardDocumentListeners = 0;

function sameStrokeData(a: readonly Stroke[], b: readonly Stroke[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i], right = b[i];
    if (
      left.id !== right.id ||
      left.tool !== right.tool ||
      left.color !== right.color ||
      left.size !== right.size ||
      left.opacity !== right.opacity ||
      left.hasPressure !== right.hasPressure ||
      left.timestamp !== right.timestamp ||
      left.groupId !== right.groupId ||
      left.points.length !== right.points.length
    ) return false;
    for (let p = 0; p < left.points.length; p++) {
      const lp = left.points[p], rp = right.points[p];
      if (lp[0] !== rp[0] || lp[1] !== rp[1] || lp[2] !== rp[2]) return false;
    }
  }
  return true;
}

// Tracked document/observer teardown callbacks. Handlers are registered with concrete event
// types (PointerEvent, KeyboardEvent) and observer entries are called with null. Method syntax
// keeps the parameter bivariant so both stay assignable.
type DocListenerFn = { fn(e: Event | null): void }['fn'];

export class BlackboardView extends TextFileView {
  private engine: DrawingEngine | null = null;
  private drawingContainer: HTMLElement | null = null;
  private settings: PluginSettings;
  private surfaceManager: SurfaceManager | null;
  private toolManager: ToolManager | undefined;
  private store: DocumentStore | null;
  private repo: IDrawingRepository | null;
  // The view's shared-document handle when the store is active. When set, the STORE is the
  // single writer for this path: mutations commit through it (never Obsidian requestSave),
  // and getViewData mirrors the same serialized content so any incidental Obsidian write is
  // byte-identical and suppressed by the store's own-write guard (no save->modify->reload loop).
  private handle: SharedDocumentHandle | null = null;
  /** Path the handle is bound to. A view can be reused for another file in the same leaf. */
  private attachedPath: string | null = null;
  private attaching: boolean = false;
  /** The on-disk copy is unreadable (or recovered): never write over it without confirmation. */
  private documentReadonly: boolean = false;
  private readonlyNotified: boolean = false;
  // True once the engine has been populated with this file's strokes and represents the live
  // user state. Obsidian's TextFileView lifecycle can call clear() (which empties the engine)
  // during teardown/reuse/mobile-suspend and then getViewData() to persist; rebuilding from
  // the emptied engine would serialize a BLANK file and overwrite a real drawing (the iPad
  // lock-screen data loss). While this is false, getViewData() returns the last loaded bytes
  // instead of the empty engine, so a transient clear() can never blank the file on disk.
  private contentLoaded: boolean = false;
  private surface: DrawingSurface | null = null;
  private isEmbedded: boolean = false;
  private docListeners: Array<{ type: string; fn: DocListenerFn; capture: boolean }> = [];
  /** Document the pointer/key listeners were attached to. Stored so a popout view removes
   * them from its own document and not from the main one. */
  private listenerDoc: Document | null = null;
  private strokeActive: boolean = false;
  // Standalone view only: the surface fills the pane and is an infinite pan + zoom canvas
  // over the engine's view transform. On open and on resize the drawing is fitted into the
  // pane. Once the user has drawn, panned or zoomed (`userInteracted`), the view stays where
  // they put it and a resize only resizes the backing store.
  private userInteracted: boolean = false;
  private resizeObserver: ResizeObserver | null = null;
  private lastStandaloneSize: { width: number; height: number } | null = null;
  // Active finger (touch) pointers for standalone pan/pinch navigation, keyed by pointerId.
  // A single finger pans; two fingers pinch-zoom about the midpoint. Pen/mouse never enter
  // this map (they draw). Fingers are also kept out while a pen stroke is active (palm
  // rejection), and a stroke is not begun while this map is non-empty (finger gesture wins).
  private navPointers: Map<number, { x: number; y: number }> = new Map();
  private pinchPrev: { dist: number; x: number; y: number } | null = null;
  // Desktop space+drag pan state.
  private spaceDown: boolean = false;
  private spacePanActive: boolean = false;
  private spacePanPrev: { x: number; y: number } | null = null;
  // Eraser drag batch: the stroke list before the drag (one undo step per drag) and the
  // previous pointer position in drawing space (so the rubber sweeps a segment, not dots).
  private eraseBefore: Stroke[] | null = null;
  private eraseLast: { x: number; y: number } | null = null;
  // Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z handlers registered on the view's keymap scope.
  private keyHandlers: KeymapEventHandler[] = [];
  // The keyboard event already handled by either the scope or the document fallback, so the
  // two paths can never undo twice for one keypress.
  private handledKeyEvent: KeyboardEvent | null = null;
  private scrubbyZoom: ScrubbyZoom | null = null;
  private selectionController: SelectionController | null = null;
  private diagnosticListenerCount = 0;

  constructor(
    leaf: WorkspaceLeaf,
    settings: PluginSettings,
    surfaceManager?: SurfaceManager,
    toolManager?: ToolManager,
    store?: DocumentStore,
    repo?: IDrawingRepository,
    private conversionHistory?: ConversionHistoryControls,
  ) {
    super(leaf);
    this.settings = settings;
    this.surfaceManager = surfaceManager ?? null;
    this.toolManager = toolManager;
    this.store = store ?? null;
    this.repo = repo ?? null;
  }

  getViewType(): string {
    return VIEW_TYPE;
  }

  getDisplayText(): string {
    return this.file?.basename ?? 'Drawing';
  }

  getIcon(): string {
    return 'pencil';
  }

  private editing: boolean = false;
  private fileData: string = '';

  async onOpen(): Promise<void> {
    const container = this.contentEl;
    container.empty();
    container.addClass('blackboard-view-container');

    this.isEmbedded = this.detectEmbedded();
    this.registerHistoryHotkeys();
    this.enterEditMode();
  }

  private enterEditMode(): void {
    if (this.editing) return;
    this.editing = true;

    const container = this.contentEl;

    if (this.isEmbedded) {
      this.hideCanvasBlocker();
    }

    // The embedded (Canvas node) view fills its host with an absolute, overflow-hidden
    // surface. The standalone view sizes its surface to the pane itself and pans and zooms
    // instead, so it must NOT use the embedded (absolute, clipped) class.
    const containerCls = this.isEmbedded
      ? 'blackboard-drawing-container blackboard-embedded-drawing'
      : 'blackboard-drawing-container blackboard-standalone-drawing';
    this.drawingContainer = container.createDiv({ cls: containerCls });
    this.drawingContainer.style.touchAction = this.isEmbedded ? 'pan-x pan-y' : 'none';
    // Board background (issue #13): paint the surface in the chosen board colour.
    this.drawingContainer.style.backgroundColor = this.settings.boardBackground;

    this.drawingContainer.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch') {
        e.preventDefault();
      }
    });

    // iPadOS Scribble swallows Apple Pencil pointer events that look like handwriting and
    // drops whole strokes. A non-passive touchstart/touchmove preventDefault on the drawing
    // surface stops it (the Pencil draws through pointer events, which still fire).
    const blockScribble = (e: TouchEvent) => { e.preventDefault(); };
    this.drawingContainer.addEventListener('touchstart', blockScribble, { passive: false });
    this.drawingContainer.addEventListener('touchmove', blockScribble, { passive: false });

    // Standalone full-page view: extend the same guard to contentEl, so a Pencil anywhere in
    // the pane is covered and not only over the drawing container. The listeners are removed
    // on close because Obsidian reuses the view's contentEl. (The embedded view skips this so
    // its host stays scrollable.) This can only be checked on a real iPad.
    if (!this.isEmbedded) {
      const contentEl = container;
      contentEl.addEventListener('touchstart', blockScribble, { passive: false });
      contentEl.addEventListener('touchmove', blockScribble, { passive: false });
      this.docListeners.push({
        type: '__observer__',
        fn: () => {
          contentEl.removeEventListener('touchstart', blockScribble);
          contentEl.removeEventListener('touchmove', blockScribble);
        },
        capture: false,
      });
    }

    // Read the saved size and strokes before building the engine.
    let fileWidth = 800;
    let fileHeight = 600;
    let fileStrokes: Stroke[] = [];
    let fileGuide: BlackboardFile['pageGuide'];
    if (this.fileData) {
      try {
        const result = deserialize(this.fileData);
        fileWidth = result.file.width;
        fileHeight = result.file.height;
        fileStrokes = result.file.strokes;
        fileGuide = result.file.pageGuide;
        if (result.readonly) this.documentReadonly = true;
      } catch {
        // Unparseable data falls back to the 800x600 empty-drawing defaults above.
        this.documentReadonly = true;
      }
    }

    // Share the plugin's single ToolManager so the tool, colour and size are the same on every
    // surface. The manager is seeded once at startup and NOT on mount, so opening a file never
    // resets the tool the user picked.
    this.engine = new DrawingEngine(this.drawingContainer, fileWidth, fileHeight, this.toolManager);

    if (fileStrokes.length > 0) {
      this.engine.loadStrokes(fileStrokes);
    }
    this.engine.setPageGuide?.(fileGuide);
    // The engine mirrors this.fileData only when the file actually reached us. Obsidian can
    // call onOpen before setViewData, and a read failure can look like an empty string: in
    // both cases rebuilding from the engine would serialize a blank drawing over a real one.
    const notLoaded = this.fileData === '' && (this.file?.stat?.size ?? 0) > 0;
    this.contentLoaded = !notLoaded && !this.documentReadonly;

    if (this.isEmbedded) {
      this.drawingContainer.style.width = fileWidth + 'px';
      this.drawingContainer.style.height = fileHeight + 'px';
    } else {
      // Standalone: an infinite pan + zoom canvas. The surface fills the pane and navigation
      // is the view transform, NOT document scroll, so the pane itself never scrolls (a
      // scrolled pane shifts the surface under the pointer).
      container.setCssStyles({ position: 'relative' });
      container.addClass('blackboard-standalone-host');
      this.layoutStandalone();
      this.resizeObserver = new ResizeObserver(() => this.layoutStandalone());
      this.resizeObserver.observe(container);
    }

    this.engine.staticDirty = true;
    this.engine.render();

    this.selectionController = new SelectionController(
      this.drawingContainer.ownerDocument,
      this.drawingContainer,
      this.engine,
      {
        isActive: () => this.engine?.toolManager.activeTool === 'selection' &&
          this.activeSurfaceForDocument() === this.surface,
        isSurfaceActive: () => this.isEmbedded && !!this.surfaceManager &&
          this.activeSurfaceForDocument() === this.surface,
        activate: () => {
          if (this.surface) this.surfaceManager?.setActive(this.surface);
        },
        commit: () => {
          this.persist();
          this.surfaceManager?.refresh();
        },
        undo: () => this.surface?.undo(),
        redo: () => this.surface?.redo(),
        convertSelection: () => {
          if (this.surface) this.surfaceManager?.requestSelectionConversion(this.surface);
        },
        selectionChanged: () => this.surfaceManager?.refresh(),
      },
    );
    this.surface = engineSurface(this.engine, () => this.persist(), this.isEmbedded ? undefined : {
      zoomIn: () => {
        this.userInteracted = true;
        this.engine?.zoomBy(1.25);
      },
      zoomOut: () => {
        this.userInteracted = true;
        this.engine?.zoomBy(0.8);
      },
      resetView: () => {
        this.userInteracted = false;
        this.engine?.refitToContent(0, STANDALONE_FIT_MARGIN, 1);
      },
    }, (tool) => {
      if (tool !== 'selection') this.selectionController?.clearSelection();
    }, () => this.selectionController?.refreshAfterHistory(), {
      canGroupSelection: () => this.selectionController?.canGroupSelected() ?? false,
      canUngroupSelection: () => this.selectionController?.canUngroupSelected() ?? false,
      hasSelection: () => this.selectionController?.hasSelection() ?? false,
      groupSelection: () => this.selectionController?.groupSelected() ?? false,
      ungroupSelection: () => this.selectionController?.ungroupSelected() ?? false,
    });
    this.surfaceManager?.register(this.surface, this.drawingContainer, {
      getSourcePath: () => this.file?.path ?? '',
      getFile: () => this.buildFile(),
      getSelectionFile: () => this.buildSelectionFile(),
    });
    this.surfaceManager?.setActive(this.surface);

    this.scrubbyZoom = new ScrubbyZoom(
      this.drawingContainer.ownerDocument,
      this.drawingContainer,
      this.engine,
      () => this.surfaceManager?.surfaceForDocument(this.drawingContainer!.ownerDocument)?.surface === this.surface,
      () => {
        this.userInteracted = true;
        if (this.surface) this.surfaceManager?.setActive(this.surface);
      },
    );
    this.setupDocumentListeners();
    this.diagnosticListenerCount = this.docListeners
      .filter((listener) => listener.type !== '__observer__').length;
    liveBlackboardDocumentListeners += this.diagnosticListenerCount;
    performanceDiagnostics.gauge(
      'listeners.blackboardDocument',
      liveBlackboardDocumentListeners,
    );

    // Join the shared document so edits in embeds and Canvas nodes reach this view and this
    // view's edits reach them. Not awaited: the engine already renders from the file data and
    // reloads the canonical strokes once the handle arrives.
    void this.attachToStore();
  }

  /**
   * Attach this view to the path's shared document. After that the store is the only writer
   * (`persist()` commits, never `requestSave`), and a commit from another view reloads the
   * canonical strokes here WITHOUT re-fitting (the user's pan and zoom stay put). Safe to call
   * more than once and safe if the view closes while it waits.
   */
  private async attachToStore(): Promise<void> {
    if (!this.store || !this.repo || !this.file || this.handle || this.attaching || !this.engine) return;
    const path = this.file.path;
    this.attaching = true;
    try {
      const handle = await this.store.acquire(path, this.repo);
      // Obsidian reuses a leaf's view for another file in the same tab. The handle is bound to
      // a document entry, so attaching the wrong one would write this file's strokes into the
      // previous document. Verify the path after the await and re-attach to the real one.
      if (!this.engine || this.file?.path !== path) {
        handle.release();
        this.attaching = false;
        if (this.engine) void this.attachToStore();
        return;
      }
      this.handle = handle;
      this.attachedPath = handle.getPath();
      this.applyHandleState(handle);
      const canonicalStrokes = handle.getStrokes();
      const canonicalGuide = handle.getFile().pageGuide;
      const strokesChanged = !sameStrokeData(this.engine.strokeManager.strokes, canonicalStrokes);
      const guideChanged = JSON.stringify(this.engine.getPageGuide?.()) !== JSON.stringify(canonicalGuide);
      if (strokesChanged) this.engine.loadStrokes(canonicalStrokes);
      if (guideChanged) this.engine.setPageGuide?.(canonicalGuide);
      if (strokesChanged || guideChanged) {
        performanceDiagnostics.count('documents.attach.reloads');
        this.selectionController?.refreshAfterHistory();
        this.engine.staticDirty = true;
        this.engine.requestRender();
      } else {
        performanceDiagnostics.count('documents.attach.redundantReloadsSkipped');
      }
      handle.subscribe(() => {
        if (!this.engine || !this.handle) return;
        // Reload the canonical strokes and repaint. Never re-fit and never save from here.
        this.engine.loadStrokes(this.handle.getStrokes());
        this.engine.setPageGuide?.(this.handle.getFile().pageGuide);
        this.selectionController?.refreshAfterHistory();
        this.engine.staticDirty = true;
        this.engine.requestRender();
      });
    } catch (error) {
      // A document that cannot be read must never be treated as an empty drawing.
      this.contentLoaded = false;
      this.documentReadonly = true;
      this.notifyDocumentProblem(path, error);
    } finally {
      this.attaching = false;
    }
  }

  /** Adopt the store's read-only/recovered state for this view. */
  private applyHandleState(handle: SharedDocumentHandle): void {
    if (!handle.isReadonly?.()) return;
    this.documentReadonly = true;
    this.contentLoaded = false;
    this.notifyRecovery(handle);
  }

  private notifyRecovery(handle: SharedDocumentHandle): void {
    if (this.readonlyNotified) return;
    this.readonlyNotified = true;
    notifyReadonlyDocument(handle, () => {
      this.documentReadonly = false;
      this.contentLoaded = true;
      this.readonlyNotified = false;
      this.persist();
    });
  }

  private notifyDocumentProblem(path: string, error: unknown): void {
    if (this.readonlyNotified) return;
    this.readonlyNotified = true;
    const detail = error instanceof Error ? error.message : String(error);
    new Notice(
      `Caelestia Ink no pudo abrir «${path}». No se sobrescribirá. ${detail}`,
      0,
    );
  }

  /** Release the store handle and flush its pending write. */
  private detachFromStore(): void {
    const handle = this.handle;
    const path = this.attachedPath;
    if (!handle) return;
    this.handle = null;
    this.attachedPath = null;
    handle.release();
    if (path && this.store) void this.store.flushPath(path);
  }

  /** Build the canonical file from the live engine. getViewData and commit both use it, so the
   * store's serialized content matches what Obsidian would write (the loop guard stays valid). */
  private buildFile(): BlackboardFile {
    const cb = this.engine!.getContentBounds();
    const vb = this.engine!.getViewBounds?.() ?? cb;
    const hasContent = cb.width > 0 && cb.height > 0;
    return {
      version: 3,
      width: vb.width > 0 ? vb.width : 800,
      height: vb.height > 0 ? vb.height : 600,
      strokes: JSON.parse(JSON.stringify(this.engine!.strokeManager.strokes)) as Stroke[],
      background: { color: 'transparent' },
      contentBounds: hasContent ? cb : undefined,
      pageGuide: this.engine!.getPageGuide?.(),
    };
  }

  private buildSelectionFile(): BlackboardFile | null {
    const strokes = this.selectionController?.snapshotSelectedStrokes() ?? [];
    if (strokes.length === 0) return null;
    return {
      version: 3,
      // captureConversionTarget replaces these with the selected vector bounds. Avoid
      // buildFile(): it clones and measures every unselected stroke on a large board.
      width: 1,
      height: 1,
      strokes,
      background: { color: 'transparent' },
      pageGuide: this.engine?.getPageGuide?.(),
    };
  }

  /** Save a change. With the store attached it is the only writer (commit, then a debounced
   * save and a refresh of the other views); otherwise use Obsidian's debounced requestSave. */
  private persist(): void {
    // Never write from an engine that does not hold this file's strokes. Obsidian can call
    // clear() during teardown, view reuse or a mobile suspend, which empties the engine and
    // sets contentLoaded=false while the store handle stays attached. A persist() after that
    // (a stray pointerup/pointercancel after an iPad suspend, or an erase) would commit an
    // EMPTY buildFile() over a real drawing, and the store would save it to disk and push the
    // blank to every other view. getViewData() has this guard; the store path skips
    // getViewData entirely, so it needs its own. (This wiped a drawing on iPad on 2026-08-21.)
    if (!this.contentLoaded) return;
    if (this.handle?.isReadonly?.()) {
      this.documentReadonly = true;
      this.contentLoaded = false;
      this.notifyRecovery(this.handle);
      return;
    }
    if (this.documentReadonly) return;
    if (this.handle) this.handle.commit(this.buildFile());
    else this.requestSave();
  }

  /**
   * Standalone view layout: the drawing surface FILLS the pane (no grow-to-content, no
   * document scroll). Navigation is over the engine's view transform (infinite pan + zoom).
   * Until the user interacts, each open or resize fits the content into the pane (aspect
   * kept, centred, shrunk if needed but never zoomed in). Once `userInteracted` is set, a
   * resize only resizes the backing store and the current pan and zoom stay put (no jump).
   */
  private layoutStandalone(force = false): void {
    if (!this.engine || !this.drawingContainer || this.isEmbedded) return;
    performanceDiagnostics.count('standalone.layout.calls');
    const pane = this.contentEl;
    const measuredWidth = pane.clientWidth;
    const measuredHeight = pane.clientHeight;
    // A hidden tab reports 0×0. Keep the last real backing store instead of resizing it to the
    // 800×600 startup fallback and then redrawing the whole document again when the tab returns.
    if (this.lastStandaloneSize && (measuredWidth <= 0 || measuredHeight <= 0)) {
      performanceDiagnostics.count('standalone.layout.hiddenSkipped');
      return;
    }
    const paneW = measuredWidth || 800;
    const paneH = measuredHeight || 600;
    if (
      !force &&
      this.lastStandaloneSize?.width === paneW &&
      this.lastStandaloneSize.height === paneH
    ) {
      performanceDiagnostics.count('standalone.layout.sameSizeSkipped');
      return;
    }
    const started = performanceDiagnostics.begin();
    performanceDiagnostics.count('standalone.layout.applied');
    this.lastStandaloneSize = { width: paneW, height: paneH };
    this.drawingContainer.style.width = paneW + 'px';
    this.drawingContainer.style.height = paneH + 'px';
    if (this.userInteracted) {
      // Preserve the user's pan/zoom; only resize the backing store to the new pane size.
      this.engine.resizeBox(paneW, paneH);
    } else {
      // Size the backing store to the pane, then fit the content into it. The fit only shrinks a
      // big drawing, never zooms a small one in (maxScale 1); empty content opens at scale 1.
      this.engine.setDisplaySize(paneW, paneH);
      this.engine.refitToContent(0, STANDALONE_FIT_MARGIN, 1);
    }
    performanceDiagnostics.end('standalone.layout.duration', started);
  }

  getViewData(): string {
    // width/height store the content-bounds size (recomputable from strokes); embeds and
    // Canvas nodes fit against them. Built via buildFile() so the bytes match what the store
    // commits, which keeps the own-write guard valid when the store is attached.
    //
    // Only rebuild from the engine when it actually holds the loaded drawing. After a
    // teardown or suspend clear() the engine is empty but the file still has strokes, and
    // rebuilding would return a blank drawing that Obsidian then writes over the file (data
    // loss). In that state the last loaded bytes are returned unchanged.
    if (this.engine && this.contentLoaded) this.fileData = serialize(this.buildFile());
    return this.fileData;
  }

  setViewData(data: string, clear: boolean): void {
    this.fileData = data;
    // Obsidian reuses a leaf's view when another drawing is opened in the same tab. Release
    // the previous document's handle BEFORE the engine is loaded with the new strokes, so a
    // later persist() can never commit file B's content into file A.
    if (clear) {
      const nextPath = this.file?.path ?? null;
      if (this.handle && this.attachedPath !== nextPath) {
        this.detachFromStore();
        this.documentReadonly = false;
        this.readonlyNotified = false;
      }
    }
    // Once the store owns this drawing, Obsidian's reload after a save is the store's own write
    // coming back (outside edits arrive through the store's reconcile instead). Reloading the
    // engine here would wipe the undo history after every stroke, and when the write is slow
    // (iPad) it would load an older file and erase the stroke drawn in the meantime.
    if (this.handle && !clear) return;
    if (this.engine) {
      if (clear) this.engine.strokeManager.reset();
      try {
        const result = deserialize(data);
        this.engine.loadStrokes(result.file.strokes);
        this.engine.setPageGuide?.(result.file.pageGuide);
        if (result.readonly) this.documentReadonly = true;
        // The engine mirrors the file only when the file is safe to write back.
        this.contentLoaded = !result.readonly;
        if (this.isEmbedded) {
          this.engine.setCanvasSize(result.file.width, result.file.height);
          if (this.drawingContainer) {
            this.drawingContainer.style.width = result.file.width + 'px';
            this.drawingContainer.style.height = result.file.height + 'px';
          }
        } else {
          this.layoutStandalone(true);
        }
      } catch {
        // Unparseable data, or a layout racing a detached container during teardown. The
        // engine is left as it is, and the next resize lays it out again.
        this.documentReadonly = true;
        this.contentLoaded = false;
      }
      this.engine.staticDirty = true;
      this.engine.render();
    }
    // The path becomes known once Obsidian loads the file; attach now if not attached yet.
    void this.attachToStore();
  }

  clear(): void {
    if (this.engine) this.engine.strokeManager.reset();
    // The engine no longer holds the file's strokes; getViewData() must fall back to the last
    // loaded bytes rather than serialize this empty engine over a real drawing (data loss).
    this.contentLoaded = false;
    // Obsidian calls clear() before reusing the view for another file. Keep the newest
    // canonical bytes (a sibling may have committed since this view loaded) and detach, so
    // the old entry can never receive the new file's strokes.
    if (this.handle) {
      try { this.fileData = serialize(this.handle.getFile()); } catch { /* keep previous bytes */ }
      this.detachFromStore();
    }
  }

  async onClose(): Promise<void> {
    this.contentEl.classList.remove('blackboard-standalone-host');
    if (this.scope) {
      for (const h of this.keyHandlers) this.scope.unregister(h);
      this.keyHandlers = [];
      this.scope = null;
    }
    this.handledKeyEvent = null;
    this.eraseBefore = null;
    this.eraseLast = null;
    // Flush any unsaved strokes before tearing down. With the store attached it is the only
    // writer and flushes its own pending save on release(), so only the no-store path writes
    // through Obsidian here (this avoids a double write).
    if (this.engine && this.file && !this.handle) {
      try {
        await this.app.vault.modify(this.file, this.getViewData());
      } catch {
        // Best effort: a failed write must not stop the view from closing.
      }
    }
    if (this.handle) {
      const path = this.attachedPath;
      this.detachFromStore();
      // Obsidian awaits onClose; wait for the final write so quitting right after closing a
      // tab cannot drop the last stroke.
      if (path && this.store) await this.store.flushPath(path);
    }
    liveBlackboardDocumentListeners -= this.diagnosticListenerCount;
    this.diagnosticListenerCount = 0;
    performanceDiagnostics.gauge(
      'listeners.blackboardDocument',
      liveBlackboardDocumentListeners,
    );
    for (const listener of this.docListeners) {
      if (listener.type === '__observer__') {
        listener.fn(null);
      } else {
        (this.listenerDoc ?? activeDocument).removeEventListener(listener.type, listener.fn, listener.capture);
      }
    }
    this.docListeners = [];
    this.listenerDoc = null;
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    this.scrubbyZoom?.destroy();
    this.scrubbyZoom = null;
    this.selectionController?.destroy();
    this.selectionController = null;
    if (this.surface) {
      this.surfaceManager?.unregister(this.surface);
      this.surface = null;
    }
    if (this.engine) {
      this.engine.destroy();
      this.engine = null;
    }
    this.drawingContainer = null;
    this.lastStandaloneSize = null;
    this.navPointers.clear();
    this.pinchPrev = null;
    this.spaceDown = false;
    this.spacePanActive = false;
    this.spacePanPrev = null;
    this.editing = false;
  }

  /**
   * Bind stroke undo and conversion history to separate shortcuts in the view's keymap
   * scope, so they work while the board is focused and take priority over Obsidian's global
   * undo (which belongs to the Markdown editor behind the split). A document-level fallback
   * in setupDocumentListeners covers the case where the pane holds focus without an active
   * scope; the two paths share `handledKeyEvent` so one keypress can never undo twice.
   */
  private registerHistoryHotkeys(): void {
    if (this.scope) return;
    const scope = new Scope(this.app?.scope);
    this.scope = scope;
    this.keyHandlers.push(
      scope.register(['Mod'], 'z', (e) => this.onHistoryKey(e, 'undo-stroke')),
      scope.register(['Mod'], 'y', (e) => this.onHistoryKey(e, 'redo-stroke')),
      scope.register(['Mod', 'Shift'], 'z', (e) => this.onHistoryKey(e, 'undo-conversion')),
      scope.register(['Mod', 'Shift'], 'y', (e) => this.onHistoryKey(e, 'redo-conversion')),
    );
  }

  private onHistoryKey(
    e: KeyboardEvent,
    action: 'undo-stroke' | 'redo-stroke' | 'undo-conversion' | 'redo-conversion',
  ): boolean {
    if (this.handledKeyEvent === e) return false;
    // Let a text field inside the pane keep its own native undo.
    if (this.isTextEntryTarget(e.target)) return true;
    this.handledKeyEvent = e;
    if (action === 'undo-stroke') this.undo();
    else if (action === 'redo-stroke') this.redo();
    else if (action === 'undo-conversion') this.conversionHistory?.undo();
    else this.conversionHistory?.redo();
    return false;
  }

  private isTextEntryTarget(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null;
    if (!el || !el.instanceOf?.(HTMLElement)) return false;
    return el.isContentEditable || !!el.closest('input, textarea, select');
  }

  /** Undo the last stroke action. Public for the toolbar, hotkeys and plugin commands. */
  undo(): void {
    this.applyHistory('undo');
  }

  /** Redo the last undone stroke action. */
  redo(): void {
    this.applyHistory('redo');
  }

  /** Remove every stroke (undoable). Public for the toolbar's clear-all button. */
  clearAll(): void {
    if (!this.engine || !this.contentLoaded) return;
    this.engine.strokeManager.clearAll();
    this.engine.staticDirty = true;
    this.engine.requestRender();
    this.selectionController?.refreshAfterHistory();
    this.persist();
    this.surfaceManager?.refresh();
  }

  private applyHistory(kind: 'undo' | 'redo'): void {
    if (!this.engine || !this.contentLoaded) return;
    const sm = this.engine.strokeManager;
    if (kind === 'undo') {
      if (!sm.canUndo()) return;
      sm.undo();
    } else {
      if (!sm.canRedo()) return;
      sm.redo();
    }
    this.engine.staticDirty = true;
    this.engine.requestRender();
    this.selectionController?.refreshAfterHistory();
    this.persist();
    this.surfaceManager?.refresh();
  }

  private detectEmbedded(): boolean {
    let el: HTMLElement | null = this.contentEl;
    while (el) {
      if (el.classList.contains('canvas-node-content')) return true;
      el = el.parentElement;
    }
    return false;
  }

  private hideCanvasBlocker(): void {
    let canvasNode: HTMLElement | null = null;
    let el: HTMLElement | null = this.contentEl;
    while (el) {
      if (el.classList.contains('canvas-node')) {
        canvasNode = el;
        break;
      }
      el = el.parentElement;
    }
    if (!canvasNode) return;

    const hideBlocker = () => {
      const blocker = canvasNode.querySelector<HTMLElement>('.canvas-node-content-blocker');
      if (blocker) blocker.setCssStyles({ display: 'none' });
    };
    hideBlocker();

    const observer = new MutationObserver(hideBlocker);
    observer.observe(canvasNode, { childList: true, subtree: true });
    this.docListeners.push({ type: '__observer__', fn: () => observer.disconnect(), capture: false });

    const swallowClick = (e: Event) => {
      if (this.contentEl.contains(e.target as Node)) {
        e.stopPropagation();
        e.stopImmediatePropagation();
      }
    };

    canvasNode.addEventListener('click', swallowClick, true);
    canvasNode.addEventListener('dblclick', swallowClick, true);
    this.docListeners.push({
      type: '__observer__',
      fn: () => {
        canvasNode.removeEventListener('click', swallowClick, true);
        canvasNode.removeEventListener('dblclick', swallowClick, true);
      },
      capture: false,
    });
  }

  private setupDocumentListeners(): void {
    if (!this.drawingContainer || !this.engine) return;
    const dc = this.drawingContainer;
    const engine = this.engine;
    // Listen on the document that OWNS this view, not on the global `activeDocument`: a view
    // opened or restored in a popout while the main window has focus would otherwise bind its
    // pointer handlers to the main document, and that window would be the only one that draws.
    const doc = dc.ownerDocument;
    this.listenerDoc = doc;

    const isInsideDrawing = (e: PointerEvent): boolean => {
      const target = e.target as HTMLElement;
      if (target.closest('.canvas-node-resize-handle')) return false;
      return dc.contains(target) && !target.closest('.blackboard-toolbar');
    };

    const handlePoint = (e: PointerEvent): void => {
      let localX: number;
      let localY: number;
      // Invert the full transform for standalone and embedded surfaces. At the default embedded
      // scale this is equivalent to the previous mapping; scrubby zoom also changes its view.
      [localX, localY] = engine.screenToDrawing(e.clientX, e.clientY, dc);
      const tool = engine.toolManager.activeTool;

      if (tool === 'eraser') {
        this.eraseSegment(localX, localY);
        return;
      }
      engine.addPoint([localX, localY, e.pressure || 0.5]);
    };

    // A finger (touch) never draws: in the standalone view it pans and zooms, in the embed it
    // is ignored. Pen and mouse draw (in the standalone view, a mouse with space held pans).
    const isDrawingInput = (e: PointerEvent): boolean => {
      if (e.pointerType === 'touch') return false;
      if (!this.isEmbedded) return true;
      return e.pointerType === 'pen' || e.pointerType === 'mouse';
    };

    const onDocPointerDown = (e: PointerEvent) => {
      const inside = isInsideDrawing(e);
      const drawInput = isDrawingInput(e);
      if (__DEV_BUILD__ && inputDebugEnabled()) {
        inputDebugLog(`DOWN ${e.pointerType} in=${inside ? 'Y' : 'N'} draw=${drawInput ? 'Y' : 'N'} tgt=${dbgTarget(e.target)}${inside && drawInput ? ' OK' : ' REJECT'}`);
      }
      if (!inside) return;
      if (this.scrubbyZoom?.pointerDown(e)) return;

      // Standalone finger navigation: a touch pans or pinch-zooms the view and never draws.
      // While a pen stroke is active, fingers are ignored so a resting palm cannot pan.
      if (!this.isEmbedded && e.pointerType === 'touch') {
        if (this.strokeActive) return; // palm rejection
        e.stopPropagation();
        e.preventDefault();
        this.userInteracted = true;
        this.navPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        this.pinchPrev = null; // re-baseline the pinch on the next move
        return;
      }

      if (engine.toolManager.activeTool === 'selection') {
        if (this.selectionController?.pointerDown(e)) {
          e.stopPropagation();
          e.preventDefault();
        }
        return;
      }

      // Standalone desktop space+drag pan (mouse held with the space bar down).
      if (!this.isEmbedded && this.spaceDown && e.pointerType !== 'touch') {
        e.stopPropagation();
        e.preventDefault();
        this.userInteracted = true;
        this.spacePanActive = true;
        this.spacePanPrev = { x: e.clientX, y: e.clientY };
        return;
      }

      if (!drawInput) return;
      // A finger gesture is in progress. The Pencil wins over it: on iPad the palm usually rests
      // on the screen before the Pencil touches down, and that touch must not swallow the stroke.
      // Drop the navigation pointers (the resting palm's later moves and lift are then ignored as
      // non-drawing input) and draw. Any other input still yields to finger navigation.
      if (!this.isEmbedded && this.navPointers.size > 0) {
        if (e.pointerType !== 'pen') return;
        this.navPointers.clear();
        this.pinchPrev = null;
      }
      e.stopPropagation();
      e.preventDefault();
      // Stop re-fitting the standalone view on resize once the user has drawn.
      this.userInteracted = true;
      this.strokeActive = true;
      if (this.surface) this.surfaceManager?.setActive(this.surface);
      this.surfaceManager?.notifyStrokeStart();
      const tool = engine.toolManager.activeTool;
      if (tool === 'eraser') {
        // One undo step per eraser drag: snapshot now, commit on pointerup.
        this.eraseBefore = engine.strokeManager.strokes.slice();
        this.eraseLast = null;
      } else {
        engine.beginStroke(e.pointerType);
      }
      handlePoint(e);
    };

    const onDocPointerMove = (e: PointerEvent) => {
      if (this.scrubbyZoom?.pointerMove(e)) return;
      if (this.selectionController?.pointerMove(e)) {
        e.stopPropagation();
        e.preventDefault();
        return;
      }
      // Standalone finger navigation (pan, pinch-zoom). It only moves the view and never
      // touches the DocumentStore.
      if (!this.isEmbedded && this.navPointers.has(e.pointerId)) {
        e.stopPropagation();
        e.preventDefault();
        const prev = this.navPointers.get(e.pointerId)!;
        this.navPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this.navPointers.size >= 2) {
          const pts = [...this.navPointers.values()];
          const a = pts[0];
          const b = pts[1];
          const dist = Math.hypot(a.x - b.x, a.y - b.y);
          const rect = dc.getBoundingClientRect();
          const mx = (a.x + b.x) / 2 - rect.left;
          const my = (a.y + b.y) / 2 - rect.top;
          if (this.pinchPrev) {
            if (this.pinchPrev.dist > 0 && dist > 0) {
              engine.zoomAt(dist / this.pinchPrev.dist, mx, my);
            }
            const mdx = mx - this.pinchPrev.x;
            const mdy = my - this.pinchPrev.y;
            if (mdx || mdy) engine.panBy(mdx, mdy);
          }
          this.pinchPrev = { dist, x: mx, y: my };
        } else {
          const dx = e.clientX - prev.x;
          const dy = e.clientY - prev.y;
          if (dx || dy) engine.panBy(dx, dy);
        }
        return;
      }

      // Standalone desktop space+drag pan.
      if (!this.isEmbedded && this.spacePanActive && this.spacePanPrev) {
        e.stopPropagation();
        e.preventDefault();
        const dx = e.clientX - this.spacePanPrev.x;
        const dy = e.clientY - this.spacePanPrev.y;
        this.spacePanPrev = { x: e.clientX, y: e.clientY };
        if (dx || dy) engine.panBy(dx, dy);
        return;
      }

      if (!this.strokeActive) return;
      if (!isDrawingInput(e)) return;
      e.stopPropagation();
      e.preventDefault();
      handlePoint(e);
    };

    const onDocPointerUp = (e: PointerEvent) => {
      if (this.scrubbyZoom?.pointerEnd(e)) return;
      if (this.selectionController?.pointerEnd(e)) {
        e.stopPropagation();
        return;
      }
      if (!this.isEmbedded && this.navPointers.has(e.pointerId)) {
        this.navPointers.delete(e.pointerId);
        this.pinchPrev = null;
        e.stopPropagation();
        return;
      }
      if (!this.isEmbedded && this.spacePanActive) {
        this.spacePanActive = false;
        this.spacePanPrev = null;
        e.stopPropagation();
        return;
      }
      if (!this.strokeActive) return;
      if (!isDrawingInput(e)) return;
      this.strokeActive = false;
      e.stopPropagation();
      const tool = engine.toolManager.activeTool;
      if (tool !== 'eraser') {
        engine.endStroke();
        this.persist();
      } else {
        this.finishEraseDrag();
      }
      // Update the toolbar's undo/redo as soon as a stroke or erase commits, so the undo
      // arrow lights up right away rather than on the next tap.
      this.surfaceManager?.notifyStrokeEnd();
      if (__DEV_BUILD__ && inputDebugEnabled()) inputDebugLog(`UP committed total=${engine.strokeManager.strokes.length}`);
    };

    doc.addEventListener('pointerdown', onDocPointerDown, true);
    doc.addEventListener('pointermove', onDocPointerMove, true);
    doc.addEventListener('pointerup', onDocPointerUp, true);
    // iPadOS ends palm and finger touches with pointercancel (not pointerup), typically when the
    // Pencil comes down. Treat it as the pointer ending: otherwise the touch stays in navPointers
    // and every later pen stroke is rejected as "finger navigation in progress".
    doc.addEventListener('pointercancel', onDocPointerUp, true);

    this.docListeners.push({ type: 'pointerdown', fn: onDocPointerDown, capture: true });
    this.docListeners.push({ type: 'pointermove', fn: onDocPointerMove, capture: true });
    this.docListeners.push({ type: 'pointerup', fn: onDocPointerUp, capture: true });
    this.docListeners.push({ type: 'pointercancel', fn: onDocPointerUp, capture: true });

    // Standalone desktop navigation: a plain wheel or trackpad scroll pans, Ctrl/Cmd+wheel
    // zooms about the cursor, and space+drag pans (handled in the pointer handlers above).
    // All of these change only the view transform.
    if (!this.isEmbedded) {
      const onWheel = (e: WheelEvent) => {
        if (!dc.contains(e.target as Node)) return;
        e.preventDefault();
        e.stopPropagation();
        this.userInteracted = true;
        // Plain wheel / two-finger trackpad scroll pans the infinite canvas; Ctrl/Cmd zooms.
        if (!(e.ctrlKey || e.metaKey)) {
          engine.panBy(-e.deltaX, -e.deltaY);
          return;
        }
        const rect = dc.getBoundingClientRect();
        const cx = e.clientX - rect.left;
        const cy = e.clientY - rect.top;
        // deltaY < 0 (scroll up / pinch-out) zooms in; > 0 zooms out.
        const factor = Math.exp(-e.deltaY * 0.01);
        engine.zoomAt(factor, cx, cy);
      };
      dc.addEventListener('wheel', onWheel, { passive: false });
      this.docListeners.push({ type: '__observer__', fn: () => dc.removeEventListener('wheel', onWheel), capture: false });

      const onKeyDown = (e: KeyboardEvent) => {
        // Undo/redo fallback for when the pane is focused but the view's keymap scope is not
        // the active one. The scope handler marks the event, so this never runs twice.
        if ((e.ctrlKey || e.metaKey) && !e.altKey && this.handledKeyEvent !== e) {
          const key = e.key.toLowerCase();
          if (key === 'z' || key === 'y') {
            const t = e.target as HTMLElement | null;
            const inField = !!t?.instanceOf?.(HTMLElement) && (t.isContentEditable || !!t.closest('input, textarea, select'));
            if (!inField && this.app?.workspace?.getActiveViewOfType?.(BlackboardView) === this) {
              const action = key === 'z'
                ? e.shiftKey ? 'undo-conversion' : 'undo-stroke'
                : e.shiftKey ? 'redo-conversion' : 'redo-stroke';
              this.onHistoryKey(e, action);
              e.preventDefault();
              e.stopImmediatePropagation();
              return;
            }
          }
        }
        if (e.code !== 'Space') return;
        this.spaceDown = true;
        // Space is the pan modifier here, so it must not also do the browser's page-scroll: that
        // smooth-scrolls the pane and slides the surface under the pointer mid-stroke. Only when
        // this view is the active one and focus is not in a text field (typing a space elsewhere
        // keeps working).
        // instanceOf, not instanceof: in a popout window the target belongs to that window's
        // HTMLElement class, which a plain instanceof against this window's class rejects.
        const t = e.target as Node | null;
        if (t?.instanceOf?.(HTMLElement) && (t.isContentEditable || t.closest('input, textarea, select'))) return;
        if (this.app?.workspace?.getActiveViewOfType?.(BlackboardView) !== this) return;
        e.preventDefault();
      };
      const onKeyUp = (e: KeyboardEvent) => {
        if (e.code === 'Space') { this.spaceDown = false; this.spacePanActive = false; this.spacePanPrev = null; }
      };
      doc.addEventListener('keydown', onKeyDown, true);
      doc.addEventListener('keyup', onKeyUp, true);
      this.docListeners.push({ type: 'keydown', fn: onKeyDown, capture: true });
      this.docListeners.push({ type: 'keyup', fn: onKeyUp, capture: true });
    }
  }

  private activeSurfaceForDocument(): DrawingSurface | null {
    if (!this.surfaceManager || !this.drawingContainer) return this.surface;
    const doc = this.drawingContainer.ownerDocument;
    const manager = this.surfaceManager as SurfaceManager & {
      visibleSurfaceForDocument?: SurfaceManager['visibleSurfaceForDocument'];
    };
    return (manager.visibleSurfaceForDocument?.(doc) ?? manager.surfaceForDocument(doc))?.surface ?? null;
  }

  /**
   * Rubber-eraser sweep from the previous pointer position to this one. Whole strokes are
   * no longer deleted: the part under the eraser is removed and the rest of the stroke (both
   * sides of the cut) survives, so a line can be rubbed out without losing the words around
   * it. Persisted once per drag by finishEraseDrag, never per move.
   */
  private eraseSegment(localX: number, localY: number): void {
    if (!this.engine) return;
    const from = this.eraseLast ?? { x: localX, y: localY };
    const radius = Math.max(this.engine.toolManager.activeSize, 15);
    const result = eraseStrokesAlongSegment(
      this.engine.strokeManager.strokes,
      from.x, from.y, localX, localY,
      radius,
    );
    this.eraseLast = { x: localX, y: localY };
    if (!result.changed) return;
    this.engine.strokeManager.setStrokes(result.strokes);
    this.engine.staticDirty = true;
    this.engine.requestRender();
  }

  /** Close an eraser drag, recording the whole sweep as a single undo step. */
  private finishEraseDrag(): void {
    const before = this.eraseBefore;
    this.eraseBefore = null;
    this.eraseLast = null;
    if (!before || !this.engine) return;
    if (this.engine.strokeManager.commitReplace(before)) this.persist();
  }
}
