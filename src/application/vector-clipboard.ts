import type { Stroke } from '../domain/entities';
import { cloneStrokes } from '../domain/selection-geometry';

const PASTE_OFFSET = 24;

interface VectorClipboardPayload {
  version: 1;
  strokes: Stroke[];
}

function insertionCopies(strokes: readonly Stroke[], offset: number): Stroke[] {
  const groupIds = new Map<string, string>();
  return cloneStrokes(strokes).map((stroke) => {
    const copy: Stroke = {
      ...stroke,
      id: crypto.randomUUID(),
      points: stroke.points.map((point) => [point[0] + offset, point[1] + offset, point[2]]),
    };
    if (stroke.groupId) {
      let replacement = groupIds.get(stroke.groupId);
      if (!replacement) {
        replacement = crypto.randomUUID();
        groupIds.set(stroke.groupId, replacement);
      }
      copy.groupId = replacement;
    }
    return copy;
  });
}

/**
 * Process-local clipboard for Blackboard vectors. It deliberately avoids the system clipboard:
 * no permission prompts, no serialization exposed to other apps, and identical behavior in
 * Obsidian's main window, popouts, Markdown embeds and Canvas nodes.
 */
export class VectorClipboard {
  private payload: VectorClipboardPayload | null = null;
  private pasteCount = 0;

  copy(strokes: readonly Stroke[]): boolean {
    if (strokes.length === 0) return false;
    this.payload = { version: 1, strokes: cloneStrokes(strokes) };
    this.pasteCount = 0;
    return true;
  }

  hasContent(): boolean {
    return !!this.payload?.strokes.length;
  }

  paste(): Stroke[] {
    if (!this.payload || this.payload.version !== 1) return [];
    this.pasteCount += 1;
    return insertionCopies(this.payload.strokes, PASTE_OFFSET * this.pasteCount);
  }

  duplicate(strokes: readonly Stroke[]): Stroke[] {
    return insertionCopies(strokes, PASTE_OFFSET);
  }

  clear(): void {
    this.payload = null;
    this.pasteCount = 0;
  }
}

/** Shared by every drawing surface in the loaded plugin, enabling cross-board paste. */
export const sharedVectorClipboard = new VectorClipboard();
