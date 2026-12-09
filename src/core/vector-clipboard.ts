import type { Stroke } from './entities';
import { translateStroke } from './selection-geometry';

const PASTE_OFFSET = 24;

interface VectorClipboardPayload {
  version: 1;
  strokes: Stroke[];
}

function insertionCopies(strokes: readonly Stroke[], offset: number): Stroke[] {
  const groupIds = new Map<string, string>();
  return strokes.map((stroke) => {
    const copy = translateStroke(stroke, offset, offset);
    copy.id = crypto.randomUUID();
    if (stroke.ink) copy.ink = { ...stroke.ink };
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
 * no permission prompts and no serialization exposed to other apps.
 */
export class VectorClipboard {
  private payload: VectorClipboardPayload | null = null;
  private pasteCount = 0;

  copy(strokes: readonly Stroke[]): boolean {
    if (strokes.length === 0) return false;
    // Published points are immutable. Share them until paste creates independent geometry.
    this.payload = {
      version: 1,
      strokes: strokes.map(stroke => ({ ...stroke, ...(stroke.ink && { ink: { ...stroke.ink } }) })),
    };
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

/** Shared across document switches in the editor. */
export const sharedVectorClipboard = new VectorClipboard();
