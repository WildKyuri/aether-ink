import type {
  ConversionDestination,
  ConversionDiagnostics,
  ConversionDraft,
  ConversionFormat,
  ConversionTarget,
  CornellBlockContent,
  CornellDocument,
  MathGrouping,
  OutputAsset,
  ProgressReporter,
  RecognitionEngine,
  RecognitionRegion,
  RegionAssetExporter,
  RegionDiagnostic,
  RegionKind,
} from '../recognition';
import { createRecognitionSnapshot } from './snapshot';
import { segmentSnapshot, pageOcrRegions } from './segmentation';
import { buildRegionAssets } from './assets';
import { assembleMarkdown } from './markdown-assembler';
import { initialClassification } from './render-conversion';
import { buildCornellBlocks } from './cornell-blocks';
import { recognizeCornellBlocks } from './cornell-recognizer';
import {
  assembleCornellMarkdown,
  assemblePlainMarkdownFromCornell,
  cornellFrontmatter,
} from './cornell-assembler';
import { resolveConversionFormat } from './cornell-format';
import { mathLayout } from './math-layout';

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException('Conversion cancelled.', 'AbortError');
}

function blockRegion(block: CornellBlockContent): RecognitionRegion {
  return {
    id: block.blockId,
    bounds: block.bounds,
    strokeIds: block.strokeIds,
    kind: block.kind,
    readingOrder: block.readingOrder,
    cornellRegion: block.region,
    headingLevel: block.headingLevel,
    cueId: block.cueId ?? null,
    ambiguous: block.ambiguous,
  };
}

function blockDiagnostic(block: CornellBlockContent, engineId: string, simulated: boolean): RegionDiagnostic {
  return {
    regionId: block.blockId,
    readingOrder: block.readingOrder,
    strokeCount: block.strokeIds.length,
    bounds: block.bounds,
    kind: block.kind,
    engineKind: block.kind,
    engineId,
    simulated,
    confidence: block.confidence,
    note: block.region === 'margin'
      ? 'Fuera de las regiones Cornell'
      : block.ambiguous
        ? 'Clasificación ambigua: revisa la región o la asociación'
        : block.kind === 'unknown'
          ? 'Pendiente de reconocimiento'
          : undefined,
  };
}

function classificationOf(blocks: readonly CornellBlockContent[]): Map<string, RegionKind> {
  return new Map(blocks.map((block) => [block.blockId, block.kind]));
}

export interface ConversionOptions {
  /** Requested output format. `auto` follows the captured page geometry. */
  readonly format?: ConversionFormat;
  readonly mathGrouping?: MathGrouping;
}

export class ConvertBlackboardUseCase {
  constructor(
    private regionExporter: RegionAssetExporter,
    private engine: RecognitionEngine,
  ) {}

  async execute(
    target: ConversionTarget,
    destination: ConversionDestination,
    signal: AbortSignal,
    report: ProgressReporter = () => {},
    options: ConversionOptions = {},
  ): Promise<ConversionDraft> {
    const startedAt = Date.now();
    report({ stage: 'snapshot', completed: 0, total: 4, message: 'Capturando trazos…' });
    throwIfAborted(signal);
    const scope = target.getScope?.() ?? 'full';
    const file = scope === 'selection' && target.getSelectionFile ? target.getSelectionFile() : target.getFile();
    if (!file) throw new Error('No hay trazos seleccionados.');
    const snapshot = await createRecognitionSnapshot(
      target.getSourcePath(),
      file,
      scope,
    );

    if (snapshot.strokes.length === 0) {
      throw new Error('La superficie no contiene trazos para reconocer.');
    }

    const resolvedDestination: ConversionDestination = destination.mode === 'append'
      ? { ...destination, idempotencyKey: snapshot.fingerprint }
      : destination;

    const grouping = options.mathGrouping ?? 'auto';
    const format = resolveConversionFormat(snapshot, options.format ?? 'auto');
    if (format === 'cornell') {
      return this.executeCornell(
        snapshot,
        resolvedDestination,
        signal,
        report,
        startedAt,
        grouping,
      );
    }
    return this.executeMarkdown(
      snapshot,
      resolvedDestination,
      signal,
      report,
      startedAt,
      options.format ?? 'auto',
      grouping,
    );
  }

  private async executeMarkdown(
    snapshot: Awaited<ReturnType<typeof createRecognitionSnapshot>>,
    resolvedDestination: ConversionDestination,
    signal: AbortSignal,
    report: ProgressReporter,
    startedAt: number,
    requested: ConversionFormat,
    grouping: MathGrouping,
  ): Promise<ConversionDraft> {
    report({ stage: 'segment', completed: 1, total: 4, message: 'Separando regiones…' });
    throwIfAborted(signal);
    const regions = this.engine.inputMode === 'page'
      ? pageOcrRegions(snapshot)
      : segmentSnapshot(snapshot);

    report({ stage: 'recognize', completed: 2, total: 4, message: `Ejecutando ${this.engine.id}…` });
    throwIfAborted(signal);
    const recognized = await this.engine.recognize(snapshot, regions, signal);

    report({ stage: 'assemble', completed: 3, total: 4, message: 'Ensamblando Markdown…' });
    throwIfAborted(signal);
    const classification = initialClassification(recognized);
    const layout = grouping === 'auto' ? mathLayout(snapshot) : undefined;
    const markdown = assembleMarkdown(recognized, regions, classification, resolvedDestination, undefined, layout);
    const assets: OutputAsset[] = buildRegionAssets(snapshot, regions, classification, this.regionExporter);

    const diagnostics: ConversionDiagnostics = {
      engineId: recognized.engineId,
      simulated: recognized.simulated,
      fingerprint: snapshot.fingerprint,
      durationMs: Date.now() - startedAt,
      strokeCount: snapshot.strokes.length,
      regionCount: regions.length,
      regions: regions.map((region): RegionDiagnostic => {
        const recognition = recognized.regions.find((entry) => entry.regionId === region.id)?.content;
        const kind = classification.get(region.id) ?? 'unknown';
        return {
          regionId: region.id,
          readingOrder: region.readingOrder,
          strokeCount: region.strokeIds.length,
          bounds: region.bounds,
          kind,
          engineKind: recognition?.kind ?? 'unknown',
          engineId: recognized.engineId,
          simulated: recognized.simulated,
          confidence: recognition?.confidence,
          note: kind === 'unknown' ? 'Pendiente de reconocimiento' : undefined,
        };
      }),
      warnings: recognized.warnings,
    };

    report({ stage: 'assemble', completed: 4, total: 4, message: 'Vista previa lista.' });
    return {
      mathGrouping: grouping,
      destination: resolvedDestination,
      snapshot,
      document: recognized,
      regions,
      markdown,
      assets,
      diagnostics,
      format: 'markdown',
      // An explicit Cornell request without captured geometry falls back safely.
      ...(requested === 'cornell' ? { plainMarkdown: markdown } : {}),
    };
  }

  private async executeCornell(
    snapshot: Awaited<ReturnType<typeof createRecognitionSnapshot>>,
    resolvedDestination: ConversionDestination,
    signal: AbortSignal,
    report: ProgressReporter,
    startedAt: number,
    grouping: MathGrouping,
  ): Promise<ConversionDraft> {
    const geometry = snapshot.cornellGeometry ?? null;
    report({ stage: 'segment', completed: 1, total: 4, message: 'Clasificando regiones Cornell…' });
    throwIfAborted(signal);
    const blocks = buildCornellBlocks(snapshot, geometry);
    if (blocks.length === 0) {
      // Nothing to structure: keep the legacy whole-page path rather than emit an empty note.
      return this.executeMarkdown(snapshot, resolvedDestination, signal, report, startedAt, 'cornell', grouping);
    }

    const recognized = await recognizeCornellBlocks(
      this.engine,
      snapshot,
      blocks,
      signal,
      report,
    );
    throwIfAborted(signal);

    const warnings = [...new Set(recognized.warnings)];
    if (blocks.some((block) => block.region === 'margin')) {
      warnings.push('Hay trazos fuera de las regiones Cornell; se conservaron como texto o gráfico.');
    }
    if (blocks.some((block) => block.ambiguous)) {
      warnings.push('Algunas zonas cruzan una divisoria Cornell; revisa su región y asociación.');
    }
    const cornell: CornellDocument = {
      geometry,
      blocks: recognized.blocks,
      warnings,
    };

    report({ stage: 'assemble', completed: 3, total: 4, message: 'Ensamblando Cornell…' });
    throwIfAborted(signal);
    const layout = grouping === 'auto' ? mathLayout(snapshot) : undefined;
    const body = assembleCornellMarkdown(cornell, recognized.blocks, resolvedDestination.assetFolder, layout);
    const markdown = resolvedDestination.mode === 'append'
      ? body
      : `${cornellFrontmatter()}${body}`;
    const plainMarkdown = assemblePlainMarkdownFromCornell(
      cornell,
      recognized.blocks,
      resolvedDestination.assetFolder,
      layout,
    );
    const regions = recognized.blocks.map(blockRegion);
    const classification = classificationOf(recognized.blocks);
    const assets: OutputAsset[] = buildRegionAssets(
      snapshot,
      regions,
      classification,
      this.regionExporter,
    );

    const diagnostics: ConversionDiagnostics = {
      engineId: recognized.engineId,
      simulated: recognized.simulated,
      fingerprint: snapshot.fingerprint,
      durationMs: Date.now() - startedAt,
      strokeCount: snapshot.strokes.length,
      regionCount: regions.length,
      regions: recognized.blocks.map((block) =>
        blockDiagnostic(block, recognized.engineId, recognized.simulated)),
      warnings,
    };

    report({ stage: 'assemble', completed: 4, total: 4, message: 'Vista previa lista.' });
    return {
      mathGrouping: grouping,
      destination: resolvedDestination,
      snapshot,
      document: {
        sourcePath: snapshot.sourcePath,
        sourceFingerprint: snapshot.fingerprint,
        engineId: recognized.engineId,
        simulated: recognized.simulated,
        regions: recognized.blocks.map((block) => ({
          regionId: block.blockId,
          content: { kind: block.kind, text: block.text },
        })),
        warnings,
      },
      regions,
      markdown,
      assets,
      diagnostics,
      format: 'cornell',
      cornell,
      plainMarkdown,
    };
  }
}
