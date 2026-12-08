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
  readonly id = 'ollama-local';
  readonly inputMode = 'page' as const;

  constructor(private readonly renderer: ReferenceRenderer) {}

  async recognize(
    snapshot: RecognitionSnapshot,
    regions: readonly RecognitionRegion[],
    signal: AbortSignal,
  ): Promise<IntermediateDocument> {
    const region = regions[0];
    if (!region) throw new Error('La superficie no contiene una región reconocible.');
    if (signal.aborted) throw new DOMException('Conversión cancelada.', 'AbortError');
    const image = await this.renderer.render(snapshot, signal);
    if (signal.aborted) throw new DOMException('Conversión cancelada.', 'AbortError');
    const result = await window.aether.ocr.run({
      pngBase64: arrayBufferToBase64(image.data),
      sourcePath: snapshot.sourcePath,
    });
    return {
      sourcePath: snapshot.sourcePath,
      sourceFingerprint: snapshot.fingerprint,
      engineId: this.id,
      simulated: false,
      regions: [{ regionId: region.id, content: { kind: 'text', text: result.markdown } }],
      warnings: [],
    };
  }
}
