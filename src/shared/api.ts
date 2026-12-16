import type { BlackboardFile } from '../core/entities';
import type { PageGuide, PageGuideMode } from '../core/page-guide';
import type { LibraryPlacement } from '../core/insertion';

/** Typed contract shared by main, preload and renderer. No Node types leak into renderer. */

export interface DocumentSummary {
  readonly id: string;
  readonly name: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface FolderSummary {
  readonly id: string;
  readonly name: string;
  readonly parentId: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface BoardSummary extends DocumentSummary {
  readonly kind: 'board';
  readonly folderId: string | null;
}

export interface NotebookSummary {
  readonly kind: 'notebook';
  readonly id: string;
  readonly name: string;
  readonly folderId: string | null;
  readonly pageCount: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface LibraryTree {
  readonly order: readonly string[];
  readonly folders: readonly FolderSummary[];
  readonly boards: readonly BoardSummary[];
  readonly notebooks: readonly NotebookSummary[];
}

export interface NotebookPageInfo {
  readonly id: string;
  readonly name: string;
  readonly position: number;
  readonly updatedAt: number;
  readonly available: boolean;
}

export interface OpenNotebook {
  readonly id: string;
  readonly name: string;
  readonly folderId: string | null;
  readonly pages: readonly NotebookPageInfo[];
  readonly warnings: readonly string[];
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

export interface OpenPage extends OpenDocument {
  readonly kind: 'page';
  readonly notebookId: string;
  readonly notebookName: string;
  readonly pages: readonly NotebookPageInfo[];
}

export interface NotebookSnapshot {
  readonly name: string;
  readonly ocrProfile: string;
  readonly pages: readonly {
    readonly id: string;
    readonly name: string;
    readonly file: BlackboardFile | null;
    readonly revision: string | null;
  }[];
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
  readonly profile?: string;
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

export interface BundleExportRequest {
  readonly folder?: string;
  readonly note: MarkdownExportRequest | null;
  /** One independent note per page. Empty when the caller only wants the combined note. */
  readonly pages: readonly MarkdownExportRequest[];
}

export interface BundleExportResult {
  readonly note: MarkdownExportResult | null;
  readonly pages: readonly MarkdownExportResult[];
}

export type VectorExportResult = { ok: true; path: string } | { ok: false; message: string };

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
    create(name: string, folderId?: string | null): Promise<DocumentSummary>;
    open(id: string): Promise<OpenDocument>;
    save(id: string, token: string, json: string): Promise<SaveResult>;
    flush(id: string): Promise<void>;
    import(sourcePath?: string): Promise<DocumentSummary | null>;
    rename(id: string, name: string): Promise<DocumentSummary>;
    moveToTrash(id: string): Promise<void>;
    reveal(id: string): Promise<void>;
    confirmRecovery(id: string, token: string): Promise<void>;
    readyToEdit(): Promise<void>;
    closeWindow(saved: boolean): Promise<void>;
    onCloseRequest(callback: () => void): () => void;
    onSaveState(callback: (event: SaveStateEvent) => void): () => void;
    onExternalChange(callback: (payload: { id: string; file: BlackboardFile }) => void): () => void;
  };
  readonly library: {
    tree(): Promise<LibraryTree>;
    place(id: string, targetId: string | null, placement: LibraryPlacement): Promise<void>;
    createFolder(name: string, parentId: string | null): Promise<FolderSummary>;
    renameFolder(id: string, name: string): Promise<FolderSummary>;
    moveFolder(id: string, parentId: string | null): Promise<void>;
    deleteFolder(id: string): Promise<void>;
    move(id: string, kind: 'board' | 'notebook', folderId: string | null): Promise<void>;
    createNotebook(name: string, folderId: string | null): Promise<NotebookSummary>;
    renameNotebook(id: string, name: string): Promise<NotebookSummary>;
    moveNotebookToTrash(id: string): Promise<void>;
  };
  readonly notebooks: {
    open(id: string): Promise<OpenNotebook>;
    openPage(notebookId: string, pageId: string): Promise<OpenPage>;
    pageFile(notebookId: string, pageId: string): Promise<BlackboardFile>;
    snapshot(notebookId: string): Promise<NotebookSnapshot>;
    deletedPages(notebookId: string): Promise<Array<{ id: string; name: string }>>;
    addPage(notebookId: string, afterPageId?: string | null, name?: string, pageGuide?: PageGuide): Promise<NotebookPageInfo>;
    duplicatePage(notebookId: string, pageId: string): Promise<NotebookPageInfo>;
    renamePage(notebookId: string, pageId: string, name: string): Promise<NotebookPageInfo>;
    reorderPages(notebookId: string, orderedIds: readonly string[]): Promise<void>;
    deletePage(notebookId: string, pageId: string): Promise<void>;
    restorePage(notebookId: string, pageId: string): Promise<NotebookPageInfo | null>;
    movePage(fromNotebook: string, pageId: string, toNotebook: string, afterPageId?: string | null): Promise<NotebookPageInfo>;
    copyPage(fromNotebook: string, pageId: string, toNotebook: string, afterPageId?: string | null): Promise<NotebookPageInfo>;
    importBoard(notebookId: string, boardId: string, afterPageId?: string | null): Promise<NotebookPageInfo>;
    convertBoard(notebookId: string, boardId: string, afterPageId?: string | null): Promise<NotebookPageInfo>;
  };
  readonly settings: {
    get(): Promise<AppSettings>;
    update(patch: Partial<AppSettings>): Promise<AppSettings>;
  };
  readonly ocr: {
    status(): Promise<OcrStatus>;
    run(request: OcrRequest): Promise<OcrResult>;
    cancel(requestId: string): Promise<void>;
    releaseProfile(profile: string): Promise<void>;
  };
  readonly export: {
    pickFolder(): Promise<string | null>;
    markdown(request: MarkdownExportRequest): Promise<MarkdownExportResult | null>;
    bundle(request: BundleExportRequest): Promise<BundleExportResult | null>;
    vector(documentName: string, json: string, folder: string): Promise<VectorExportResult>;
    openFolder(folder: string): Promise<void>;
  };
}
