import type { BlackboardFile } from '../domain/entities';
import { validateFileData } from '../domain/entities';

export function serialize(file: BlackboardFile): string {
  return JSON.stringify(file, null, 2);
}

export interface DeserializeResult {
  file: BlackboardFile;
  warnings: string[];
  readonly: boolean;
  /** The source was zero-length/whitespace. A legitimately new file and a truncated write
   *  look identical here, so callers must compare against the last known good revision. */
  empty: boolean;
}

export function deserialize(data: string): DeserializeResult {
  const warnings: string[] = [];
  let readonly = false;

  if (!data || data.trim() === '') {
    return {
      file: { version: 3, width: 800, height: 600, strokes: [], background: { color: 'transparent' } },
      warnings: [],
      readonly: false,
      empty: true,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    warnings.push('Invalid JSON');
    return {
      file: { version: 3, width: 800, height: 600, strokes: [], background: { color: 'transparent' } },
      warnings,
      readonly: true,
      empty: false,
    };
  }

  const version =
    typeof parsed === 'object' && parsed !== null && 'version' in parsed
      ? parsed.version
      : undefined;
  if (typeof version === 'number' && version > 3) {
    warnings.push('File version ' + String(version) + ' is newer than supported version 3');
    readonly = true;
  }

  const validated = validateFileData(parsed);
  if (!validated) {
    warnings.push('Invalid file structure');
    return {
      file: { version: 3, width: 800, height: 600, strokes: [], background: { color: 'transparent' } },
      warnings,
      readonly: true,
      empty: false,
    };
  }

  // validateFileData filters out malformed strokes so the rest still renders. That filtered
  // document must never be written back: saving it would permanently delete the strokes that
  // were dropped. Keep it read-only until the file is repaired by hand.
  const rawStrokeCount = Array.isArray((parsed as { strokes?: unknown[] }).strokes)
    ? (parsed as { strokes: unknown[] }).strokes.length
    : 0;
  if (validated.strokes.length < rawStrokeCount) {
    warnings.push('Invalid strokes dropped');
    readonly = true;
  }

  return { file: validated, warnings, readonly, empty: false };
}
