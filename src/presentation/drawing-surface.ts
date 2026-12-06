import type { DrawingEngine } from '../infrastructure/canvas-renderer';
import type { PageGuide } from '../domain/page-guide';

export type ToolName = 'selection' | 'pen' | 'highlighter' | 'eraser';

/**
 * The contract the global floating toolbar drives. Implemented by each drawing
 * surface (the standalone BlackboardView and every Markdown or Canvas embed) over its engine,
 * so one shared toolbar can control whichever drawing is currently active.
 */
export interface DrawingSurface {
  setTool(tool: ToolName): void;
  setColor(color: string): void;
  setSize(size: number): void;
  undo(): void;
  redo(): void;
  /** Remove every stroke (undoable). Backs the toolbar's clear-all button. */
  clearAll(): void;
  /** Optional view navigation. Embeds omit these so zoom remains owned by Obsidian Canvas. */
  zoomIn?(): void;
  zoomOut?(): void;
  resetView?(): void;
  setPageGuide?(guide: PageGuide): void;
  readonly pageGuide?: PageGuide;
  canGroupSelection?(): boolean;
  canUngroupSelection?(): boolean;
  hasSelection?(): boolean;
  groupSelection?(): boolean;
  ungroupSelection?(): boolean;
  readonly activeTool: ToolName;
  readonly activeColor: string;
  readonly activeSize: number;
  /** Pen color regardless of the active tool, so the toolbar can tint the pen glyph. */
  readonly penColor: string;
  /** Highlighter color regardless of the active tool, so the toolbar can tint its glyph. */
  readonly highlighterColor: string;
  canUndo(): boolean;
  canRedo(): boolean;
  /** Settle transient pointer state when the workspace routes away from this surface. */
  interruptInput?(): void;
}

/** Build a DrawingSurface backed by a DrawingEngine + a save callback. */
export function engineSurface(
  engine: DrawingEngine,
  save: () => void,
  viewControls?: Pick<Required<DrawingSurface>, 'zoomIn' | 'zoomOut' | 'resetView'>,
  onToolChange?: (tool: ToolName) => void,
  onHistoryApplied?: () => void,
  selectionActions?: Pick<
    Required<DrawingSurface>,
    'canGroupSelection' | 'canUngroupSelection' | 'hasSelection' | 'groupSelection' | 'ungroupSelection'
  >,
): DrawingSurface {
  return {
    setTool: (t) => { engine.toolManager.setTool(t); onToolChange?.(t); },
    setColor: (c) => engine.toolManager.setColor(c),
    setSize: (s) => engine.toolManager.setSize(s),
    undo: () => { engine.strokeManager.undo(); engine.staticDirty = true; engine.requestRender(); onHistoryApplied?.(); save(); },
    redo: () => { engine.strokeManager.redo(); engine.staticDirty = true; engine.requestRender(); onHistoryApplied?.(); save(); },
    clearAll: () => { engine.strokeManager.clearAll(); engine.staticDirty = true; engine.requestRender(); onHistoryApplied?.(); save(); },
    setPageGuide: (guide) => { engine.setPageGuide?.(guide); save(); },
    ...(selectionActions ?? {}),
    ...(viewControls ?? {}),
    get activeTool() { return engine.toolManager.activeTool; },
    get activeColor() { return engine.toolManager.activeColor; },
    get activeSize() { return engine.toolManager.activeSize; },
    get penColor() { return engine.toolManager.penColor; },
    get highlighterColor() { return engine.toolManager.highlighterColor; },
    get pageGuide() { return engine.getPageGuide?.(); },
    canUndo: () => engine.strokeManager.canUndo(),
    canRedo: () => engine.strokeManager.canRedo(),
  };
}
