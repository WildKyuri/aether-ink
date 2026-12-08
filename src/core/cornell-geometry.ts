import type { Bounds } from './geometry';
import type { PageGuide } from './page-guide';
import { pageSize } from './page-guide';
import type { CornellGeometry, CornellRegionKind, Rect } from './recognition';

function rect(x: number, y: number, width: number, height: number): Rect {
  return {
    x,
    y,
    width: Math.max(0, width),
    height: Math.max(0, height),
  };
}

function centerX(bounds: Bounds | Rect): number {
  return bounds.x + bounds.width / 2;
}

function centerY(bounds: Bounds | Rect): number {
  return bounds.y + bounds.height / 2;
}

function intersectionArea(a: Rect, b: Rect): number {
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  return Math.max(0, right - left) * Math.max(0, bottom - top);
}

function area(value: Rect): number {
  return Math.max(0, value.width) * Math.max(0, value.height);
}

/**
 * Cornell geometry is derived from the same page guide that Blackboard paints. It deliberately
 * ignores `visible`: hiding the guide only hides its lines, it does not turn a Cornell page into
 * a free canvas.
 */
export function buildCornellGeometry(guide: PageGuide | undefined): CornellGeometry | null {
  if (!guide || (guide.mode !== 'a4-cornell' && guide.mode !== 'letter-cornell')) return null;
  const size = pageSize(guide.mode);
  if (!size) return null;
  const page = rect(0, 0, size.width, size.height);
  const margin = Math.min(page.width, page.height) * guide.cornell.margin;
  const inner = rect(margin, margin, page.width - margin * 2, page.height - margin * 2);
  const headerDividerY = inner.y + inner.height * guide.cornell.header;
  const summaryDividerY = inner.y + inner.height * (1 - guide.cornell.summary);
  const cueDividerX = inner.x + inner.width * guide.cornell.cue;
  return Object.freeze({
    mode: guide.mode,
    page: Object.freeze(page),
    inner: Object.freeze(inner),
    header: Object.freeze(rect(inner.x, inner.y, inner.width, headerDividerY - inner.y)),
    cue: Object.freeze(rect(inner.x, headerDividerY, cueDividerX - inner.x, summaryDividerY - headerDividerY)),
    notes: Object.freeze(rect(cueDividerX, headerDividerY, inner.x + inner.width - cueDividerX, summaryDividerY - headerDividerY)),
    summary: Object.freeze(rect(inner.x, summaryDividerY, inner.width, inner.y + inner.height - summaryDividerY)),
    margin,
    headerDividerY,
    summaryDividerY,
    cueDividerX,
  });
}

export interface CornellRectClassification {
  readonly region: CornellRegionKind;
  /** Fraction of the rectangle covered by its primary region. */
  readonly confidence: number;
  /** True when the rectangle crosses a Cornell divider or lies outside the usable page. */
  readonly ambiguous: boolean;
}

export function classifyCornellRect(
  geometry: CornellGeometry | undefined,
  bounds: Bounds | Rect,
): CornellRectClassification {
  if (!geometry) {
    return { region: 'notes', confidence: 1, ambiguous: false };
  }
  const regions: ReadonlyArray<{ kind: Exclude<CornellRegionKind, 'margin'>; rect: Rect }> = [
    { kind: 'header', rect: geometry.header },
    { kind: 'cue', rect: geometry.cue },
    { kind: 'notes', rect: geometry.notes },
    { kind: 'summary', rect: geometry.summary },
  ];
  const cx = centerX(bounds);
  const cy = centerY(bounds);
  let primary: Exclude<CornellRegionKind, 'margin'> | 'margin' = 'margin';
  if (cx >= geometry.inner.x && cx <= geometry.inner.x + geometry.inner.width &&
      cy >= geometry.inner.y && cy <= geometry.inner.y + geometry.inner.height) {
    if (cy < geometry.headerDividerY) primary = 'header';
    else if (cy >= geometry.summaryDividerY) primary = 'summary';
    else primary = cx < geometry.cueDividerX ? 'cue' : 'notes';
  }

  const total = area(bounds);
  let best = 0;
  for (const entry of regions) {
    best = Math.max(best, total > 0 ? intersectionArea(bounds, entry.rect) / total : 0);
  }

  // A block that visibly straddles two regions is reported as ambiguous even if its centre
  // happens to fall on one side. The preview lets the user correct it instead of guessing.
  let ambiguous = primary === 'margin';
  const leftOfCue = bounds.x < geometry.cueDividerX;
  const rightOfCue = bounds.x + bounds.width > geometry.cueDividerX;
  if (cy >= geometry.headerDividerY && cy < geometry.summaryDividerY && leftOfCue && rightOfCue) {
    ambiguous = true;
  }
  if (bounds.y < geometry.headerDividerY && bounds.y + bounds.height > geometry.headerDividerY) {
    ambiguous = true;
  }
  if (bounds.y < geometry.summaryDividerY && bounds.y + bounds.height > geometry.summaryDividerY) {
    ambiguous = true;
  }
  return { region: primary, confidence: total > 0 ? Math.min(1, best) : 0, ambiguous };
}

/** True when a point lies inside the page and outside every usable Cornell region. */
export function isCornellMargin(geometry: CornellGeometry | undefined, x: number, y: number): boolean {
  if (!geometry) return false;
  return x < geometry.inner.x || x > geometry.inner.x + geometry.inner.width ||
    y < geometry.inner.y || y > geometry.inner.y + geometry.inner.height;
}
