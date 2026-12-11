import type { BlackboardFile } from '../core/entities';
import type { ConversionDraft, ConversionFormat, ConversionScope, ConversionTarget, MathGrouping } from '../core/recognition';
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
  readonly mathGrouping?: MathGrouping;
}

/**
 * Adapts the live editor to the conversion use case: full page or the current vector
 * selection, over a detached copy so OCR can never mutate the document.
 */
export function createConversionTarget(input: ConversionInput): ConversionTarget {
  const selected = input.scope === 'selection' ? input.editor.selection.getSelectedIds() : null;
  const snapshotFile = (): BlackboardFile => {
    const file = input.editor.buildFile();
    if (selected) file.strokes = input.editor.selection.snapshotSelectedStrokes();
    return structuredClone(file);
  };
  const captured = snapshotFile();
  return {
    getSourcePath: () => `${input.documentName}.md`,
    getFile: () => captured,
    getSelectionFile: selected ? () => captured : undefined,
    getScope: () => input.scope,
  };
}

export function convertToMarkdown(
  input: ConversionInput,
  signal: AbortSignal,
  report: (message: string) => void,
  reference?: (label: string, png: string) => void,
  format: ConversionFormat = 'auto',
): Promise<ConversionDraft> {
  const useCase = new ConvertBlackboardUseCase(
    new SvgRegionExporter(),
    new PageOcrEngine(new CanvasReferenceRenderer(), reference),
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
    { format, mathGrouping: input.mathGrouping },
  );
}

/**
 * Converts an already-frozen page file. Notebook conversion calls this once per page so the
 * snapshot cannot change when the user switches page, reorders or edits during recognition.
 */
export function convertFileToMarkdown(
  page: { id: string; name: string; file: BlackboardFile },
  signal: AbortSignal,
  report: (message: string) => void,
  options: { mathGrouping?: MathGrouping; format?: ConversionFormat; profile?: string } = {},
): Promise<ConversionDraft> {
  const useCase = new ConvertBlackboardUseCase(
    new SvgRegionExporter(),
    new PageOcrEngine(new CanvasReferenceRenderer(), undefined, options.profile),
  );
  return useCase.execute(
    {
      getSourcePath: () => `${page.name}.md`,
      getFile: () => page.file,
      getScope: () => 'full',
    },
    {
      notePath: `${page.name}.md`,
      assetFolder: `assets-${page.id.slice(0, 8)}`,
      mode: 'create',
    },
    signal,
    (progress) => report(progress.message),
    { format: options.format ?? 'auto', mathGrouping: options.mathGrouping },
  );
}
