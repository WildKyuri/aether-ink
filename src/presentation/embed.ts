import type { IDrawingRepository } from '../domain/ports';
import type { BlackboardFile, PluginSettings, Stroke } from '../domain/entities';
import { Notice } from 'obsidian';
import { DrawingEngine } from '../infrastructure/canvas-renderer';
import type { ToolManager } from '../domain/tool-manager';
import { eraseStrokesAlongSegment } from '../application/eraser-service';
import { inputDebugEnabled, inputDebugLog } from '../dev/input-debug';

// Replaced by esbuild `define` (true in dev builds, false in production, where the
// branch and the src/dev module behind it are eliminated from the bundle).
declare const __DEV_BUILD__: boolean;
import type { SurfaceManager } from './surface-manager';
import type { DocumentStore, SharedDocumentHandle } from '../application/document-store';
import { engineSurface } from './drawing-surface';
import { ScrubbyZoom } from './scrubby-zoom';
import { SpacePan } from './space-pan';
import { SelectionController } from './selection-controller';
import { notifyReadonlyDocument } from './recovery-notice';
import { performanceDiagnostics } from '../application/performance-diagnostics';

// Tracked document/observer teardown callbacks. Handlers are registered with concrete event
// types (PointerEvent, TouchEvent) and observer entries are called with null. Method syntax
// keeps the parameter bivariant so both stay assignable.
type DocListenerFn = { fn(e: Event | null): void }['fn'];

function dbgTarget(t: EventTarget | null): string {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return '?';
  const cls = typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/)[0] : '';
  return el.tagName.toLowerCase() + cls;
}

/** Screen-px margin kept around the drawing when an embed fits it. */
const EMBED_FIT_MARGIN = 8;
let liveEmbedDocumentListeners = 0;

function isDrawingInput(e: PointerEvent): boolean {
  return e.pointerType === 'pen' || e.pointerType === 'mouse';
}

/**
 * Obsidian's mobile editing toolbar appears whenever the Markdown editor (CodeMirror) has
 * focus. In Live Preview the embed sits INSIDE that editor, so a pen-down can leave the
 * editor focused. That raises the toolbar and lets iPadOS Scribble take over the Pencil
 * (the drawing turns into handwriting-to-text). Blurring the editor at stroke start keeps the
 * toolbar down, so Scribble never engages. Only an editable or CodeMirror element is blurred;
 * focus is never taken from anything else.
 */
function suppressEditorFocus(doc: Document): void {
  const active = doc.activeElement as HTMLElement | null;
  if (!active || typeof active.blur !== 'function') return;
  const isEditor = active.isContentEditable || active.closest('.cm-editor') !== null;
  if (isEditor) active.blur();
}

/**
 * Cleanups of every live embed mount, keyed to the embed element. Any plugin unload
 * (update, sync restart, dev hot-swap, manual toggle) MUST unmount all embeds via
 * unmountAllEmbeds(). Otherwise the surviving DOM keeps dataset.bbMounted='true', the
 * next plugin instance refuses to re-mount, and the user draws on an orphaned engine
 * the new toolbar has never heard of (the toolbar stays disabled until the note is
 * reopened). The orphan's document-level listeners also leak.
 */
const liveMounts = new Map<() => void, HTMLElement>();

/**
 * Release every live embed whose element is no longer in the document. Obsidian Canvas
 * unmounts the content of nodes that scroll out of view (or zoom out to placeholders), and
 * notes drop their embeds when closed or virtualised. Each mounted embed holds a drawing
 * engine with two full-size canvas bitmaps plus document listeners, so keeping them alive
 * makes memory and per-event cost grow with every drawing ever shown. Cleanup resets the
 * mount marker, so the embed mounts again if Obsidian re-attaches its element.
 */
export function releaseDetachedEmbeds(): void {
  for (const [cleanup, el] of Array.from(liveMounts)) {
    if (!el.isConnected) cleanup();
  }
  performanceDiagnostics.gauge('embeds.liveMounts', liveMounts.size);
}

export function unmountAllEmbeds(): void {
  for (const cleanup of Array.from(liveMounts.keys())) cleanup();
  liveMounts.clear();
}

export async function mountBlackboardEmbed(repo: IDrawingRepository, embedEl: HTMLElement, filePath: string, settings: PluginSettings, surfaceManager?: SurfaceManager, toolManager?: ToolManager, store?: DocumentStore, getDestinationNotePath?: () => string | null): Promise<() => void> {
  if (embedEl.dataset.bbMounted === 'true') return () => {};
  embedEl.dataset.bbMounted = 'true';
  embedEl.empty();
  embedEl.addClass('blackboard-embed');
  // Inline (not a class): embedEl carries host classes (.internal-embed etc.) whose
  // app/theme rules these must always beat.
  embedEl.setCssStyles({ position: 'relative', display: 'flex', flexDirection: 'column' });

  // The shared document is the single source of truth for this path. The engine renders its
  // canonical strokes and writes through it, so every other view of the same drawing stays in
  // sync. Without a store (older callers, isolated tests) this reads and saves via the repo.
  let handle: SharedDocumentHandle | null = null;
  let file: BlackboardFile;
  let readonly = false;
  try {
    handle = store ? await store.acquire(filePath, repo) : null;
    file = handle ? handle.getFile() : (await repo.load(filePath)).file;
    readonly = handle?.isReadonly?.() ?? false;
  } catch (error) {
    // A drawing that cannot be read must not mount as an empty surface: drawing on it would
    // create content for a file that may be damaged, and a later save could overwrite it.
    embedEl.dataset.bbMounted = 'false';
    embedEl.empty();
    const detail = error instanceof Error ? error.message : String(error);
    new Notice(`Caelestia Ink no pudo abrir «${filePath}». ${detail}`, 0);
    return () => {};
  }
  // Saved width/height describe the drawing at save time. Fitting against them (not the
  // live, growing content bounds) keeps strokes the same size when the embed is edited,
  // unmounted and mounted again.
  const refFile = () => (handle ? handle.getFile() : file);
  if (readonly && handle) {
    notifyReadonlyDocument(handle, () => {
      readonly = false;
      void saveDrawing();
    });
  }

  const drawingContainer = createDiv();
  drawingContainer.className = 'blackboard-drawing-container blackboard-embedded-drawing';
  // Inline (not a class): position:relative must override .blackboard-embedded-drawing's
  // position:absolute for the flex-child layout used here.
  drawingContainer.setCssStyles({ position: 'relative', width: '100%', flex: '1', minHeight: '150px' });
  // Board background (issue #13): paint the surface so a whiteboard/blackboard shows here too.
  drawingContainer.style.backgroundColor = settings.boardBackground;
  embedEl.appendChild(drawingContainer);
  const doc = drawingContainer.ownerDocument;
  const win = doc.defaultView ?? window;

  // Display size is measured from the drawing surface element (the same one the pointer
  // mapping uses), in layout px. Measuring the outer embed element or the zoom-scaled
  // rect causes pen-tip/stroke drift when Obsidian Canvas is zoomed.
  function hostBox(): { w: number; h: number } {
    const w = drawingContainer.clientWidth || drawingContainer.offsetWidth || 400;
    const h = drawingContainer.clientHeight || drawingContainer.offsetHeight || 300;
    return { w, h };
  }

  // Removed in cleanup: a Canvas node's contentEl (embedEl) is reused across mount/unmount
  // cycles, so a listener left behind would keep this whole mount (engine, strokes, bitmaps)
  // alive and stack up with every remount.
  const swallowClick = (e: Event) => { e.stopPropagation(); e.stopImmediatePropagation(); };
  embedEl.addEventListener('click', swallowClick, true);
  embedEl.addEventListener('dblclick', swallowClick, true);

  const docListeners: Array<{ type: string; fn: DocListenerFn; capture: boolean }> = [];

  let canvasNode: HTMLElement | null = null;
  let el: HTMLElement | null = embedEl;
  while (el) {
    if (el.classList.contains('canvas-node')) { canvasNode = el; break; }
    el = el.parentElement;
  }
  if (canvasNode) {
    const hideBlocker = () => {
      const blocker = canvasNode.querySelector<HTMLElement>('.canvas-node-content-blocker');
      if (blocker) blocker.setCssStyles({ display: 'none' });
    };
    hideBlocker();
    const observer = new MutationObserver(hideBlocker);
    observer.observe(canvasNode, { childList: true, subtree: true });
    docListeners.push({ type: '__observer__', fn: () => observer.disconnect(), capture: false });
  }

  // Fits only shrink a drawing, never zoom it in (maxScale = 1), so strokes show at the size they
  // were drawn and a small drawing sits centred. After the mount fit, a Canvas node is a
  // fixed-scale window: resizing the node shows more or less of the drawing at the same scale.
  const maxFitScale = 1;

  const box0 = hostBox();
  // Share the plugin's single ToolManager so the tool, colour and size are the same on every
  // surface.
  const engine = new DrawingEngine(drawingContainer, box0.w, box0.h, toolManager);
  let selectionController: SelectionController | null = null;
  engine.loadStrokes(handle ? handle.getStrokes() : file.strokes);
  engine.setPageGuide?.(refFile().pageGuide);
  engine.setDisplaySize(box0.w, box0.h);
  const fitAll = () => engine.fitReferenceSize(refFile().width, refFile().height, 0, maxFitScale, EMBED_FIT_MARGIN);
  fitAll();
  engine.render();

  // Another view committed a change to this drawing: reload the canonical strokes and repaint.
  // The view transform is KEPT while the drawing still fits in this frame, so edits elsewhere
  // never rescale it. Once it no longer fits, re-fit 250 ms later (skipped mid-stroke) so the
  // whole drawing shows at its own proportions. The embed or node element is never resized.
  // This embed's own strokes never notify it (the store skips the committing surface), so
  // nothing moves while drawing here. A notification never saves (no save feedback loop).
  let refitTimer = 0;
  if (handle) {
    handle.subscribe(() => {
      engine.loadStrokes(handle.getStrokes());
      engine.setPageGuide?.(handle.getFile().pageGuide);
      selectionController?.refreshAfterHistory();
      engine.staticDirty = true;
      engine.requestRender();
      if (engine.contentFitsView()) return;
      win.clearTimeout(refitTimer);
      refitTimer = win.setTimeout(() => {
        if (strokeActive || engine.contentFitsView()) return;
        fitAll();
      }, 250);
    });
  }

  // The node's LOGICAL rect (canvas units): offsetWidth/offsetHeight and the inline-transform
  // translate. NOT getBoundingClientRect, whose pixel size changes on canvas zoom. Keying off
  // the logical size makes a pure zoom a non-event for the frame logic.
  function nodeLogicalRect(): { x: number; y: number; w: number; h: number } {
    const node = canvasNode!;
    const w = node.offsetWidth;
    const h = node.offsetHeight;
    const tr = node.style.transform || '';
    const m = tr.match(/translate\(\s*(-?[\d.]+)px\s*,\s*(-?[\d.]+)px/);
    const x = m ? parseFloat(m[1]) : node.offsetLeft;
    const y = m ? parseFloat(m[2]) : node.offsetTop;
    return { x, y, w, h };
  }

  // Canvas-node embeds: record the initial logical rect so resize deltas anchor the opposite
  // (non-dragged) edge. Markdown embeds don't use this.
  let prevLogical = canvasNode ? nodeLogicalRect() : null;

  // The canvases' backing store must always match the drawing surface's own layout size:
  // the pen is mapped through that size (screenToDrawing), so a bitmap of any other size is
  // stretched and strokes render offset from the stylus. Tracked separately from the node rect.
  let lastBox = hostBox();

  // Host resize handling. A Markdown embed re-fits to its new size (capped at 1x, so it never
  // zooms in). A Canvas node embed is a FIXED-SCALE FRAME and never re-fits: it keeps its scale
  // and resizes the backing store (resizeBox keeps the view transform), so the dragged side
  // shows or hides drawing area while the opposite edge stays anchored.
  const layout = () => {
    if (!drawingContainer.clientWidth || !drawingContainer.clientHeight) return;
    if (canvasNode && prevLogical) {
      const cur = nodeLogicalRect();
      const box = hostBox();
      const dw = cur.w - prevLogical.w;
      const dh = cur.h - prevLogical.h;
      // Size the bitmap to the drawing container, not the node: the node also holds its border
      // and chrome, and the container can settle after mount without the node changing size.
      // A pure canvas zoom changes neither (layout px), so it stays a no-op.
      if (box.w !== lastBox.w || box.h !== lastBox.h) {
        engine.resizeBox(box.w, box.h);
        lastBox = box;
      }
      // Left edge moved (logical x changed): pan by the width change so the right edge
      // stays anchored. Top edge moved (logical y changed): pan by the height change so
      // the bottom edge stays anchored.
      if (dw !== 0 && cur.x !== prevLogical.x) engine.panBy(dw, 0);
      if (dh !== 0 && cur.y !== prevLogical.y) engine.panBy(0, dh);
      prevLogical = cur;
    } else {
      const b = hostBox();
      if (b.w === lastBox.w && b.h === lastBox.h) return;
      lastBox = b;
      engine.setDisplaySize(b.w, b.h);
      fitAll();
    }
  };
  const ro = new ResizeObserver(layout);
  ro.observe(drawingContainer);
  docListeners.push({ type: '__observer__', fn: () => ro.disconnect(), capture: false });

  function buildCurrentFile(): BlackboardFile {
    const b = engine.getContentBounds();
    const vb = engine.getViewBounds?.() ?? b;
    return {
        version: 3,
        width: vb.width || 800,
        height: vb.height || 600,
        strokes: JSON.parse(JSON.stringify(engine.strokeManager.strokes)) as Stroke[],
        background: { color: 'transparent' },
        contentBounds: (b.width > 0 && b.height > 0) ? b : undefined,
        pageGuide: engine.getPageGuide?.(),
    };
  }

  async function saveDrawing(): Promise<void> {
    // A document whose on-disk copy was unreadable (or was recovered from a snapshot) is never
    // written back until the user explicitly accepts the recovery.
    if (readonly || handle?.isReadonly?.()) return;
    try {
      const fileToSave = buildCurrentFile();
      // The store is the single writer: commit persists (debounced) and refreshes siblings.
      if (handle) handle.commit(fileToSave);
      else await repo.save(filePath, fileToSave);
    } catch {
      // Best-effort save; the next stroke end retries. Never break drawing over I/O.
    }
  }

  let surface: ReturnType<typeof engineSurface>;
  selectionController = new SelectionController(
    doc,
    drawingContainer,
    engine,
    {
      isActive: () => engine.toolManager.activeTool === 'selection' &&
        (
          surfaceManager?.visibleSurfaceForDocument?.(doc) ??
          surfaceManager?.surfaceForDocument(doc)
        )?.surface === surface,
      isSurfaceActive: () => (
        surfaceManager?.visibleSurfaceForDocument?.(doc) ??
        surfaceManager?.surfaceForDocument(doc)
      )?.surface === surface,
      activate: () => surfaceManager?.setActive(surface),
      commit: () => {
        surfaceManager?.refresh();
        void saveDrawing();
      },
      undo: () => surface.undo(),
      redo: () => surface.redo(),
      convertSelection: () => surfaceManager?.requestSelectionConversion(surface),
      selectionChanged: () => surfaceManager?.refresh(),
    },
  );
  surface = engineSurface(
    engine,
    () => { void saveDrawing(); },
    undefined,
    (tool) => {
      if (tool !== 'selection') selectionController.clearSelection();
    },
    () => selectionController.refreshAfterHistory(),
    {
      canGroupSelection: () => selectionController.canGroupSelected(),
      canUngroupSelection: () => selectionController.canUngroupSelected(),
      hasSelection: () => selectionController.hasSelection(),
      groupSelection: () => selectionController.groupSelected(),
      ungroupSelection: () => selectionController.ungroupSelected(),
    },
  );
  surfaceManager?.register(surface, drawingContainer, {
    getSourcePath: () => filePath,
    getFile: buildCurrentFile,
    getSelectionFile: () => {
      const strokes = selectionController.snapshotSelectedStrokes();
      return strokes.length > 0
        ? {
            version: 3,
            width: 1,
            height: 1,
            strokes,
            background: { color: 'transparent' },
            pageGuide: engine.getPageGuide?.(),
          }
        : null;
    },
    getDestinationNotePath,
  });
  // Show the shared toolbar as soon as a note or node with a drawing mounts, instead of
  // waiting for the first pointer interaction.
  surfaceManager?.setActive(surface);
  const scrubbyZoom = new ScrubbyZoom(
    drawingContainer.ownerDocument,
    drawingContainer,
    engine,
    () => surfaceManager?.surfaceForDocument(drawingContainer.ownerDocument)?.surface === surface,
    () => surfaceManager?.setActive(surface),
    {
      canPan: () => !strokeActive && !selectionController.isDragging,
      pan: (dx, dy) => engine.panBy(dx, dy),
      suspend: interruptInput,
      resume: () => {
        if (!drawingContainer.isConnected || !drawingContainer.clientWidth) return;
        layout();
        engine.resumeRender?.();
      },
    },
  );
  surface.interruptInput = interruptInput;

  let strokeActive = false;
  const spacePan = new SpacePan(drawingContainer, engine,
    () => engine.toolManager.activeTool === 'selection' &&
      (surfaceManager?.visibleSurfaceForDocument?.(doc) ?? surfaceManager?.surfaceForDocument(doc))?.surface === surface,
    (event) => event.pointerType === 'mouse' && !strokeActive && !selectionController.hasPointerGesture(),
    () => surfaceManager?.setActive(surface),
    surfaceManager,
  );

  function isInsideDrawing(e: PointerEvent): boolean {
    const target = e.target as HTMLElement;
    return drawingContainer.contains(target) && !target.closest('.blackboard-toolbar');
  }

  // Rubber eraser: one undo step per drag, and only the part of a stroke under the eraser
  // is removed (a stroke cut in the middle survives on both sides).
  let eraseBefore: Stroke[] | null = null;
  let eraseLast: { x: number; y: number } | null = null;

  function eraseSegment(localX: number, localY: number): void {
    const from = eraseLast ?? { x: localX, y: localY };
    const radius = Math.max(engine.toolManager.activeSize, 15);
    const result = eraseStrokesAlongSegment(
      engine.strokeManager.strokes,
      from.x, from.y, localX, localY,
      radius,
    );
    eraseLast = { x: localX, y: localY };
    if (!result.changed) return;
    engine.strokeManager.setStrokes(result.strokes);
    engine.staticDirty = true;
    engine.requestRender();
  }

  function finishEraseDrag(): void {
    const before = eraseBefore;
    eraseBefore = null;
    eraseLast = null;
    // The pointerup handler saves once for every tool, so only record the undo step here.
    if (before) engine.strokeManager.commitReplace(before);
  }

  function handlePoint(e: PointerEvent): void {
    // Clamp to the surface boundary: document-level pointermove fires everywhere once a
    // stroke is active, so dragging past the node edge must not append out-of-bounds points.
    const rect = drawingContainer.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0 &&
        (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom)) {
      return;
    }
    const [localX, localY] = engine.screenToDrawing(e.clientX, e.clientY, drawingContainer, rect);
    const tool = engine.toolManager.activeTool;
    if (tool === 'eraser') { eraseSegment(localX, localY); return; }
    engine.addPoint([localX, localY, e.pressure || 0.5]);
  }

  const onDocPointerDown = (e: PointerEvent) => {
    const inside = isInsideDrawing(e);
    const drawInput = isDrawingInput(e);
    if (__DEV_BUILD__ && inputDebugEnabled()) {
      inputDebugLog(`DOWN ${e.pointerType} in=${inside ? 'Y' : 'N'} draw=${drawInput ? 'Y' : 'N'} tgt=${dbgTarget(e.target)}${inside && drawInput ? ' OK' : ' REJECT'}`);
    }
    if (!inside) {
      if (canvasNode) spacePan.pointerDownOnCanvasMover(e);
      return;
    }
    if (scrubbyZoom.pointerDown(e)) return;
    if (spacePan.pointerDown(e)) return;
    if (engine.toolManager.activeTool === 'selection') {
      if (selectionController.pointerDown(e)) {
        suppressEditorFocus(doc);
        e.stopPropagation();
        e.preventDefault();
      }
      return;
    }
    if (!drawInput) return;

    e.stopPropagation();
    e.preventDefault();
    // Drop editor focus before anything else so Obsidian's mobile bottom toolbar (the
    // Scribble trigger) never raises for a drawing stroke.
    suppressEditorFocus(doc);
    drawingContainer.setCssStyles({ touchAction: 'none' });
    strokeActive = true;

    surfaceManager?.setActive(surface);
    surfaceManager?.notifyStrokeStart();

    const tool = engine.toolManager.activeTool;
    if (tool === 'eraser') {
      eraseBefore = engine.strokeManager.strokes.slice();
      eraseLast = null;
    } else {
      engine.beginStroke(e.pointerType);
    }
    handlePoint(e);
  };

  const onDocPointerMove = (e: PointerEvent) => {
    if (scrubbyZoom.pointerMove(e)) return;
    if (spacePan.pointerMove(e)) return;
    if (selectionController.pointerMove(e)) {
      e.stopPropagation();
      e.preventDefault();
      return;
    }
    if (!strokeActive) return;
    if (!isDrawingInput(e)) return;
    e.stopPropagation();
    e.preventDefault();
    handlePoint(e);
  };

  const onDocPointerUp = (e: PointerEvent) => {
    if (scrubbyZoom.pointerEnd(e)) return;
    if (spacePan.pointerEnd(e)) return;
    if (selectionController.pointerEnd(e)) {
      e.stopPropagation();
      return;
    }
    if (!strokeActive || !isDrawingInput(e)) return;
    e.stopPropagation();
    finishStroke();
  };

  function finishStroke(): void {
    if (!strokeActive) return;
    strokeActive = false;
    if (eraseBefore) finishEraseDrag();
    else engine.endStroke();
    if (__DEV_BUILD__ && inputDebugEnabled()) inputDebugLog(`UP committed total=${engine.strokeManager.strokes.length}`);
    // Tell the toolbar a stroke just committed so it updates undo/redo right away, instead of
    // leaving the undo arrow greyed out until the next tap.
    surfaceManager?.notifyStrokeEnd();
    // No re-fit on stroke end. The view is fitted on mount and re-fitted only on a Markdown
    // embed resize or when an edit in another view no longer fits. Points past the drawing
    // container's edge are dropped (handlePoint).
    void saveDrawing();
  }

  function interruptInput(): void {
    scrubbyZoom.reset();
    selectionController?.interrupt();
    finishStroke();
  }

  doc.addEventListener('pointerdown', onDocPointerDown, true);
  doc.addEventListener('pointermove', onDocPointerMove, true);
  doc.addEventListener('pointerup', onDocPointerUp, true);
  // A stroke the system cancels (pointercancel instead of pointerup) ends like a lift, keeping
  // what was drawn, so the surface never stays stuck mid-stroke.
  doc.addEventListener('pointercancel', onDocPointerUp, true);
  docListeners.push({ type: 'pointerdown', fn: onDocPointerDown, capture: true });
  docListeners.push({ type: 'pointermove', fn: onDocPointerMove, capture: true });
  docListeners.push({ type: 'pointerup', fn: onDocPointerUp, capture: true });
  docListeners.push({ type: 'pointercancel', fn: onDocPointerUp, capture: true });

  // iPadOS Scribble intercepts Apple Pencil pointer events that look like handwriting and
  // drops whole strokes before they reach the page. The fix (the one Excalidraw shipped in
  // #4705) is an UNCONDITIONAL non-passive touchstart/touchmove preventDefault on the drawing
  // surface. It is not gated on `touchType === 'stylus'`: inside a Markdown embed the iPad
  // WKWebView does NOT reliably report the Pencil as a stylus, so a gated guard did nothing
  // and Scribble won. Every touch over the embed is suppressed (the note still scrolls from
  // outside the embed). The Pencil draws through pointer events, which still fire.
  embedEl.setCssStyles({ padding: '0' });
  const blockScribble = (e: TouchEvent) => { e.preventDefault(); };
  embedEl.addEventListener('touchstart', blockScribble, { passive: false });
  embedEl.addEventListener('touchmove', blockScribble, { passive: false });
  drawingContainer.addEventListener('touchstart', blockScribble, { passive: false });
  drawingContainer.addEventListener('touchmove', blockScribble, { passive: false });

  // The element-level guards above only fire when the touch's DOM target is the embed or
  // the drawing container. A Pencil that lands a few px outside the embed border, on the host
  // note's contenteditable within Scribble's activation slop, or in a gap inside the embed the
  // inner container doesn't cover is dispatched to the note,
  // so those listeners never run and Scribble swallows the stroke as text. Back them with a
  // GEOMETRIC, document-level, capture-phase guard: any touch within the embed's rendered rect
  // plus a 12 px margin gets preventDefault, whatever its event.target. There is no stylus
  // check, for the same reason as above. Touches outside that area are left alone so the note
  // still scrolls. (This can only be checked on a real iPad.)
  //
  // The guard only acts on touches whose target is inside the host content that holds this
  // embed (the note's editor or reading view, or the Canvas node). The embed's bounding box is
  // not clipped to what is visible: in a zoomed Canvas it can extend under Obsidian's own tab
  // bar, view header, sidebars and notices, and preventDefault on their touchstart cancels the
  // tap's click, so the whole app stops responding. Unknown hosts fall back to the view's
  // content area, which still excludes that chrome.
  const SCRIBBLE_EDGE_MARGIN = 12;
  const guardScope = (): HTMLElement =>
    embedEl.closest<HTMLElement>('.markdown-source-view, .markdown-preview-view, .canvas-node')
    ?? embedEl.closest<HTMLElement>('.view-content')
    ?? embedEl.parentElement
    ?? embedEl;
  const blockScribbleDoc = (e: TouchEvent) => {
    const target = e.target as Node | null;
    if (!target || !guardScope().contains(target)) return;
    const t = e.touches[0] || e.changedTouches[0];
    if (!t) return;
    const rect = embedEl.getBoundingClientRect();
    if (rect.width <= 0 && rect.height <= 0) return;
    const m = SCRIBBLE_EDGE_MARGIN;
    const within =
      t.clientX >= rect.left - m && t.clientX <= rect.right + m &&
      t.clientY >= rect.top - m && t.clientY <= rect.bottom + m;
    if (within) e.preventDefault();
  };
  doc.addEventListener('touchstart', blockScribbleDoc, { passive: false, capture: true });
  doc.addEventListener('touchmove', blockScribbleDoc, { passive: false, capture: true });
  docListeners.push({ type: 'touchstart', fn: blockScribbleDoc, capture: true });
  docListeners.push({ type: 'touchmove', fn: blockScribbleDoc, capture: true });

  const diagnosticListenerCount = docListeners
    .filter((listener) => listener.type !== '__observer__').length;
  liveEmbedDocumentListeners += diagnosticListenerCount;
  performanceDiagnostics.gauge('listeners.embedDocument', liveEmbedDocumentListeners);
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    interruptInput();
    liveMounts.delete(cleanup);
    for (const l of docListeners) {
      if (l.type === '__observer__') { l.fn(null); } else { doc.removeEventListener(l.type, l.fn, l.capture); }
    }
    win.clearTimeout(refitTimer);
    embedEl.removeEventListener('click', swallowClick, true);
    embedEl.removeEventListener('dblclick', swallowClick, true);
    embedEl.removeEventListener('touchstart', blockScribble);
    embedEl.removeEventListener('touchmove', blockScribble);
    scrubbyZoom.destroy();
    spacePan.destroy();
    selectionController.destroy();
    surfaceManager?.unregister(surface);
    engine.destroy();
    handle?.release();
    if (store) void store.flushPath(filePath);
    embedEl.dataset.bbMounted = 'false';
    liveEmbedDocumentListeners -= diagnosticListenerCount;
    performanceDiagnostics.gauge('listeners.embedDocument', liveEmbedDocumentListeners);
    performanceDiagnostics.gauge('embeds.liveMounts', liveMounts.size);
  };
  liveMounts.set(cleanup, embedEl);
  performanceDiagnostics.count('embeds.mounts');
  performanceDiagnostics.gauge('embeds.liveMounts', liveMounts.size);
  return cleanup;
}
