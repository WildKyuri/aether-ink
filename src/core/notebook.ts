import { randomUUID } from 'node:crypto';

/**
 * A notebook is a manifest plus one independent `.blackboard` file per page. The page id is
 * stable and independent from its name and position: reordering or renaming never rewrites
 * page content, and a manifest edit can never retarget a page file.
 */
export const NOTEBOOK_MANIFEST_VERSION = 1;
export const PAGE_EXTENSION = 'blackboard';

const ID = /^[a-z0-9-]{8,64}$/;
const FILE_NAME = /^[a-z0-9-]{8,64}\.blackboard$/;

export interface NotebookPageRef {
  readonly id: string;
  /** Optional display name. The position is the array order, never part of identity. */
  name: string;
  fileName: string;
  createdAt: number;
  updatedAt: number;
}

export interface NotebookManifest {
  version: number;
  id: string;
  name: string;
  folderId: string | null;
  createdAt: number;
  updatedAt: number;
  pages: NotebookPageRef[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

function validName(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 200;
}

export function pageFileName(pageId: string): string {
  if (!ID.test(pageId)) throw new Error('Identificador de página inválido.');
  return `${pageId}.${PAGE_EXTENSION}`;
}

export function defaultPageName(position: number): string {
  return `Página ${position}`;
}

export function validatePageRef(raw: unknown): NotebookPageRef | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== 'string' || !ID.test(raw.id)) return null;
  if (raw.name !== '' && !validName(raw.name)) return null;
  if (typeof raw.fileName !== 'string' || !FILE_NAME.test(raw.fileName)) return null;
  // The file name is derived from the id. A manifest cannot point outside the notebook folder.
  if (raw.fileName !== pageFileName(raw.id)) return null;
  if (typeof raw.createdAt !== 'number' || !Number.isFinite(raw.createdAt)) return null;
  if (typeof raw.updatedAt !== 'number' || !Number.isFinite(raw.updatedAt)) return null;
  return {
    id: raw.id,
    name: raw.name,
    fileName: raw.fileName,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  };
}

/** Returns null for a manifest that cannot be trusted. Never repairs or drops entries silently. */
export function validateNotebookManifest(raw: unknown): NotebookManifest | null {
  if (!isRecord(raw) || raw.version !== NOTEBOOK_MANIFEST_VERSION) return null;
  if (typeof raw.id !== 'string' || !ID.test(raw.id)) return null;
  if (!validName(raw.name)) return null;
  if (raw.folderId !== null && (typeof raw.folderId !== 'string' || !ID.test(raw.folderId))) return null;
  if (typeof raw.createdAt !== 'number' || !Number.isFinite(raw.createdAt)) return null;
  if (typeof raw.updatedAt !== 'number' || !Number.isFinite(raw.updatedAt)) return null;
  if (!Array.isArray(raw.pages)) return null;
  const pages: NotebookPageRef[] = [];
  const seen = new Set<string>();
  for (const value of raw.pages) {
    const page = validatePageRef(value);
    if (!page || seen.has(page.id)) return null;
    seen.add(page.id);
    pages.push(page);
  }
  return {
    version: NOTEBOOK_MANIFEST_VERSION,
    id: raw.id,
    name: raw.name,
    folderId: raw.folderId as string | null,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    pages,
  };
}

export function createNotebookManifest(
  name: string,
  folderId: string | null = null,
  now = Date.now(),
): NotebookManifest {
  return {
    version: NOTEBOOK_MANIFEST_VERSION,
    id: randomUUID(),
    name,
    folderId,
    createdAt: now,
    updatedAt: now,
    pages: [],
  };
}

export function createPageRef(name: string, now = Date.now()): NotebookPageRef {
  const id = randomUUID();
  return { id, name, fileName: pageFileName(id), createdAt: now, updatedAt: now };
}
