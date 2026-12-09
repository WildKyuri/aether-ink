import { readFile } from 'node:fs/promises';
import type { AppSettings } from '../shared/api';
import { atomicWrite } from './fs-repository';
import { DEFAULT_PRECISION_INK } from '../core/precision-ink';

const HEX = /^#[0-9a-fA-F]{6}$/;
const MODEL = /^[A-Za-z0-9._:/-]{1,120}$/;

export const DEFAULT_SETTINGS: AppSettings = {
  boardBackground: '#0b0d10',
  penColor: '#f2f4f8',
  penSize: 2,
  highlighterColor: '#ffe14d',
  highlighterSize: 22,
  eraserSize: 8,
  paletteColors: ['#f2f4f8', '#ff5c5c', '#7bd88f', '#6cb6ff', '#ffd166', '#c792ea', '#22d3ee', '#9aa4b2'],
  defaultPageGuide: 'a4-cornell',
  writingMode: 'precision',
  writingSmoothing: DEFAULT_PRECISION_INK.smoothing,
  writingPressureCurve: DEFAULT_PRECISION_INK.pressureCurve,
  ollamaBaseUrl: 'http://127.0.0.1:11434',
  ollamaModel: 'glm-ocr:q8_0',
  ollamaTimeoutSeconds: 180,
  ollamaMaxRetries: 3,
  lastDocumentId: null,
};

function localUrl(value: string): string {
  const url = new URL(value);
  const path = url.pathname.replace(/\/+$/, '');
  if (url.protocol !== 'http:') throw new Error('La URL debe usar http://');
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error('Ollama debe ser local (127.0.0.1 o localhost).');
  }
  if (url.port && url.port !== '11434') throw new Error('Ollama debe usar el puerto 11434.');
  if (path !== '' && path !== '/v1') throw new Error('La ruta debe estar vacía o ser /v1.');
  return url.origin;
}

function clamp(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function hex(value: unknown, fallback: string): string {
  return typeof value === 'string' && HEX.test(value) ? value : fallback;
}

export function validateSettings(raw: unknown, base: AppSettings = DEFAULT_SETTINGS): AppSettings {
  const value = (raw && typeof raw === 'object' ? raw : {}) as Partial<AppSettings>;
  const modes = ['free', 'a4-portrait', 'letter-portrait', 'a4-cornell', 'letter-cornell'] as const;
  let baseUrl = base.ollamaBaseUrl;
  if (typeof value.ollamaBaseUrl === 'string') {
    try {
      baseUrl = localUrl(value.ollamaBaseUrl.trim());
    } catch {
      baseUrl = DEFAULT_SETTINGS.ollamaBaseUrl;
    }
  }
  const palette = Array.isArray(value.paletteColors) && value.paletteColors.length === 8
    ? value.paletteColors.map((color, index) => hex(color, DEFAULT_SETTINGS.paletteColors[index]))
    : [...base.paletteColors];
  return {
    boardBackground: hex(value.boardBackground, base.boardBackground),
    penColor: hex(value.penColor, base.penColor),
    penSize: clamp(value.penSize, base.penSize, 0.5, 64),
    highlighterColor: hex(value.highlighterColor, base.highlighterColor),
    highlighterSize: clamp(value.highlighterSize, base.highlighterSize, 2, 128),
    eraserSize: clamp(value.eraserSize, base.eraserSize, 2, 128),
    paletteColors: palette,
    defaultPageGuide: modes.includes(value.defaultPageGuide as typeof modes[number])
      ? (value.defaultPageGuide as AppSettings['defaultPageGuide'])
      : base.defaultPageGuide,
    writingMode: value.writingMode === 'classic' || value.writingMode === 'precision'
      ? value.writingMode : base.writingMode,
    writingSmoothing: clamp(value.writingSmoothing, base.writingSmoothing, 0, 1),
    writingPressureCurve: clamp(value.writingPressureCurve, base.writingPressureCurve, 0.5, 2),
    ollamaBaseUrl: baseUrl,
    ollamaModel: typeof value.ollamaModel === 'string' && MODEL.test(value.ollamaModel.trim())
      ? value.ollamaModel.trim()
      : base.ollamaModel,
    ollamaTimeoutSeconds: clamp(value.ollamaTimeoutSeconds, base.ollamaTimeoutSeconds, 5, 600),
    ollamaMaxRetries: Math.round(clamp(value.ollamaMaxRetries, base.ollamaMaxRetries, 1, 3)),
    lastDocumentId: typeof value.lastDocumentId === 'string' && value.lastDocumentId.length <= 64
      ? value.lastDocumentId
      : null,
  };
}

/** Settings are small and non-secret; the file lives next to the library, not inside it. */
export class SettingsService {
  private current: AppSettings = DEFAULT_SETTINGS;
  private pendingWrite = Promise.resolve();

  constructor(private readonly file: string) {}

  async load(): Promise<AppSettings> {
    try {
      this.current = validateSettings(JSON.parse(await readFile(this.file, 'utf8')));
    } catch {
      this.current = { ...DEFAULT_SETTINGS };
    }
    return this.get();
  }

  get(): AppSettings {
    return { ...this.current, paletteColors: [...this.current.paletteColors] };
  }

  update(patch: Partial<AppSettings>): Promise<AppSettings> {
    const save = this.pendingWrite.then(async () => {
      const next = validateSettings({ ...this.current, ...patch }, this.current);
      await atomicWrite(this.file, JSON.stringify(next, null, 2));
      this.current = next;
      return this.get();
    });
    this.pendingWrite = save.then(() => {}, () => {});
    return save;
  }
}
