import type {
  CornellBlock,
  CornellGeometry,
  CornellRegionKind,
  Rect,
  RecognitionSnapshot,
  SnapshotStroke,
} from '../../domain/recognition';
import { classifyCornellRect } from '../../domain/cornell-geometry';

interface Box extends Rect {
  readonly stroke: SnapshotStroke;
}

function strokeBox(stroke: SnapshotStroke): Box {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const point of stroke.points) {
    minX = Math.min(minX, point[0]);
    minY = Math.min(minY, point[1]);
    maxX = Math.max(maxX, point[0]);
    maxY = Math.max(maxY, point[1]);
  }
  if (!Number.isFinite(minX)) {
    return { stroke, x: 0, y: 0, width: 0, height: 0 };
  }
  const pad = stroke.size / 2;
  return {
    stroke,
    x: minX - pad,
    y: minY - pad,
    width: Math.max(0, maxX - minX + stroke.size),
    height: Math.max(0, maxY - minY + stroke.size),
  };
}

function union(boxes: readonly Box[]): Rect {
  const left = Math.min(...boxes.map((box) => box.x));
  const top = Math.min(...boxes.map((box) => box.y));
  const right = Math.max(...boxes.map((box) => box.x + box.width));
  const bottom = Math.max(...boxes.map((box) => box.y + box.height));
  return { x: left, y: top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
}

function near(a: Rect, b: Rect, gap: number): boolean {
  return a.x <= b.x + b.width + gap && b.x <= a.x + a.width + gap &&
    a.y <= b.y + b.height + gap && b.y <= a.y + a.height + gap;
}

function components(boxes: readonly Box[], gap = 50): Box[][] {
  const visited = new Set<number>();
  const groups: Box[][] = [];
  for (let start = 0; start < boxes.length; start++) {
    if (visited.has(start)) continue;
    const queue = [start];
    const group: Box[] = [];
    visited.add(start);
    while (queue.length > 0) {
      const current = queue.shift()!;
      group.push(boxes[current]);
      for (let candidate = 0; candidate < boxes.length; candidate++) {
        if (visited.has(candidate) || !near(boxes[current], boxes[candidate], gap)) continue;
        visited.add(candidate);
        queue.push(candidate);
      }
    }
    groups.push(group);
  }
  return groups.sort((a, b) => {
    const aa = union(a);
    const bb = union(b);
    return aa.y - bb.y || aa.x - bb.x;
  });
}

function centerY(bounds: Rect): number {
  return bounds.y + bounds.height / 2;
}

interface DraftBlock {
  region: CornellRegionKind;
  boxes: Box[];
  cueIndex?: number | null;
}

function groupedByRegion(
  boxes: readonly Box[],
  geometry: CornellGeometry | null | undefined,
): Map<CornellRegionKind, Box[]> {
  const grouped = new Map<CornellRegionKind, Box[]>();
  for (const box of boxes) {
    const region = classifyCornellRect(geometry ?? undefined, box).region;
    const list = grouped.get(region) ?? [];
    list.push(box);
    grouped.set(region, list);
  }
  return grouped;
}

/**
 * Deterministic vector layout pass. Strokes are classified before grouping, so a connected word
 * can never pull a cue across the divider into the notes column. Header and summary become one
 * OCR block each; cue components define vertical ownership bands for development.
 */
export function buildCornellBlocks(
  snapshot: RecognitionSnapshot,
  geometry: CornellGeometry | null | undefined,
): CornellBlock[] {
  const boxes = snapshot.strokes.map(strokeBox)
    .filter((box) => box.width > 0 || box.height > 0);
  if (boxes.length === 0) return [];
  const grouped = groupedByRegion(boxes, geometry);
  const drafts: DraftBlock[] = [];

  const header = grouped.get('header') ?? [];
  if (header.length > 0) drafts.push({ region: 'header', boxes: header });

  const cueGroups = components(grouped.get('cue') ?? []);
  cueGroups.forEach((cueBoxes, cueIndex) => {
    drafts.push({ region: 'cue', boxes: cueBoxes, cueIndex });
  });

  const notes = grouped.get('notes') ?? [];
  const cueBounds = cueGroups.map(union);
  if (notes.length > 0 && cueBounds.length === 0) {
    drafts.push({ region: 'notes', boxes: notes, cueIndex: null });
  } else {
    const notesByCue = new Map<number, Box[]>();
    const unassociated: Box[] = [];
    for (const box of notes) {
      const y = centerY(box);
      let owner = -1;
      for (let index = 0; index < cueBounds.length; index++) {
        if (cueBounds[index].y <= y) owner = index;
        else break;
      }
      if (owner < 0) unassociated.push(box);
      else notesByCue.set(owner, [...(notesByCue.get(owner) ?? []), box]);
    }
    if (unassociated.length > 0) {
      drafts.push({ region: 'notes', boxes: unassociated, cueIndex: null });
    }
    for (const [cueIndex, noteBoxes] of notesByCue) {
      drafts.push({ region: 'notes', boxes: noteBoxes, cueIndex });
    }
  }

  const summary = grouped.get('summary') ?? [];
  if (summary.length > 0) drafts.push({ region: 'summary', boxes: summary });
  for (const marginGroup of components(grouped.get('margin') ?? [])) {
    drafts.push({ region: 'margin', boxes: marginGroup });
  }

  drafts.sort((a, b) => {
    const aa = union(a.boxes);
    const bb = union(b.boxes);
    return aa.y - bb.y || aa.x - bb.x;
  });
  const cueIds = new Map<number, string>();
  drafts.forEach((draft, index) => {
    if (draft.region === 'cue' && draft.cueIndex !== undefined && draft.cueIndex !== null) {
      cueIds.set(draft.cueIndex, `cornell-${String(index + 1).padStart(3, '0')}`);
    }
  });

  return drafts.map((draft, index): CornellBlock => {
    const bounds = union(draft.boxes);
    const classified = classifyCornellRect(geometry ?? undefined, bounds);
    const id = `cornell-${String(index + 1).padStart(3, '0')}`;
    return {
      id,
      region: draft.region,
      bounds,
      strokeIds: draft.boxes.map((box) => box.stroke.id),
      readingOrder: index,
      headingLevel: draft.region === 'header' ? 1 : undefined,
      cueId: draft.region === 'cue'
        ? id
        : draft.region === 'notes' && draft.cueIndex !== undefined && draft.cueIndex !== null
          ? cueIds.get(draft.cueIndex) ?? null
          : null,
      ambiguous: classified.ambiguous || classified.region !== draft.region,
    };
  });
}
