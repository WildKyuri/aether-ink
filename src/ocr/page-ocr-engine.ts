import type { IntermediateDocument, RecognitionEngine, RecognitionRegion, RecognitionSnapshot, ReferenceRenderer } from '../core/recognition';

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 8192;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

/**
 * Page-level OCR engine. Rasterization stays in the renderer; the HTTP call to Ollama runs
 * in the main process behind the typed IPC bridge, so no network or Node access leaks here.
 */
export class PageOcrEngine implements RecognitionEngine {
  readonly id = 'ollama';
  readonly inputMode = 'page' as const;

  constructor(
    private readonly renderer: ReferenceRenderer,
    private readonly reference?: (label: string, png: string) => void,
    private readonly profile?: string,
  ) {}

  async recognize(
    snapshot: RecognitionSnapshot,
    regions: readonly RecognitionRegion[],
    signal: AbortSignal,
  ): Promise<IntermediateDocument> {
    const recognized: IntermediateDocument['regions'][number][] = [];
    const warnings: string[] = [];
    for (const region of regions) {
      signal.throwIfAborted();
      try {
        const ids = new Set(region.strokeIds);
        const image = await this.renderer.render({
          ...snapshot, contentBounds: region.bounds, strokes: snapshot.strokes.filter(stroke => ids.has(stroke.id)),
        }, signal);
        signal.throwIfAborted();
        const pngBase64 = arrayBufferToBase64(image.data);
        this.reference?.(region.id, pngBase64);
        const requestId = crypto.randomUUID();
        const cancel = () => { void window.aether.ocr.cancel(requestId).catch(() => {}); };
        signal.addEventListener('abort', cancel, { once: true });
        try {
          signal.throwIfAborted();
          const { markdown } = await window.aether.ocr.run({
            pngBase64, sourcePath: snapshot.sourcePath, requestId,
            ...(this.profile && { profile: this.profile }),
          });
          signal.throwIfAborted();
          const graphic = /^\s*\[gráfico\]\s*$/im.test(markdown);
          recognized.push({ regionId: region.id, content: { kind: graphic ? 'graphic' : 'text', text: markdown } });
          if (graphic && markdown.trim() !== '[gráfico]') {
            warnings.push(`${region.id}: el SVG de este gráfico conserva también su región de origen.`);
          }
        } finally {
          signal.removeEventListener('abort', cancel);
        }
      } catch (error) {
        signal.throwIfAborted();
        warnings.push(`${region.id}: ${error instanceof Error ? error.message : String(error)}`);
        recognized.push({ regionId: region.id, content: { kind: 'unknown' } });
      }
    }
    return {
      sourcePath: snapshot.sourcePath,
      sourceFingerprint: snapshot.fingerprint,
      engineId: this.id,
      simulated: false,
      regions: recognized,
      warnings,
    };
  }
}
