import type { BlackboardFile } from '../core/entities';
import type { ConversionDraft } from '../core/recognition';
import { cornellFrontmatter } from '../core/recognition/cornell-assembler';

export interface NotebookOcrPage {
  readonly id: string;
  readonly name: string;
  readonly available?: boolean;
}

export interface NotebookOcrPageResult {
  readonly id: string;
  readonly name: string;
  readonly position: number;
  readonly markdown: string;
  readonly assets: ConversionDraft['assets'];
  readonly assetFolder: string;
  /** Resolved format; undefined on the legacy Markdown path. */
  readonly format: ConversionDraft['format'];
}

export interface NotebookOcrResult {
  readonly results: NotebookOcrPageResult[];
  readonly warnings: string[];
  /** True when at least one page failed or was unreadable. */
  readonly incomplete: boolean;
  readonly cancelled: boolean;
  readonly strokeCount: number;
  readonly regions: number;
}

export interface NotebookOcrOptions<T extends NotebookOcrPage> {
  /** Frozen order. The caller passes a copy so later edits cannot reorder the run. */
  readonly pages: readonly T[];
  readonly load: (page: T) => Promise<BlackboardFile>;
  readonly convert: (
    page: T,
    file: BlackboardFile,
    signal: AbortSignal,
    report: (message: string) => void,
  ) => Promise<ConversionDraft>;
  readonly signal: AbortSignal;
  readonly onProgress?: (message: string) => void;
}

/**
 * Converts a notebook one page at a time. Sequential on purpose: a single local model must not
 * be saturated, and each page is independent so a failure keeps the pages that did finish.
 */
export async function convertNotebookPages<T extends NotebookOcrPage>(
  options: NotebookOcrOptions<T>,
): Promise<NotebookOcrResult> {
  const results: NotebookOcrPageResult[] = [];
  const warnings: string[] = [];
  let strokeCount = 0;
  let regions = 0;
  let incomplete = false;

  for (let index = 0; index < options.pages.length; index++) {
    const page = options.pages[index];
    if (options.signal.aborted) break;
    const label = `Página ${index + 1} de ${options.pages.length}`;
    options.onProgress?.(`${label}: preparando…`);
    let file: BlackboardFile;
    try {
      file = await options.load(page);
    } catch {
      warnings.push(`${label} (${page.name}): no se pudo leer el archivo.`);
      incomplete = true;
      continue;
    }
    if (options.signal.aborted) break;
    if (file.strokes.length === 0) {
      const cornell = file.pageGuide?.mode.endsWith('-cornell');
      warnings.push(`${label} (${page.name}) está vacía.`);
      results.push({
        id: page.id, name: page.name, position: index, format: cornell ? 'cornell' : 'markdown',
        markdown: `${cornell ? cornellFrontmatter() : ''}*Página vacía.*`,
        assets: [], assetFolder: `assets-${page.id.slice(0, 8)}`,
      });
      continue;
    }
    try {
      const draft = await options.convert(page, file, options.signal, (message) => {
        options.onProgress?.(`${label}: ${message}`);
      });
      options.signal.throwIfAborted();
      strokeCount += draft.diagnostics.strokeCount;
      regions += draft.regions.length;
      warnings.push(...draft.diagnostics.warnings.map((warning) => `${label} (${page.name}): ${warning}`));
      incomplete ||= draft.diagnostics.regions.some((region) => region.kind === 'unknown');
      results.push({
        id: page.id,
        name: page.name,
        position: index,
        markdown: draft.markdown,
        assets: draft.assets,
        assetFolder: draft.destination.assetFolder,
        format: draft.format,
      });
    } catch (error) {
      if (options.signal.aborted) break;
      warnings.push(`${label} (${page.name}) falló: ${error instanceof Error ? error.message : String(error)}`);
      incomplete = true;
    }
  }

  return { results, warnings, incomplete: incomplete || options.signal.aborted, cancelled: options.signal.aborted, strokeCount, regions };
}

const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/;

export function stripFrontmatter(markdown: string): string {
  return markdown.replace(FRONTMATTER, '').trim();
}

/**
 * Merges page drafts into one body. Each page keeps its own note for individual export, so
 * asset names are prefixed per page here and only the merged body is rewritten: two pages can
 * both have a `region-1.svg` without one overwriting the other.
 */
export function mergeNotebookPages(
  pages: readonly NotebookOcrPageResult[],
  assetFolder: string,
): { body: string[]; assets: ConversionDraft['assets'] } {
  const assets: Array<ConversionDraft['assets'][number]> = [];
  const body: string[] = [];
  pages.forEach((page) => {
    let content = stripFrontmatter(page.markdown);
    for (const asset of page.assets) {
      const extension = asset.fileName.toLowerCase().endsWith('.svg') ? '.svg' : '';
      const base = asset.fileName.slice(0, asset.fileName.length - extension.length)
        .replace(/[^A-Za-z0-9._-]/g, '_');
      const renamed = `p${page.position + 1}-${base}${extension}`;
      content = content.replaceAll(
        `](${page.assetFolder}/${encodeURIComponent(asset.fileName)})`, `](${assetFolder}/${renamed})`,
      );
      assets.push({ ...asset, fileName: renamed });
    }
    const title = page.name.replace(/[\\`*_[\]<>$#]/g, '\\$&');
    if (content) body.push(`## ${title}\n\n${content}`);
  });
  return { body, assets };
}
