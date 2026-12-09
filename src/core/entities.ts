import type { PageGuide } from './page-guide';
import { DEFAULT_PAGE_GUIDE, clonePageGuide, pageSize, validatePageGuide } from './page-guide';
import { readPrecisionInk, type PrecisionInk } from './precision-ink';

/** Native Aether Ink document format. Keeps the Obsidian Blackboard schema (v3). */
export const FILE_EXTENSION = 'blackboard';
export type Point = [number, number, number];

export interface Background {
  type: 'blank' | 'dot-grid' | 'line-grid' | 'square-grid';
  color: string;
  grid: boolean;
  gridSize: number;
}

export interface Stroke {
  id: string;
  /** Optional persistent selection group. Geometry and rendering remain stroke-local. */
  groupId?: string;
  tool: 'pen' | 'highlighter';
  color: string;
  size: number;
  opacity: number;
  readonly points: readonly Point[];
  hasPressure: boolean;
  /** Omitted on classic strokes and on older Blackboard files. */
  ink?: PrecisionInk;
  timestamp: number;
}

export interface ToolState {
  activeTool: 'selection' | 'pen' | 'highlighter' | 'eraser';
  penColor: string;
  penSize: number;
  highlighterColor: string;
  highlighterSize: number;
  eraserSize: number;
}

export const DEFAULT_TOOL_STATE: ToolState = {
  activeTool: 'pen',
  penColor: '#ffffff',
  penSize: 2,
  highlighterColor: '#ffff00',
  highlighterSize: 22,
  eraserSize: 8,
};

export type StrokeAction =
  | { type: 'add'; stroke: Stroke }
  | { type: 'delete'; strokeId: string; stroke: Stroke }
  | { type: 'move'; strokeIds: string[]; dx: number; dy: number }
  | { type: 'clear'; strokes: Stroke[] };

export interface BlackboardFile {
  version: number;
  /** Content bounding-box width, cached on save (recomputable from strokes). */
  width: number;
  /** Content bounding-box height, cached on save (recomputable from strokes). */
  height: number;
  strokes: Stroke[];
  background: { color: string };
  /** Cached drawing-space content bounding box (recomputable from strokes). */
  contentBounds?: { x: number; y: number; width: number; height: number };
  /** Optional per-board visual page guide. Absent means a legacy unrestricted board. */
  pageGuide?: PageGuide;
}

/** Eight color-popover shortcuts, in display order. */
export const DEFAULT_PALETTE_COLORS = [
  '#000000', '#ffffff', '#ff0000', '#0000ff', '#00ff00', '#ffff00', '#ffa500', '#800080',
];

export function createDefaultFile(): BlackboardFile {
  const size = pageSize(DEFAULT_PAGE_GUIDE.mode)!;
  return {
    version: 3,
    width: size.width,
    height: size.height,
    strokes: [],
    background: { color: 'transparent' },
    pageGuide: clonePageGuide(DEFAULT_PAGE_GUIDE),
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null;

export function validateFileData(raw: unknown): BlackboardFile | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.version !== 'number') return null;
  if (!Array.isArray(raw.strokes)) return null;

  const strokes = raw.strokes
    .filter((s: unknown): s is Stroke =>
      isRecord(s) && typeof s.id === 'string' &&
      Array.isArray(s.points) &&
      typeof s.color === 'string' &&
      typeof s.tool === 'string'
    )
    .map((stroke) => {
      const sanitized = { ...stroke };
      if (sanitized.ink !== undefined) {
        const ink = readPrecisionInk(sanitized.ink);
        if (ink) sanitized.ink = ink;
        else delete sanitized.ink;
      }
      if (
        typeof sanitized.groupId !== 'string' ||
        sanitized.groupId.length === 0 ||
        sanitized.groupId.length > 128
      ) {
        delete sanitized.groupId;
      }
      return sanitized;
    });

  const result: BlackboardFile = {
    version: raw.version,
    width: (typeof raw.width === 'number' && raw.width > 0) ? raw.width : 800,
    height: (typeof raw.height === 'number' && raw.height > 0) ? raw.height : 600,
    strokes,
    background: isRecord(raw.background) && typeof raw.background.color === 'string'
      ? { color: raw.background.color }
      : { color: 'transparent' },
  };
  if (isRecord(raw.contentBounds)) {
    const cb = raw.contentBounds;
    if (typeof cb.x === 'number' && typeof cb.y === 'number' &&
        typeof cb.width === 'number' && cb.width >= 0 &&
        typeof cb.height === 'number' && cb.height >= 0) {
      result.contentBounds = { x: cb.x, y: cb.y, width: cb.width, height: cb.height };
    }
  }
  const pageGuide = validatePageGuide(raw.pageGuide);
  if (pageGuide) result.pageGuide = pageGuide;
  return result;
}
