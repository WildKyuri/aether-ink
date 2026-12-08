import { existsSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';

const RESERVED = /[\u0000-\u001f<>:"/\\|?*]/g;
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** Turn a user-supplied title into a safe file name without inventing content. */
export function sanitizeName(input: string, fallback = 'Pizarra'): string {
  const cleaned = input
    .normalize('NFC')
    .replace(RESERVED, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 120)
    .trim();
  if (!cleaned) return fallback;
  return WINDOWS_DEVICE.test(cleaned) ? `${cleaned}_` : cleaned;
}

/** First free `<base>.<ext>`, `<base> 2.<ext>`, ... inside `folder`. */
export function uniquePath(folder: string, base: string, extension: string): string {
  let candidate = join(folder, `${base}.${extension}`);
  let counter = 2;
  while (existsSync(candidate)) {
    candidate = join(folder, `${base} ${counter}.${extension}`);
    counter++;
  }
  return candidate;
}

/** True when `child` is inside `parent` (both absolute). */
export function isInside(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}
