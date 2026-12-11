import { classicOutline } from './classic-ink';
import type { Point, Stroke } from './entities';
import type { PageGuide } from './page-guide';
import { clonePageGuide, pageGuideBounds, pageGuideLines } from './page-guide';
import { StrokeManager } from './stroke-manager';
import { ToolManager } from './tool-manager';
import { fitContentToBox, screenToContent, centerContentInBox, type Bounds, type ViewTransform } from './geometry';
import { intersects, selectionHandleBounds, strokeBounds, strokePointBounds, strokeTranslation, type SelectionPoint } from './selection-geometry';
import { performanceDiagnostics } from './performance-diagnostics';
import { tracePrecisionInk, type PrecisionInk } from './precision-ink';

/** Zoom limits applied by setView and zoomAt. */
const MIN_SCALE = 0.1;
const MAX_SCALE = 8;

const PATH_POINT_BUDGET = 750_000;
const PATH_COUNT_LIMIT = 10_000;

interface StrokePath {
  path: Path2D;
  cost: number;
}

interface SelectionTransform {
  ids: ReadonlySet<string>;
  view: ViewTransform;
}

interface LiveInkPath {
  readonly size: number;
  readonly hasPressure: boolean;
  readonly prefix: Path2D;
  count: number;
}

export class DrawingEngine {
  readonly: boolean = false;
  warnings: string[] = [];
  strokeManager: StrokeManager;
  toolManager: ToolManager;

  private container: HTMLElement;
  private staticCanvas: HTMLCanvasElement;
  private activeCanvas: HTMLCanvasElement;
  private staticCtx: CanvasRenderingContext2D;
  private activeCtx: CanvasRenderingContext2D;
  private activePoints: Point[] = [];
  private activeInk?: PrecisionInk;
  private activeHasPressure = false;
  private liveInkPath?: LiveInkPath;
  private isDrawing: boolean = false;
  staticDirty: boolean = true;
  private readonly damagedStrokes = new Set<Stroke>();
  private readonly paths = new Map<Stroke['points'], StrokePath>();
  private outlineBounds = new WeakMap<Stroke['points'], Bounds>();
  private pathPoints = 0;
  private activeDirty: boolean = false;
  private rafId: number = 0;
  drawingWidth: number;
  drawingHeight: number;
  private displayWidth = 0;
  private displayHeight = 0;
  private contentBounds: { x: number; y: number; width: number; height: number } | null = null;
  private view: ViewTransform = { scale: 1, offsetX: 0, offsetY: 0 };
  onScaleChange?: (scale: number) => void;
  private selectionOverlay: { bounds: Bounds | null; marquee: Bounds | null; lasso: readonly SelectionPoint[] | null } = {
    bounds: null,
    marquee: null,
    lasso: null,
  };
  private selectionTransform: SelectionTransform | null = null;
  private pageGuide: PageGuide | undefined;

  constructor(container: HTMLElement, width?: number, height?: number, toolManager?: ToolManager) {
    this.container = container;
    this.strokeManager = new StrokeManager();
    // Tool state is global: the plugin passes in its one shared ToolManager, so every surface
    // reads and changes the same tool, color and size. Without one (tests, direct
    // construction) the engine makes its own.
    this.toolManager = toolManager ?? new ToolManager();

    this.drawingWidth = width ?? (container.clientWidth || 800);
    this.drawingHeight = height ?? (container.clientHeight || 600);

    // Layout (absolute overlay filling the container) comes from the
    // .aether-canvas-static/.aether-canvas-active rules in styles.css.
    const doc = container.ownerDocument;
    this.staticCanvas = doc.createElement('canvas');
    this.staticCanvas.className = 'aether-canvas-static';

    this.activeCanvas = doc.createElement('canvas');
    this.activeCanvas.className = 'aether-canvas-active';

    container.appendChild(this.staticCanvas);
    container.appendChild(this.activeCanvas);

    // desynchronized lowers input-to-paint latency for stylus drawing in WebKit.
    this.staticCtx = this.staticCanvas.getContext('2d', { desynchronized: true })!;
    this.activeCtx = this.activeCanvas.getContext('2d', { desynchronized: true })!;

    this.setCanvasSize(this.drawingWidth, this.drawingHeight);
  }

  loadStrokes(strokes: Stroke[], history?: StrokeManager): void {
    this.strokeManager = history ?? new StrokeManager();
    if (!history) this.strokeManager.setStrokes(structuredClone(strokes));
    this.paths.clear();
    this.outlineBounds = new WeakMap();
    this.pathPoints = 0;
    this.staticDirty = true;
  }

  setPageGuide(guide: PageGuide | undefined): void {
    this.pageGuide = guide ? clonePageGuide(guide) : undefined;
    this.staticDirty = true;
    this.requestRender();
  }

  getPageGuide(): PageGuide | undefined {
    return this.pageGuide ? clonePageGuide(this.pageGuide) : undefined;
  }

  /** True while addPoint() extends a stroke; false means the point would be dropped. */
  get strokeInProgress(): boolean {
    return this.isDrawing;
  }

  beginStroke(ink?: PrecisionInk): void {
    this.isDrawing = true;
    this.activeInk = ink;
    this.activeHasPressure = false;
    this.liveInkPath = undefined;
    this.activePoints = [];
  }

  get precisionStroke(): boolean {
    return this.activeInk !== undefined;
  }

  addPoint(point: Point, reportedPressure = false): void {
    if (!this.isDrawing) return;
    if (!Number.isFinite(point[0]) || !Number.isFinite(point[1])) return;
    const last = this.activePoints[this.activePoints.length - 1];
    if (this.activeInk) this.activeHasPressure ||= reportedPressure;
    if (last && last[0] === point[0] && last[1] === point[1] &&
        (!this.activeInk || last[2] === point[2])) return;
    if (!this.activeInk) this.activeHasPressure ||= point[2] !== 0.5;
    this.activePoints.push(point);
    this.activeDirty = true;
    this.requestRender();
  }

  addReleasePoint(x: number, y: number): void {
    const last = this.activePoints[this.activePoints.length - 1];
    // Pointerup reports pressure outside contact. Extend only the geometry, using the last
    // in-contact width rather than inventing a taper from the release pressure.
    if (this.activeInk && last) this.addPoint([x, y, last[2]]);
  }

  endStroke(): boolean {
    if (!this.isDrawing) return false;

    const hasPoints = this.activePoints.length > 0;
    if (hasPoints) {
      const tool = this.toolManager.activeTool === 'highlighter' ? 'highlighter' : 'pen';
      const stroke: Stroke = {
        id: crypto.randomUUID(),
        tool,
        color: this.toolManager.activeColor,
        size: this.toolManager.activeSize,
        opacity: this.toolManager.activeOpacity,
        points: [...this.activePoints],
        hasPressure: this.activeHasPressure,
        ...(this.activeInk && { ink: this.activeInk }),
        timestamp: Date.now(),
      };
      this.strokeManager.addStroke(stroke);
      if (stroke.ink) {
        const path = this.precisionPreview(stroke.size, stroke.ink);
        this.cachePrecisionPath(stroke, path);
      }
      this.invalidateStroke(stroke);
    }

    this.cancelStroke();
    return hasPoints;
  }

  cancelStroke(): void {
    this.isDrawing = false;
    this.activePoints = [];
    this.activeInk = undefined;
    this.liveInkPath = undefined;
    this.activeDirty = true;
    this.requestRender();
  }

  invalidateStroke(stroke: Stroke): void {
    if (!this.staticDirty) this.damagedStrokes.add(stroke);
    this.requestRender();
  }

  render(): void {
    const started = performanceDiagnostics.begin();
    performanceDiagnostics.count('render.calls');
    // A synchronous initial render supersedes any RAF requested while sizing the canvases.
    // Cancel it so one mount cannot paint the same document again on the next frame.
    this.cancelPendingRender();
    if (this.staticDirty || this.damagedStrokes.size > 0) {
      const region = this.staticDirty ? undefined : this.damageRegion();
      if (!region || (region.width > 0 && region.height > 0)) this.renderStatic(region);
      this.damagedStrokes.clear();
      this.staticDirty = false;
    }
    if (this.activeDirty) {
      this.renderActive();
      this.activeDirty = false;
    }
    this.rafId = 0;
    performanceDiagnostics.end('render.duration', started);
  }

  /** Window that owns this engine's canvases (a popout has its own window). */
  private get renderWindow(): Window {
    return this.container.ownerDocument?.defaultView ?? window;
  }

  /** Device pixel ratio of the window the drawing lives in, not the main window. */
  private get pixelRatio(): number {
    return this.renderWindow.devicePixelRatio || 1;
  }

  requestRender(): void {
    if (this.rafId !== 0 || this.container.ownerDocument.hidden) return;
    performanceDiagnostics.count('render.framesScheduled');
    this.rafId = this.renderWindow.requestAnimationFrame(() => this.render());
  }

  resumeRender(): void {
    if (this.displayWidth && this.displayHeight) this.resizeBox(this.displayWidth, this.displayHeight);
    if (!this.staticDirty && !this.activeDirty && this.damagedStrokes.size === 0) return;
    this.cancelPendingRender();
    this.requestRender();
  }

  exportThumbnail(): Promise<Blob | null> {
    return new Promise((resolve) => {
      const bounds = this.getContentBounds();
      if (bounds.width === 0 || bounds.height === 0) {
        resolve(null);
        return;
      }

      const thumbCanvas = this.staticCanvas.ownerDocument.createElement('canvas');
      const maxSize = 256;
      const scale = Math.min(maxSize / bounds.width, maxSize / bounds.height);
      thumbCanvas.width = Math.ceil(bounds.width * scale);
      thumbCanvas.height = Math.ceil(bounds.height * scale);

      const ctx = thumbCanvas.getContext('2d')!;
      ctx.scale(scale, scale);
      ctx.translate(-bounds.x, -bounds.y);
      this.renderStrokes(ctx, this.strokeManager.strokes);

      thumbCanvas.toBlob((blob) => resolve(blob));
    });
  }

  getContentBounds(strokes = this.strokeManager.strokes): Bounds {
    if (strokes.length === 0) {
      return { x: 0, y: 0, width: 0, height: 0 };
    }

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxSize = 0;

    for (const stroke of strokes) {
      if (stroke.size > maxSize) maxSize = stroke.size;
      const bounds = strokePointBounds(stroke);
      if (!bounds) continue;
      minX = Math.min(minX, bounds.x);
      minY = Math.min(minY, bounds.y);
      maxX = Math.max(maxX, bounds.x + bounds.width);
      maxY = Math.max(maxY, bounds.y + bounds.height);
    }

    if (!Number.isFinite(minX)) return { x: 0, y: 0, width: 0, height: 0 };
    const pad = maxSize / 2;
    return {
      x: minX - pad,
      y: minY - pad,
      width: (maxX - minX) + maxSize,
      height: (maxY - minY) + maxSize,
    };
  }

  /** Bounds used only for on-screen navigation and persisted display size. OCR and exports
   * continue to use getContentBounds(), which contains strokes only. */
  getViewBounds(content = this.getContentBounds()): Bounds {
    const page = pageGuideBounds(this.pageGuide);
    if (!page) return content;
    if (content.width <= 0 || content.height <= 0) return page;
    const minX = Math.min(content.x, page.x);
    const minY = Math.min(content.y, page.y);
    const maxX = Math.max(content.x + content.width, page.x + page.width);
    const maxY = Math.max(content.y + content.height, page.y + page.height);
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  }


  setCanvasSize(width: number, height: number): void {
    if (width === 0 || height === 0) return;
    const dpr = this.pixelRatio;
    const physicalWidth = width * dpr;
    const physicalHeight = height * dpr;
    if (
      this.drawingWidth === width &&
      this.drawingHeight === height &&
      this.staticCanvas.width === physicalWidth &&
      this.staticCanvas.height === physicalHeight &&
      this.activeCanvas.width === physicalWidth &&
      this.activeCanvas.height === physicalHeight
    ) return;
    this.drawingWidth = width;
    this.drawingHeight = height;
    this.staticCanvas.width = physicalWidth;
    this.staticCanvas.height = physicalHeight;
    this.activeCanvas.width = physicalWidth;
    this.activeCanvas.height = physicalHeight;
    this.staticDirty = true;
    this.activeDirty = true;
    this.requestRender();
  }

  /** Size the backing store to the display box (CSS px) and recompute the view. */
  setDisplaySize(width: number, height: number): void {
    if (width === 0 || height === 0) return;
    const dpr = this.pixelRatio;
    const physicalWidth = width * dpr;
    const physicalHeight = height * dpr;
    if (
      this.displayWidth === width &&
      this.displayHeight === height &&
      this.staticCanvas.width === physicalWidth &&
      this.staticCanvas.height === physicalHeight &&
      this.activeCanvas.width === physicalWidth &&
      this.activeCanvas.height === physicalHeight
    ) return;
    this.displayWidth = width;
    this.displayHeight = height;
    this.staticCanvas.width = physicalWidth;
    this.staticCanvas.height = physicalHeight;
    this.activeCanvas.width = physicalWidth;
    this.activeCanvas.height = physicalHeight;
    this.recomputeView();
    this.staticDirty = true;
    this.activeDirty = true;
    this.requestRender();
  }

  /**
   * Size the backing store to a CSS box and centre the content at scale 1 (no zoom).
   * Empty content centres the drawing-space origin in the box.
   */
  centerInBox(boxW: number, boxH: number): void {
    if (boxW <= 0 || boxH <= 0) return;
    this.resizeBackingStore(boxW, boxH);
    const b = this.getViewBounds();
    this.contentBounds = (b.width > 0 && b.height > 0) ? b : null;
    this.updateView(centerContentInBox({ width: boxW, height: boxH }, this.contentBounds));
    this.staticDirty = true;
    this.activeDirty = true;
    this.requestRender();
  }

  /**
   * Replace the whole view transform (used for pan and zoom). `scale` is clamped to
   * [MIN_SCALE, MAX_SCALE]. Marks both layers dirty and requests a render.
   */
  setView(view: ViewTransform): void {
    this.updateView({
      scale: Math.min(MAX_SCALE, Math.max(MIN_SCALE, view.scale)),
      offsetX: view.offsetX,
      offsetY: view.offsetY,
    });
    this.staticDirty = true;
    this.activeDirty = true;
    this.requestRender();
  }

  /** Translate the view offset by (dx, dy) display px without changing the scale. */
  panBy(dx: number, dy: number): void {
    this.view = { scale: this.view.scale, offsetX: this.view.offsetX + dx, offsetY: this.view.offsetY + dy };
    this.staticDirty = true;
    this.activeDirty = true;
    this.requestRender();
  }

  /**
   * Focal-point zoom: scale by `factor` about the box-local point (cx, cy), clamped to
   * [MIN_SCALE, MAX_SCALE], keeping the content under (cx, cy) fixed on screen.
   */
  zoomAt(factor: number, cx: number, cy: number): void {
    const scale = this.view.scale;
    const newScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale * factor));
    this.updateView({
      scale: newScale,
      offsetX: cx - (cx - this.view.offsetX) / scale * newScale,
      offsetY: cy - (cy - this.view.offsetY) / scale * newScale,
    });
    this.staticDirty = true;
    this.activeDirty = true;
    this.requestRender();
  }

  /** Zoom about the centre of the visible box. Used by toolbar controls without a cursor
   * focal point; wheel and pinch continue to call zoomAt with their own focal point. */
  zoomBy(factor: number): void {
    const width = this.displayWidth || this.drawingWidth;
    const height = this.displayHeight || this.drawingHeight;
    this.zoomAt(factor, width / 2, height / 2);
  }

  /** Resize the backing store to a CSS box without changing the view transform. */
  resizeBox(boxW: number, boxH: number): void {
    if (boxW <= 0 || boxH <= 0) return;
    if (!this.resizeBackingStore(boxW, boxH)) return;
    this.staticDirty = true;
    this.activeDirty = true;
    this.requestRender();
  }

  private resizeBackingStore(boxW: number, boxH: number): boolean {
    const dpr = this.pixelRatio;
    const physicalWidth = boxW * dpr;
    const physicalHeight = boxH * dpr;
    if (
      this.displayWidth === boxW &&
      this.displayHeight === boxH &&
      this.staticCanvas.width === physicalWidth &&
      this.staticCanvas.height === physicalHeight &&
      this.activeCanvas.width === physicalWidth &&
      this.activeCanvas.height === physicalHeight
    ) return false;
    this.displayWidth = boxW;
    this.displayHeight = boxH;
    this.staticCanvas.width = physicalWidth;
    this.staticCanvas.height = physicalHeight;
    this.activeCanvas.width = physicalWidth;
    this.activeCanvas.height = physicalHeight;
    return true;
  }

  /** Recompute the content bbox from current strokes and re-fit. Call on idle, NOT mid-stroke. */
  refitToContent(padding = 0, screenMargin = 0, maxScale = Infinity): void {
    const b = this.getViewBounds();
    this.contentBounds = (b.width > 0 && b.height > 0) ? b : null;
    this.recomputeView(padding, screenMargin, maxScale);
    this.staticDirty = true;
    this.activeDirty = true;
    this.requestRender();
  }

  /**
   * Fit content to the display box using a reference size from the caller (the file's
   * saved `width`/`height`) instead of the live content bounds.
   *
   * The reference rectangle starts at the live content origin but takes its DIMENSIONS
   * from the caller, so the scale is `min(boxW/refW, boxH/refH)` (capped by `maxScale`)
   * however much the content has grown since. The saved dimensions describe the drawing as
   * it was saved, so fitting against them gives the same scale after a save and reload:
   * existing strokes keep their on-screen size when an embed is unmounted and remounted
   * after an edit. Starting at the live origin puts the content's top-left at the same
   * screen position too, since the origin cancels out of the letterbox offset. An empty
   * drawing gets the identity view (scale 1, no offset). Like refitToContent and resizeBox,
   * call this on layout or resize only, never per stroke.
   */
  fitReferenceSize(refWidth: number, refHeight: number, padding = 0, maxScale = Infinity, screenMargin = 0): void {
    const b = this.getViewBounds();
    const hasContent = b.width > 0 && b.height > 0;
    // An empty drawing opens at 1:1. Its saved size (800x600 for a new file) says nothing about
    // its strokes yet, and fitting it would open a small node zoomed out, so the first strokes
    // would be saved larger than they were drawn.
    const reference = (hasContent && refWidth > 0 && refHeight > 0)
      ? { x: b.x, y: b.y, width: refWidth, height: refHeight }
      : null;
    this.contentBounds = reference;
    this.updateView(fitContentToBox(
      { width: this.displayWidth || this.drawingWidth, height: this.displayHeight || this.drawingHeight },
      reference,
      padding,
      maxScale,
      screenMargin,
    ));
    this.staticDirty = true;
    this.activeDirty = true;
    this.requestRender();
  }

  private recomputeView(padding = 0, screenMargin = 0, maxScale = Infinity): void {
    this.updateView(fitContentToBox(
      { width: this.displayWidth || this.drawingWidth, height: this.displayHeight || this.drawingHeight },
      this.contentBounds,
      padding,
      maxScale,
      screenMargin,
    ));
  }

  private updateView(view: ViewTransform): void {
    const scaleChanged = this.view.scale !== view.scale;
    this.view = view;
    if (scaleChanged) this.onScaleChange?.(view.scale);
  }

  /** True when every stroke lies inside the visible display box under the current view. */
  contentFitsView(): boolean {
    const b = this.getViewBounds();
    if (b.width <= 0 || b.height <= 0) return true;
    const w = this.displayWidth || this.drawingWidth;
    const h = this.displayHeight || this.drawingHeight;
    const { scale, offsetX, offsetY } = this.view;
    const l = b.x * scale + offsetX, t = b.y * scale + offsetY;
    return l >= 0 && t >= 0 && l + b.width * scale <= w && t + b.height * scale <= h;
  }

  getViewTransform(): ViewTransform {
    return { ...this.view };
  }

  /** Selection UI is transient screen state. It is rendered on the active overlay canvas and
   * is never included in stroke persistence, SVG export or OCR snapshots. */
  setSelectionOverlay(bounds: Bounds | null, marquee: Bounds | null = null, lasso: readonly SelectionPoint[] | null = null): void {
    this.selectionOverlay = {
      bounds: bounds ? { ...bounds } : null,
      marquee: marquee ? { ...marquee } : null,
      lasso,
    };
    this.activeDirty = true;
    this.requestRender();
  }

  setSelectionTransform(transform: SelectionTransform | null): void {
    this.selectionTransform = transform;
    this.staticDirty = true;
    this.requestRender();
  }

  /**
   * Map a pointer event to drawing-space coordinates. `el` must be the same element
   * whose layout size drives `setDisplaySize`. Divides by rect.width/height before
   * inverting the view transform to compensate for any CSS zoom applied by
   * Obsidian Canvas (pointer offsets are in rendered px, not layout px).
   */
  screenToDrawing(
    clientX: number,
    clientY: number,
    el: HTMLElement,
    rect = el.getBoundingClientRect(),
  ): [number, number] {
    const sx = rect.width ? el.clientWidth / rect.width : 1;
    const sy = rect.height ? el.clientHeight / rect.height : 1;
    const p = screenToContent((clientX - rect.left) * sx, (clientY - rect.top) * sy, this.view);
    return [p.x, p.y];
  }

  private cancelPendingRender(): void {
    if (this.rafId !== 0) {
      this.renderWindow.cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  destroy(): void {
    this.cancelPendingRender();
    this.paths.clear();
    this.staticCanvas.remove();
    this.activeCanvas.remove();
  }

  /** Device pixel clip for stable ink, including antialiasing around the old and new paths. */
  private damageRegion(): Bounds | undefined {
    const { scale, offsetX, offsetY } = this.view;
    const dpr = this.pixelRatio;
    let left = this.staticCanvas.width;
    let top = this.staticCanvas.height;
    let right = 0;
    let bottom = 0;
    for (const stroke of this.damagedStrokes) {
      if (stroke.points.length === 0) continue;
      let bounds = this.strokeOutlineBounds(stroke);
      if (!bounds) {
        this.strokePath(strokeTranslation(stroke)?.source ?? stroke);
        bounds = this.strokeOutlineBounds(stroke);
      }
      if (!bounds) return undefined;
      left = Math.min(left, Math.floor((bounds.x * scale + offsetX) * dpr) - 2);
      top = Math.min(top, Math.floor((bounds.y * scale + offsetY) * dpr) - 2);
      right = Math.max(right, Math.ceil(((bounds.x + bounds.width) * scale + offsetX) * dpr) + 2);
      bottom = Math.max(bottom, Math.ceil(((bounds.y + bounds.height) * scale + offsetY) * dpr) + 2);
    }
    const x = Math.max(0, left);
    const y = Math.max(0, top);
    return {
      x, y,
      width: Math.min(this.staticCanvas.width, right) - x,
      height: Math.min(this.staticCanvas.height, bottom) - y,
    };
  }

  private renderStatic(region?: Bounds): void {
    const ctx = this.staticCtx;
    const area = region ?? { x: 0, y: 0, width: this.staticCanvas.width, height: this.staticCanvas.height };
    const dpr = this.pixelRatio;
    const { scale, offsetX, offsetY } = this.view;
    const drawArea = {
      x: (area.x / dpr - offsetX - 2) / scale,
      y: (area.y / dpr - offsetY - 2) / scale,
      width: (area.width / dpr + 4) / scale,
      height: (area.height / dpr + 4) / scale,
    };
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (region) {
      ctx.beginPath();
      ctx.rect(area.x, area.y, area.width, area.height);
      ctx.clip();
    }
    ctx.clearRect(area.x, area.y, area.width, area.height);
    const applyView = (preview?: ViewTransform, dx = 0, dy = 0) => {
      const localScale = preview?.scale ?? 1;
      const factor = dpr * scale * localScale;
      const x = dpr * (offsetX + scale * ((preview?.offsetX ?? 0) + dx * localScale));
      const y = dpr * (offsetY + scale * ((preview?.offsetY ?? 0) + dy * localScale));
      ctx.setTransform(factor, 0, 0, factor, x, y);
    };
    const preview = this.selectionTransform;
    const previewArea = preview ? {
      ...screenToContent(drawArea.x, drawArea.y, preview.view),
      width: drawArea.width / preview.view.scale,
      height: drawArea.height / preview.view.scale,
    } : drawArea;
    const paint = (tool: Stroke['tool']) => {
      let strokeView: ViewTransform | undefined;
      let lastX = NaN, lastY = NaN;
      const setOffset = (dx: number, dy: number) => {
        if (dx === lastX && dy === lastY) return;
        lastX = dx;
        lastY = dy;
        applyView(strokeView, dx, dy);
      };
      for (const stroke of this.strokeManager.strokes) {
        if (stroke.tool !== tool) continue;
        const nextView = preview?.ids.has(stroke.id) ? preview.view : undefined;
        if (nextView !== strokeView) {
          strokeView = nextView;
          lastX = NaN;
          lastY = NaN;
        }
        this.renderSingleStroke(ctx, stroke, strokeView ? previewArea : drawArea, setOffset);
      }
    };
    paint('pen');
    ctx.globalCompositeOperation = 'destination-over';
    paint('highlighter');
    applyView();
    this.renderPageGuide(ctx);

    ctx.restore();
  }

  private renderPageGuide(ctx: CanvasRenderingContext2D): void {
    const guide = this.pageGuide;
    const bounds = pageGuideBounds(guide);
    if (!guide || !bounds) return;
    ctx.globalCompositeOperation = 'destination-over';
    ctx.globalAlpha = 0.62;
    ctx.strokeStyle = '#8ab4d6';
    ctx.lineWidth = 1 / this.view.scale;
    ctx.setLineDash([]);
    const dotted = guide.ruling === 'dotted';
    for (const line of pageGuideLines(guide)) {
      if (line.kind === 'ruling') {
        ctx.globalAlpha = 0.3;
        ctx.setLineDash(dotted ? [1 / this.view.scale, 4 / this.view.scale] : []);
      } else {
        ctx.globalAlpha = 0.62;
        ctx.setLineDash([]);
      }
      ctx.beginPath();
      ctx.moveTo(line.x1, line.y1);
      ctx.lineTo(line.x2, line.y2);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    if (guide.mode === 'a4-cornell' || guide.mode === 'letter-cornell') {
      const margin = Math.min(bounds.width, bounds.height) * guide.cornell.margin;
      const innerHeight = bounds.height - margin * 2;
      const headerY = margin + innerHeight * guide.cornell.header;
      const summaryY = bounds.height - margin - innerHeight * guide.cornell.summary;
      const cueX = margin + (bounds.width - margin * 2) * guide.cornell.cue;
      ctx.globalAlpha = 0.5;
      ctx.fillStyle = '#8ab4d6';
      ctx.font = `${12 / this.view.scale}px sans-serif`;
      ctx.fillText('Encabezado', margin + 8 / this.view.scale, margin + 18 / this.view.scale);
      ctx.fillText('Claves', margin + 8 / this.view.scale, headerY + 18 / this.view.scale);
      ctx.fillText('Apuntes', cueX + 8 / this.view.scale, headerY + 18 / this.view.scale);
      ctx.fillText('Resumen', margin + 8 / this.view.scale, summaryY + 18 / this.view.scale);
    }
    ctx.globalAlpha = 1;
    ctx.setLineDash([]);
  }

  private renderActive(): void {
    const ctx = this.activeCtx;
    const w = this.activeCanvas.width;
    const h = this.activeCanvas.height;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.restore();

    if (
      this.activePoints.length < 1 &&
      !this.selectionOverlay.bounds &&
      !this.selectionOverlay.marquee &&
      !this.selectionOverlay.lasso
    ) return;

    const dpr = this.pixelRatio;
    ctx.save();
    ctx.setTransform(dpr * this.view.scale, 0, 0, dpr * this.view.scale, dpr * this.view.offsetX, dpr * this.view.offsetY);

    if (this.activePoints.length > 0) {
      ctx.globalAlpha = this.toolManager.activeOpacity;
      ctx.fillStyle = this.toolManager.activeColor;
      const size = this.toolManager.activeSize;
      if (this.activeInk) {
        ctx.fill(this.precisionPreview(size, this.activeInk));
      } else {
        ctx.fill(this.makePath(classicOutline(this.activePoints, size, this.activeHasPressure)));
      }
    }

    this.renderSelectionOverlay(ctx);

    ctx.restore();
  }

  private precisionPreview(size: number, style: PrecisionInk): Path2D {
    const hasPressure = this.activeHasPressure;
    let live = this.liveInkPath;
    if (!live || live.size !== size || live.hasPressure !== hasPressure) {
      this.liveInkPath = live = { size, hasPressure, prefix: new Path2D(), count: 0 };
    }
    // Only the last sample lacks its next neighbour. Keep it provisional, but
    // paint it now so the visible endpoint follows the pen without a sample of lag.
    const stableCount = this.activePoints.length - 1;
    tracePrecisionInk(live.prefix, this.activePoints, size, hasPressure, style, live.count, stableCount);
    live.count = stableCount;
    const path = new Path2D(live.prefix);
    tracePrecisionInk(path, this.activePoints, size, hasPressure, style, stableCount);
    return path;
  }

  private renderSelectionOverlay(ctx: CanvasRenderingContext2D): void {
    const drawBox = (bounds: Bounds, dashed: boolean): void => {
      ctx.beginPath();
      ctx.moveTo(bounds.x, bounds.y);
      ctx.lineTo(bounds.x + bounds.width, bounds.y);
      ctx.lineTo(bounds.x + bounds.width, bounds.y + bounds.height);
      ctx.lineTo(bounds.x, bounds.y + bounds.height);
      ctx.closePath();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = '#4da3ff';
      ctx.lineWidth = 1.5 / this.view.scale;
      ctx.setLineDash(dashed ? [6 / this.view.scale, 4 / this.view.scale] : []);
      ctx.stroke();
    };
    if (this.selectionOverlay.marquee) drawBox(this.selectionOverlay.marquee, true);
    const lasso = this.selectionOverlay.lasso;
    if (lasso?.length) {
      ctx.beginPath();
      ctx.moveTo(lasso[0].x, lasso[0].y);
      for (let i = 1; i < lasso.length; i++) ctx.lineTo(lasso[i].x, lasso[i].y);
      ctx.closePath();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = '#4da3ff';
      ctx.lineWidth = 1.5 / this.view.scale;
      ctx.setLineDash([6 / this.view.scale, 4 / this.view.scale]);
      ctx.stroke();
    }
    const selectionBounds = this.selectionOverlay.bounds;
    if (!selectionBounds) {
      ctx.setLineDash([]);
      return;
    }
    const bounds = selectionHandleBounds(selectionBounds, this.view.scale);
    drawBox(bounds, false);
    const handleSize = 8 / this.view.scale;
    const half = handleSize / 2;
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#4da3ff';
    ctx.lineWidth = 1.5 / this.view.scale;
    for (const [x, y] of [
      [bounds.x, bounds.y],
      [bounds.x + bounds.width, bounds.y],
      [bounds.x + bounds.width, bounds.y + bounds.height],
      [bounds.x, bounds.y + bounds.height],
    ]) {
      ctx.fillRect(x - half, y - half, handleSize, handleSize);
      ctx.strokeRect(x - half, y - half, handleSize, handleSize);
    }
    ctx.setLineDash([]);
  }

  private renderStrokes(ctx: CanvasRenderingContext2D, strokes: Stroke[]): void {
    const penStrokes = strokes.filter(s => s.tool === 'pen');
    const highlighterStrokes = strokes.filter(s => s.tool === 'highlighter');

    for (const stroke of penStrokes) {
      this.renderSingleStroke(ctx, stroke);
    }

    for (const stroke of highlighterStrokes) {
      this.renderSingleStroke(ctx, stroke);
    }
  }

  private renderSingleStroke(
    ctx: CanvasRenderingContext2D, stroke: Stroke, area?: Bounds, setOffset?: (dx: number, dy: number) => void,
  ): void {
    if (stroke.points.length < 1) return;
    const translation = strokeTranslation(stroke);
    const bounds = area && this.strokeOutlineBounds(stroke);
    if (area && bounds && !intersects(area, bounds)) return;
    const path = this.strokePath(translation?.source ?? stroke);
    const computedBounds = area && (bounds ?? this.strokeOutlineBounds(stroke));
    if (area && computedBounds && !intersects(area, computedBounds)) return;
    ctx.globalAlpha = stroke.opacity;
    ctx.fillStyle = stroke.color;
    if (setOffset) {
      setOffset(translation?.dx ?? 0, translation?.dy ?? 0);
    } else if (translation) {
      ctx.save();
      ctx.translate(translation.dx, translation.dy);
      ctx.fill(path);
      ctx.restore();
      return;
    }
    ctx.fill(path);
  }

  private strokeOutlineBounds(stroke: Stroke): Bounds | undefined {
    const known = this.outlineBounds.get(stroke.points);
    if (known) return known;
    const translation = strokeTranslation(stroke);
    const source = translation?.source ?? stroke;
    const bounds = this.outlineBounds.get(source.points);
    if (!bounds || !translation) return bounds;
    const moved = { ...bounds, x: bounds.x + translation.dx, y: bounds.y + translation.dy };
    this.outlineBounds.set(stroke.points, moved);
    return moved;
  }

  private strokePath(stroke: Stroke): Path2D {
    const cached = this.paths.get(stroke.points);
    if (cached) {
      this.paths.delete(stroke.points);
      this.paths.set(stroke.points, cached);
      return cached.path;
    }

    if (stroke.ink) {
      const path = new Path2D();
      tracePrecisionInk(path, stroke.points, stroke.size, stroke.hasPressure, stroke.ink);
      this.cachePrecisionPath(stroke, path);
      return path;
    }
    const outlinePoints = classicOutline(stroke.points, stroke.size, stroke.hasPressure);

    const path = this.makePath(outlinePoints);
    if (!this.outlineBounds.has(stroke.points) && outlinePoints.length > 0) {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const [x, y] of outlinePoints) {
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
      if (Number.isFinite(minX + minY + maxX + maxY)) {
        this.outlineBounds.set(stroke.points, { x: minX, y: minY, width: maxX - minX, height: maxY - minY });
      }
    }
    this.cachePath(stroke, path, outlinePoints.length);
    return path;
  }

  private cachePrecisionPath(stroke: Stroke, path: Path2D): void {
    const bounds = strokeBounds(stroke);
    if (bounds) this.outlineBounds.set(stroke.points, bounds);
    this.cachePath(stroke, path, stroke.points.length * 8);
  }

  private cachePath(stroke: Stroke, path: Path2D, cost: number): void {
    if (cost <= PATH_POINT_BUDGET) {
      while (this.pathPoints + cost > PATH_POINT_BUDGET || this.paths.size >= PATH_COUNT_LIMIT) {
        const oldest = this.paths.keys().next().value!;
        this.pathPoints -= this.paths.get(oldest)!.cost;
        this.paths.delete(oldest);
      }
      this.paths.set(stroke.points, { path, cost });
      this.pathPoints += cost;
    }
  }

  private makePath(points: number[][]): Path2D {
    const path = new Path2D();
    if (points.length === 0) return path;

    if (points.length < 3) {
      path.moveTo(points[0][0], points[0][1]);
      for (let i = 1; i < points.length; i++) {
        path.lineTo(points[i][0], points[i][1]);
      }
    } else {
      path.moveTo(points[0][0], points[0][1]);

      let midX = (points[0][0] + points[1][0]) / 2;
      let midY = (points[0][1] + points[1][1]) / 2;
      path.lineTo(midX, midY);

      for (let i = 1; i < points.length - 1; i++) {
        const nextMidX = (points[i][0] + points[i + 1][0]) / 2;
        const nextMidY = (points[i][1] + points[i + 1][1]) / 2;
        path.quadraticCurveTo(points[i][0], points[i][1], nextMidX, nextMidY);
      }

      const last = points[points.length - 1];
      path.lineTo(last[0], last[1]);
    }

    path.closePath();
    return path;
  }
}
