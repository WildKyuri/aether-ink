import { link, mkdir, mkdtemp, open, realpath, rmdir, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type {
  BundleExportRequest,
  BundleExportResult,
  MarkdownExportRequest,
  MarkdownExportResult,
  VectorExportResult,
} from '../shared/api';
import { SvgGeometryError, svgColor, vectorSvgParts } from '../core/export-service';
import type { BlackboardFile, Stroke } from '../core/entities';
import { deserialize } from '../core/file-format';
import { sanitizeName } from './names';

const MAX_MARKDOWN = 2_000_000;
const MAX_ASSET = 5_000_000;
const SAFE_FOLDER = /^[a-zA-Z0-9_-]{1,100}$/;
// Standalone vector output expands much more than the JSON that reached IPC.
const MAX_VECTOR_INPUT = 64_000_000;
const MAX_VECTOR_OUTPUT = 2 * MAX_VECTOR_INPUT;
const MAX_VECTOR_POINTS = 1_000_000;
const MAX_VECTOR_STROKES = 24_000;
const MAX_CLASSIC_STROKE_POINTS = 100_000;
const VECTOR_WRITE_BATCH = 64 * 1024;
const formatCount = new Intl.NumberFormat('es').format;

class VectorExportLimitError extends Error {}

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

async function publishFile(staged: string, folder: string, title: string, extension: 'md' | 'svg'): Promise<string> {
  const base = sanitizeName(title, 'Aether Ink');
  for (let suffix = 1; ; suffix++) {
    const path = join(folder, `${suffix === 1 ? base : `${base} ${suffix}`}.${extension}`);
    try {
      await link(staged, path);
      return path;
    } catch (error) {
      if (!alreadyExists(error)) throw error;
    }
  }
}

export async function exportVector(documentName: string, file: BlackboardFile, selectedFolder: string): Promise<string> {
  validateVectorStrokes(file.strokes);
  const folder = await realpath(selectedFolder);
  const staging = await mkdtemp(join(folder, '.aether-export-'));
  const temporary = join(staging, 'vector');
  try {
    await writeFile(temporary, svgWriteBatches(file.strokes), { flag: 'wx', flush: true });
    return await publishFile(temporary, folder, documentName, 'svg');
  } finally {
    await unlink(temporary).catch(() => {});
    await rmdir(staging).catch(() => {});
  }
}

function validateVectorStrokes(strokes: readonly Stroke[]): void {
  if (strokes.length > MAX_VECTOR_STROKES) {
    throw new VectorExportLimitError(
      `El dibujo tiene ${formatCount(strokes.length)} trazos; el límite para SVG es ${formatCount(MAX_VECTOR_STROKES)}.`,
    );
  }
  let pointCount = 0;
  for (const stroke of strokes) {
    if (!stroke.ink && stroke.points.length > MAX_CLASSIC_STROKE_POINTS) {
      throw new VectorExportLimitError(
        `Un trazo clásico tiene ${formatCount(stroke.points.length)} puntos; su límite es ${formatCount(MAX_CLASSIC_STROKE_POINTS)}.`,
      );
    }
    pointCount += stroke.points.length;
  }
  if (pointCount > MAX_VECTOR_POINTS) {
    throw new VectorExportLimitError(
      `El dibujo tiene ${formatCount(pointCount)} puntos; el límite para SVG es ${formatCount(MAX_VECTOR_POINTS)}.`,
    );
  }
  if (pointCount === 0) throw new VectorExportLimitError('No hay trazos para exportar.');
  for (const stroke of strokes) {
    if (!Number.isFinite(stroke.size) || stroke.size <= 0 || stroke.points.some((point) =>
      !Array.isArray(point) || !Number.isFinite(point[0]) || !Number.isFinite(point[1]) ||
      (point[2] !== undefined && !Number.isFinite(point[2])))) {
      throw new SvgGeometryError();
    }
  }
}

function* svgWriteBatches(strokes: readonly Stroke[]): Generator<string> {
  let totalBytes = 0;
  let batch = '';
  for (const part of vectorSvgParts(strokes)) {
    totalBytes += Buffer.byteLength(part, 'utf8');
    if (totalBytes > MAX_VECTOR_OUTPUT) {
      throw new VectorExportLimitError(`El SVG supera el límite de ${formatCount(MAX_VECTOR_OUTPUT)} bytes ` +
        `(se generaron al menos ${formatCount(totalBytes)} bytes). Exporta una selección más pequeña.`);
    }
    batch += part;
    if (batch.length >= VECTOR_WRITE_BATCH) {
      yield batch;
      batch = '';
    }
  }
  if (batch) yield batch;
}

export async function exportVectorRequest(name: string, json: string, folder: string): Promise<VectorExportResult> {
  const inputBytes = Buffer.byteLength(json, 'utf8');
  if (inputBytes > MAX_VECTOR_INPUT) {
    return { ok: false, message: `El dibujo ocupa ${formatCount(inputBytes)} bytes de entrada; ` +
      `el límite es ${formatCount(MAX_VECTOR_INPUT)} bytes. Exporta una selección más pequeña.` };
  }
  try {
    const drawing = deserialize(json);
    if (drawing.readonly) return { ok: false, message: 'El dibujo no tiene un formato válido para exportar como SVG.' };
    return { ok: true, path: await exportVector(name, drawing.file, folder) };
  } catch (error) {
    if (error instanceof VectorExportLimitError || error instanceof SvgGeometryError) {
      return { ok: false, message: error.message };
    }
    const code = (error as NodeJS.ErrnoException | null)?.code;
    const messages: Record<string, string> = {
      EACCES: 'No hay permiso para guardar en la carpeta elegida.',
      EPERM: 'La carpeta elegida no permite publicar el archivo SVG.',
      EROFS: 'La carpeta elegida es de solo lectura.',
      ENOSPC: 'No hay espacio suficiente para guardar el archivo SVG.',
      EDQUOT: 'Se agotó la cuota de almacenamiento de la carpeta elegida.',
      ENOENT: 'La carpeta de exportación ya no existe.',
      ENOTDIR: 'El destino elegido no es una carpeta.',
      ENOTSUP: 'El sistema de archivos de la carpeta no permite guardar el SVG sin sobrescribir.',
    };
    return { ok: false, message: (code && messages[code]) || 'No se pudo guardar el SVG. Prueba con otra carpeta.' };
  }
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
  const folder = request.folder || defaultFolder;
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

  const folder = await realpath(resolve(request.folder || defaultFolder));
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
    const notePath = await publishFile(temporaryNote, folder, request.documentName, 'md');
    return { notePath, assetFolder, created: true };
  } catch (error) {
    for (const file of written) await unlink(file).catch(() => {});
    if (assetFolder) await rmdir(join(folder, assetFolder)).catch(() => {});
    throw error;
  } finally {
    await unlink(temporaryNote).catch(() => {});
    await rmdir(stagingDir).catch(() => {});
  }
}
