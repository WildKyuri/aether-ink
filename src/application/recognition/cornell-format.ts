import type { ConversionFormat, RecognitionSnapshot } from '../../domain/recognition';

export type ResolvedConversionFormat = 'markdown' | 'cornell';

/**
 * `auto` follows the page geometry, not the destination note. A hidden Cornell guide still
 * resolves to Cornell; a Markdown note with `cornell-note` can still receive plain Markdown.
 */
export function resolveConversionFormat(
  snapshot: RecognitionSnapshot,
  requested: ConversionFormat = 'auto',
): ResolvedConversionFormat {
  if (requested === 'markdown') return 'markdown';
  // Structured output needs real page coordinates. The preview cannot invent dividers for a
  // free canvas, so an explicit Cornell request falls back to normal Markdown when no Cornell
  // guide was captured.
  if (requested === 'cornell') return snapshot.cornellGeometry ? 'cornell' : 'markdown';
  return snapshot.cornellGeometry ? 'cornell' : 'markdown';
}
