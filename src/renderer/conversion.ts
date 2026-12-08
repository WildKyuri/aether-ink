import type { BlackboardFile } from '../core/entities';
import type { ConversionDraft, ConversionScope, ConversionTarget } from '../core/recognition';
import { ConvertBlackboardUseCase } from '../core/recognition/convert-blackboard';
import type { Editor } from './editor';
import { CanvasReferenceRenderer } from '../ocr/reference-renderer';
import { PageOcrEngine } from '../ocr/page-ocr-engine';
import { SvgRegionExporter } from '../ocr/svg-region-exporter';

export interface ConversionInput {
  readonly documentId: string;
  readonly documentName: string;
  readonly editor: Editor;
  readonly scope: ConversionScope;
}

/**
 * Adapts the live editor to the conversion use case: full page or the current vector
 * selection, over a detached copy so OCR can never mutate the document.
 */
export function createConversionTarget(input: ConversionInput): ConversionTarget {
  const selected = input.scope === 'selection' ? input.editor.selection.getSelectedIds() : null;
  const snapshotFile = (): BlackboardFile => {
    const file = input.editor.buildFile();
    if (selected) file.strokes = file.strokes.filter((stroke) => selected.has(stroke.id));
    return structuredClone(file);
  };
  return {
    getSourcePath: () => `${input.documentName}.md`,
    getFile: snapshotFile,
    getSelectionFile: selected ? snapshotFile : undefined,
    getScope: () => input.scope,
  };
}

export function convertToMarkdown(
  input: ConversionInput,
  signal: AbortSignal,
  report: (message: string) => void,
): Promise<ConversionDraft> {
  const useCase = new ConvertBlackboardUseCase(
    new SvgRegionExporter(),
    new PageOcrEngine(new CanvasReferenceRenderer()),
  );
  return useCase.execute(
    createConversionTarget(input),
    {
      notePath: `${input.documentName}.md`,
      assetFolder: `assets-${input.documentId.slice(0, 8)}`,
      mode: 'create',
    },
    signal,
    (progress) => report(progress.message),
  );
}
