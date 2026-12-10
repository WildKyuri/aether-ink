import type { BlackboardFile } from '../core/entities';
import type { PageGuideMode } from '../core/page-guide';

/** Typed contract shared by main, preload and renderer. No Node types leak into renderer. */

export interface DocumentSummary {
  readonly id: string;
  readonly name: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface OpenDocument {
  readonly id: string;
  /** Per-open identity token. A commit carrying another token is refused by main. */
  readonly token: string;
  readonly name: string;
  readonly file: BlackboardFile;
  readonly readonly: boolean;
  readonly recovery: { savedAt: number; strokeCount: number } | null;
  readonly warnings: string[];
}

export type SaveStatus = 'saved' | 'saving' | 'error' | 'conflict' | 'readonly' | 'recovered';

export interface SaveStateEvent {
  readonly id: string;
  readonly status: SaveStatus;
  readonly error?: string;
}

export interface SaveResult {
  readonly status: 'queued';
}

export interface AppSettings {
  readonly boardBackground: string;
  readonly penColor: string;
  readonly penSize: number;
  readonly highlighterColor: string;
  readonly highlighterSize: number;
  readonly eraserSize: number;
  readonly paletteColors: string[];
  readonly defaultPageGuide: PageGuideMode;
  readonly writingMode: 'precision' | 'classic';
  readonly writingSmoothing: number;
  readonly writingPressureCurve: number;
  readonly ollamaBaseUrl: string;
  readonly ollamaModel: string;
  readonly ollamaTimeoutSeconds: number;
  readonly ollamaMaxRetries: number;
  readonly lastDocumentId: string | null;
}

export interface OcrStatus {
  readonly available: boolean;
  readonly model: string;
  readonly models: string[];
  readonly error?: string;
}

export interface OcrRequest {
  readonly requestId?: string;
  readonly pngBase64: string;
  readonly sourcePath: string;
}

export interface OcrResult {
  readonly markdown: string;
  readonly model: string;
  readonly durationMs: number;
}

export interface ExportAsset {
  readonly fileName: string;
  readonly mimeType: 'image/svg+xml';
  readonly data: string;
}

export interface MarkdownExportRequest {
  readonly documentName: string;
  readonly markdown: string;
  readonly assets: readonly ExportAsset[];
  /** Relative asset folder already referenced by the Markdown, e.g. `assets/1a2b3c4d`. */
  readonly assetFolder: string;
  readonly folder?: string;
}

export interface MarkdownExportResult {
  readonly notePath: string;
  readonly assetFolder: string | null;
  readonly created: boolean;
}

export interface AppInfo {
  readonly version: string;
  readonly platform: NodeJS.Platform;
  readonly libraryPath: string;
}

export interface AetherApi {
  readonly app: {
    info(): Promise<AppInfo>;
  };
  readonly documents: {
    list(): Promise<DocumentSummary[]>;
    create(name: string): Promise<DocumentSummary>;
    open(id: string): Promise<OpenDocument>;
    save(id: string, token: string, json: string): Promise<SaveResult>;
    flush(id: string): Promise<void>;
    import(sourcePath?: string): Promise<DocumentSummary | null>;
    rename(id: string, name: string): Promise<DocumentSummary>;
    moveToTrash(id: string): Promise<void>;
    reveal(id: string): Promise<void>;
    confirmRecovery(id: string, token: string): Promise<void>;
    onSaveState(callback: (event: SaveStateEvent) => void): () => void;
    onExternalChange(callback: (payload: { id: string; file: BlackboardFile }) => void): () => void;
  };
  readonly settings: {
    get(): Promise<AppSettings>;
    update(patch: Partial<AppSettings>): Promise<AppSettings>;
  };
  readonly ocr: {
    status(): Promise<OcrStatus>;
    run(request: OcrRequest): Promise<OcrResult>;
    cancel(requestId: string): Promise<void>;
  };
  readonly export: {
    pickFolder(): Promise<string | null>;
    markdown(request: MarkdownExportRequest): Promise<MarkdownExportResult | null>;
  };
}
