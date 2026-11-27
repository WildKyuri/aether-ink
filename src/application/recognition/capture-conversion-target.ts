import type { BlackboardFile, Stroke } from '../../domain/entities';
import type { ConversionScope, ConversionTarget } from '../../domain/recognition';
import { boundsForStrokeIds, cloneStrokes } from '../../domain/selection-geometry';

function cloneFile(file: BlackboardFile): BlackboardFile {
  return {
    ...file,
    strokes: cloneStrokes(file.strokes),
    background: { ...file.background },
    contentBounds: file.contentBounds ? { ...file.contentBounds } : undefined,
    pageGuide: file.pageGuide
      ? {
          ...file.pageGuide,
          cornell: { ...file.pageGuide.cornell },
        }
      : undefined,
  };
}

function freezeStroke(stroke: Stroke): void {
  for (const point of stroke.points) Object.freeze(point);
  Object.freeze(stroke.points);
  Object.freeze(stroke);
}

function freezeFile(file: BlackboardFile): BlackboardFile {
  for (const stroke of file.strokes) freezeStroke(stroke);
  Object.freeze(file.strokes);
  if (file.background) Object.freeze(file.background);
  if (file.contentBounds) Object.freeze(file.contentBounds);
  if (file.pageGuide?.cornell) Object.freeze(file.pageGuide.cornell);
  if (file.pageGuide) Object.freeze(file.pageGuide);
  return Object.freeze(file);
}

/**
 * Capture all live surface data before the first modal or asynchronous OCR step. Selection
 * changes, tab switches and surface teardown after this call cannot alter the conversion input.
 */
export function captureConversionTarget(
  target: ConversionTarget,
  scope: ConversionScope,
): ConversionTarget | null {
  const sourcePath = target.getSourcePath();
  const source = scope === 'selection'
    ? target.getSelectionFile?.() ?? null
    : target.getFile();
  if (!source || source.strokes.length === 0) return null;
  const file = cloneFile(source);
  if (scope === 'selection') {
    const bounds = boundsForStrokeIds(file.strokes, new Set(file.strokes.map((stroke) => stroke.id)));
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) return null;
    file.width = Math.max(1, bounds.width);
    file.height = Math.max(1, bounds.height);
    file.contentBounds = { ...bounds };
  }
  freezeFile(file);
  const destination = target.getDestinationNotePath?.() ?? null;
  return Object.freeze({
    getSourcePath: () => sourcePath,
    getFile: () => file,
    getScope: () => scope,
    getDestinationNotePath: () => destination,
  });
}
