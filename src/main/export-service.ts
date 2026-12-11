import { link, mkdir, mkdtemp, open, realpath, rmdir, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type {
  BundleExportRequest,
  BundleExportResult,
  MarkdownExportRequest,
  MarkdownExportResult,
} from '../shared/api';
import { svgColor } from '../core/export-service';
import { sanitizeName } from './names';

const MAX_MARKDOWN = 2_000_000;
const MAX_ASSET = 5_000_000;
const SAFE_FOLDER = /^[a-zA-Z0-9_-]{1,100}$/;

/** The regional exporter emits only a root and plain paths. */
function isDrawingSvg(data: string): boolean {
  const opening = /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="[-+., \deE]+">/.exec(data);
  if (!opening || !data.endsWith('</svg>')) return false;
  let offset = opening[0].length;
  for (const path of data.matchAll(/<path d="[MLAQZmlaqz0-9eE., +\-]*" fill="([^"<>]+)" opacity="[\d.eE+-]+"\/>/g)) {
    if (path.index !== offset || !svgColor.test(path[1])) return false;
    offset += path[0].length;
  }
  return offset === data.length - '</svg>'.length;
}

function alreadyExists(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'EEXIST';
}

/**
 * Writes a combined notebook note plus one note per page. Each note is created with the same
 * no-overwrite guarantees, in page order; a failure leaves the already-written notes intact and
 * reports it to the caller instead of pretending the bundle is complete.
 */
export async function exportBundle(
  request: BundleExportRequest,
  defaultFolder: string,
): Promise<BundleExportResult> {
  const folder = request.folder?.trim() || defaultFolder;
  const note = request.note ? await exportMarkdown({ ...request.note, folder }, defaultFolder) : null;
  const pages: MarkdownExportResult[] = [];
  for (const page of request.pages) {
    const result = await exportMarkdown({ ...page, folder }, defaultFolder);
    if (result) pages.push(result);
  }
  return { note, pages };
}

/**
 * Writes the note and its assets as one logical unit: assets first, note last. A failure
 * before the note exists leaves no Markdown pointing at missing files, and an existing note
 * is never overwritten (a numbered name is used instead).
 */
export async function exportMarkdown(
  request: MarkdownExportRequest,
  defaultFolder: string,
): Promise<MarkdownExportResult | null> {
  let markdown = request.markdown.trim();
  if (!markdown) throw new Error('El Markdown está vacío.');
  if (markdown.length > MAX_MARKDOWN) throw new Error('El Markdown excede el tamaño permitido.');

  const names = new Set<string>();
  let total = 0;
  for (const asset of request.assets) {
    const name = asset?.fileName;
    if (asset?.mimeType !== 'image/svg+xml' || typeof name !== 'string' ||
        !/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,119}\.svg$/.test(name) || names.has(name.toLowerCase())) {
      throw new Error('Nombre de recurso inválido o repetido.');
    }
    names.add(name.toLowerCase());
    if (typeof asset.data !== 'string' || asset.data.length > MAX_ASSET) {
      throw new Error(`El recurso ${name} excede el tamaño permitido.`);
    }
    total += asset.data.length;
    if (total > 30_000_000) throw new Error('Los recursos exceden el tamaño total permitido.');
    if (!isDrawingSvg(asset.data)) throw new Error(`El recurso ${name} no es un SVG vectorial válido.`);
  }

  const folder = await realpath(resolve(request.folder?.trim() || defaultFolder));
  const base = request.assetFolder;
  if (names.size && !SAFE_FOLDER.test(base)) throw new Error('Carpeta de recursos inválida.');
  const stagingDir = await mkdtemp(join(folder, '.aether-export-'));
  const temporaryNote = join(stagingDir, 'note');
  let assetFolder: string | null = null;
  const written: string[] = [];
  try {
    if (names.size) {
      for (let suffix = 1; ; suffix++) {
        const name = suffix === 1 ? base : `${base}-${suffix}`;
        const candidate = join(folder, name);
        try {
          await mkdir(candidate);
          assetFolder = name;
        } catch (error) {
          if (alreadyExists(error)) continue;
          throw error;
        }
        for (const asset of request.assets) {
          const path = join(candidate, asset.fileName);
          const handle = await open(path, 'wx');
          written.push(path);
          try {
            await handle.writeFile(asset.data, 'utf8');
            await handle.sync();
          } finally {
            await handle.close();
          }
          if (name !== base) {
            const fileName = encodeURIComponent(asset.fileName);
            markdown = markdown.replaceAll(`](${base}/${fileName})`, `](${name}/${fileName})`);
          }
        }
        break;
      }
    }
    await writeFile(temporaryNote, `${markdown}\n`, { flag: 'wx', flush: true });
    const noteBase = sanitizeName(request.documentName, 'Aether Ink');
    for (let suffix = 1; ; suffix++) {
      const notePath = join(folder, `${suffix === 1 ? noteBase : `${noteBase} ${suffix}`}.md`);
      try {
        await link(temporaryNote, notePath);
        return { notePath, assetFolder, created: true };
      } catch (error) {
        if (!alreadyExists(error)) throw error;
      }
    }
  } catch (error) {
    for (const file of written) await unlink(file).catch(() => {});
    if (assetFolder) await rmdir(join(folder, assetFolder)).catch(() => {});
    throw error;
  } finally {
    await unlink(temporaryNote).catch(() => {});
    await rmdir(stagingDir).catch(() => {});
  }
}
