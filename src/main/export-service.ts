import { mkdir } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import type { MarkdownExportRequest, MarkdownExportResult } from '../shared/api';
import { atomicWrite } from './fs-repository';
import { isInside, sanitizeName, uniquePath } from './names';

const MAX_MARKDOWN = 2_000_000;
const MAX_ASSET = 5_000_000;

/**
 * Writes the note and its assets as one logical unit: assets first, note last. A failure
 * before the note exists leaves no Markdown pointing at missing files, and an existing note
 * is never overwritten (a numbered name is used instead).
 */
export async function exportMarkdown(
  request: MarkdownExportRequest,
  defaultFolder: string,
): Promise<MarkdownExportResult | null> {
  const markdown = request.markdown.trim();
  if (!markdown) throw new Error('El Markdown está vacío.');
  if (markdown.length > MAX_MARKDOWN) throw new Error('El Markdown excede el tamaño permitido.');

  const folder = resolve(request.folder?.trim() || defaultFolder);
  await mkdir(folder, { recursive: true });

  const assetFolderName = sanitizeName(basename(request.assetFolder || 'assets'), 'assets');
  const assetFolder = join(folder, assetFolderName);
  if (!isInside(folder, assetFolder)) throw new Error('Carpeta de recursos inválida.');
  if (request.assets.length > 0) await mkdir(assetFolder, { recursive: true });

  for (const asset of request.assets) {
    const name = basename(asset.fileName);
    if (!/^[A-Za-z0-9._-]{1,120}\.svg$/.test(name)) throw new Error(`Recurso inválido: ${asset.fileName}`);
    if (typeof asset.data !== 'string' || asset.data.length > MAX_ASSET) {
      throw new Error(`El recurso ${name} excede el tamaño permitido.`);
    }
    await atomicWrite(join(assetFolder, name), asset.data);
  }

  const noteBase = sanitizeName(request.documentName, 'Aether Ink');
  const notePath = uniquePath(folder, noteBase, 'md');
  await atomicWrite(notePath, `${markdown}\n`);
  return {
    notePath,
    assetFolder: request.assets.length > 0 ? assetFolderName : null,
    created: true,
  };
}
