import type { Bounds } from './geometry';

/**
 * Drawing coordinates are logical units, independent of monitor pixels and devicePixelRatio.
 * Physical page formats use four logical units per millimetre, preserving exact A4 and Letter
 * proportions without claiming that one on-screen CSS pixel is one millimetre.
 */
export const PAGE_UNITS_PER_MM = 4;

export type PageGuideMode =
  | 'free'
  | 'a4-portrait'
  | 'letter-portrait'
  | 'a4-cornell'
  | 'letter-cornell';

/** Ruling is independent from page size and Cornell geometry. */
export type PageRuling = 'none' | 'lined' | 'grid' | 'dotted';

export interface CornellProportions {
  /** Fraction of page height reserved for the heading. */
  header: number;
  /** Fraction of usable width reserved for cues. */
  cue: number;
  /** Fraction of page height reserved for the summary. */
  summary: number;
  /** Inset from every page edge as a fraction of the shorter side. */
  margin: number;
}

export interface PageGuide {
  mode: PageGuideMode;
  visible: boolean;
  /** Absent on guides written before ruling existed; treated as `none`. */
  ruling?: PageRuling;
  cornell: CornellProportions;
}

export const DEFAULT_CORNELL_PROPORTIONS: CornellProportions = {
  header: 0.12,
  cue: 0.28,
  summary: 0.18,
  margin: 0.05,
};

export const DEFAULT_PAGE_GUIDE: PageGuide = {
  mode: 'a4-cornell',
  visible: true,
  cornell: { ...DEFAULT_CORNELL_PROPORTIONS },
};

const MODES = new Set<PageGuideMode>([
  'free',
  'a4-portrait',
  'letter-portrait',
  'a4-cornell',
  'letter-cornell',
]);

const RULINGS = new Set<PageRuling>(['none', 'lined', 'grid', 'dotted']);

function finiteRatio(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
}

export function clonePageGuide(guide: PageGuide): PageGuide {
  return {
    mode: guide.mode,
    visible: guide.visible,
    ruling: guide.ruling ?? 'none',
    cornell: { ...guide.cornell },
  };
}

export function validatePageGuide(raw: unknown): PageGuide | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const value = raw as Record<string, unknown>;
  if (typeof value.mode !== 'string' || !MODES.has(value.mode as PageGuideMode)) return undefined;
  const cornell = typeof value.cornell === 'object' && value.cornell !== null
    ? value.cornell as Record<string, unknown>
    : {};
  return {
    mode: value.mode as PageGuideMode,
    visible: typeof value.visible === 'boolean' ? value.visible : true,
    ruling: typeof value.ruling === 'string' && RULINGS.has(value.ruling as PageRuling)
      ? value.ruling as PageRuling : 'none',
    cornell: {
      header: finiteRatio(cornell.header, DEFAULT_CORNELL_PROPORTIONS.header, 0.06, 0.25),
      cue: finiteRatio(cornell.cue, DEFAULT_CORNELL_PROPORTIONS.cue, 0.15, 0.45),
      summary: finiteRatio(cornell.summary, DEFAULT_CORNELL_PROPORTIONS.summary, 0.1, 0.3),
      margin: finiteRatio(cornell.margin, DEFAULT_CORNELL_PROPORTIONS.margin, 0.02, 0.12),
    },
  };
}

export function pageSize(mode: PageGuideMode): { width: number; height: number } | null {
  if (mode === 'free') return null;
  const letter = mode === 'letter-portrait' || mode === 'letter-cornell';
  return letter
    ? { width: 215.9 * PAGE_UNITS_PER_MM, height: 279.4 * PAGE_UNITS_PER_MM }
    : { width: 210 * PAGE_UNITS_PER_MM, height: 297 * PAGE_UNITS_PER_MM };
}

export function pageGuideBounds(guide: PageGuide | undefined): Bounds | null {
  if (!guide?.visible) return null;
  const size = pageSize(guide.mode);
  return size ? { x: 0, y: 0, ...size } : null;
}

export interface GuideLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  kind: 'page' | 'margin' | 'section' | 'ruling';
}

/** Pure guide geometry used by the renderer and tests. */
export function pageGuideLines(guide: PageGuide | undefined): GuideLine[] {
  const bounds = pageGuideBounds(guide);
  if (!bounds || !guide) return [];
  const { width, height } = bounds;
  const lines: GuideLine[] = [
    { x1: 0, y1: 0, x2: width, y2: 0, kind: 'page' },
    { x1: width, y1: 0, x2: width, y2: height, kind: 'page' },
    { x1: width, y1: height, x2: 0, y2: height, kind: 'page' },
    { x1: 0, y1: height, x2: 0, y2: 0, kind: 'page' },
  ];
  const margin = Math.min(width, height) * guide.cornell.margin;
  lines.push(
    { x1: margin, y1: margin, x2: width - margin, y2: margin, kind: 'margin' },
    { x1: width - margin, y1: margin, x2: width - margin, y2: height - margin, kind: 'margin' },
    { x1: width - margin, y1: height - margin, x2: margin, y2: height - margin, kind: 'margin' },
    { x1: margin, y1: height - margin, x2: margin, y2: margin, kind: 'margin' },
  );
  const ruling = guide.ruling ?? 'none';
  if (ruling !== 'none') {
    // Ruling is a guide only: it never enters strokes, geometry or OCR.
    const step = Math.min(width, height) * 0.045;
    for (let y = margin + step; y < height - margin - 0.5; y += step) {
      lines.push({ x1: margin, y1: y, x2: width - margin, y2: y, kind: 'ruling' });
    }
    if (ruling === 'grid') {
      for (let x = margin + step; x < width - margin - 0.5; x += step) {
        lines.push({ x1: x, y1: margin, x2: x, y2: height - margin, kind: 'ruling' });
      }
    }
  }
  if (guide.mode !== 'a4-cornell' && guide.mode !== 'letter-cornell') return lines;

  const innerLeft = margin;
  const innerRight = width - margin;
  const innerTop = margin;
  const innerBottom = height - margin;
  const usableHeight = innerBottom - innerTop;
  const headerY = innerTop + usableHeight * guide.cornell.header;
  const summaryY = innerBottom - usableHeight * guide.cornell.summary;
  const cueX = innerLeft + (innerRight - innerLeft) * guide.cornell.cue;
  lines.push(
    { x1: innerLeft, y1: headerY, x2: innerRight, y2: headerY, kind: 'section' },
    { x1: innerLeft, y1: summaryY, x2: innerRight, y2: summaryY, kind: 'section' },
    { x1: cueX, y1: headerY, x2: cueX, y2: summaryY, kind: 'section' },
  );
  return lines;
}
