import {
  App,
  FuzzySuggestModal,
  Modal,
  Notice,
  normalizePath,
  TFile,
  TFolder,
} from 'obsidian';

const ROOT_LABEL = '⌂ RAÍZ DEL VAULT';
const DELETE_EXTENSIONS = new Set(['md', 'excalidraw', 'canvas']);

interface FolderOption {
  path: string;
  label: string;
}

export interface VaultNoteCommandDialogs {
  chooseFolder(app: App): Promise<string | null>;
  promptNoteName(app: App): Promise<string | null>;
  chooseDeleteFile(app: App, files: readonly TFile[]): Promise<TFile | null>;
  confirmDelete(app: App, file: TFile): Promise<boolean>;
}

/** Match the file set selected by the Fish `odel` function. */
export function isFishDeleteCandidate(file: TFile, configDir: string): boolean {
  if (file.path === '.trash' || file.path.startsWith('.trash/')) return false;
  if (file.path === configDir || file.path.startsWith(`${configDir}/`)) return false;
  return DELETE_EXTENSIONS.has(file.extension.toLowerCase()) || file.name.startsWith('.');
}

/** Preserve Fish's name rules: trim, reject paths and accept an optional lowercase `.md`. */
export function notePathForFolder(folder: string, rawName: string): string | null {
  const trimmed = rawName.trim();
  if (!trimmed || trimmed.includes('/')) return null;
  const name = trimmed.replace(/\.md$/, '');
  return normalizePath(folder ? `${folder}/${name}.md` : `${name}.md`);
}

class FolderModal extends FuzzySuggestModal<FolderOption> {
  private settled = false;

  constructor(app: App, private resolveSelection: (path: string | null) => void) {
    super(app);
    this.setPlaceholder('Selecciona la carpeta de la nueva nota');
  }

  getItems(): FolderOption[] {
    const folders = this.app.vault.getAllLoadedFiles()
      .filter((entry): entry is TFolder => entry instanceof TFolder)
      .filter((folder) => folder.path !== '/')
      .map((folder) => ({ path: folder.path, label: folder.path }))
      .sort((a, b) => a.path.localeCompare(b.path));
    return [{ path: '', label: ROOT_LABEL }, ...folders];
  }

  getItemText(item: FolderOption): string {
    return item.label;
  }

  onChooseItem(item: FolderOption): void {
    this.settle(item.path);
  }

  onClose(): void {
    // FuzzySuggestModal can close before dispatching onChooseItem.
    queueMicrotask(() => this.settle(null));
  }

  private settle(path: string | null): void {
    if (this.settled) return;
    this.settled = true;
    this.resolveSelection(path);
  }
}

class NoteNameModal extends Modal {
  private settled = false;
  private input!: HTMLInputElement;

  constructor(app: App, private resolveName: (name: string | null) => void) {
    super(app);
  }

  onOpen(): void {
    this.contentEl.empty();
    this.contentEl.createEl('h2', { text: 'Nueva nota' });
    this.contentEl.createEl('p', {
      cls: 'blackboard-vault-command-hint',
      text: 'Escribe solo el nombre. La carpeta ya fue seleccionada.',
    });
    this.input = this.contentEl.createEl('input', {
      type: 'text',
      cls: 'blackboard-vault-command-name',
      placeholder: 'Nombre de la nota',
    });
    const actions = this.contentEl.createDiv({ cls: 'blackboard-conversion-actions' });
    const cancel = actions.createEl('button', { text: 'Cancelar' });
    cancel.addEventListener('click', () => this.close());
    const create = actions.createEl('button', { text: 'Crear o abrir' });
    create.addClass('mod-cta');
    create.addEventListener('click', () => this.submit());
    this.input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        this.submit();
      }
    });
    this.input.focus();
  }

  onClose(): void {
    this.settle(null);
    this.contentEl.empty();
  }

  private submit(): void {
    this.settle(this.input.value);
    this.close();
  }

  private settle(name: string | null): void {
    if (this.settled) return;
    this.settled = true;
    this.resolveName(name);
  }
}

function fuzzyContains(text: string, query: string): boolean {
  let queryIndex = 0;
  for (const char of text.toLocaleLowerCase()) {
    if (char === query[queryIndex]) queryIndex++;
    if (queryIndex === query.length) return true;
  }
  return query.length === 0;
}

class DeleteFileModal extends Modal {
  private settled = false;
  private filtered: TFile[] = [];
  private selectedIndex = 0;
  private listEl!: HTMLElement;
  private previewEl!: HTMLElement;
  private countEl!: HTMLElement;
  private previewRequest = 0;

  constructor(
    app: App,
    private files: readonly TFile[],
    private resolveFile: (file: TFile | null) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass('blackboard-vault-delete-modal');
    this.contentEl.empty();
    this.contentEl.createEl('h2', { text: 'Eliminar archivo' });
    const search = this.contentEl.createEl('input', {
      type: 'search',
      cls: 'blackboard-vault-command-name',
      placeholder: 'Buscar archivo del vault',
    });
    this.countEl = this.contentEl.createDiv({ cls: 'blackboard-vault-command-hint' });
    const body = this.contentEl.createDiv({ cls: 'blackboard-vault-delete-body' });
    this.listEl = body.createDiv({ cls: 'blackboard-vault-delete-list' });
    this.previewEl = body.createDiv({ cls: 'blackboard-vault-delete-preview' });
    search.addEventListener('input', () => {
      this.selectedIndex = 0;
      this.filter(search.value);
    });
    search.addEventListener('keydown', (event) => this.onSearchKey(event));
    this.filter('');
    search.focus();
  }

  onClose(): void {
    this.settle(null);
    this.contentEl.empty();
  }

  private filter(query: string): void {
    const normalized = query.trim().toLocaleLowerCase();
    this.filtered = this.files.filter((file) => fuzzyContains(file.path, normalized));
    this.selectedIndex = Math.min(this.selectedIndex, Math.max(0, this.filtered.length - 1));
    this.renderList();
  }

  private renderList(): void {
    this.listEl.empty();
    this.countEl.textContent = `${this.filtered.length} archivo${this.filtered.length === 1 ? '' : 's'}`;
    for (const [index, file] of this.filtered.slice(0, 200).entries()) {
      const row = this.listEl.createEl('button', {
        cls: 'blackboard-vault-delete-item',
        text: file.path,
      });
      row.toggleClass('is-selected', index === this.selectedIndex);
      row.addEventListener('mouseenter', () => this.select(index));
      row.addEventListener('focus', () => this.select(index));
      row.addEventListener('click', () => this.choose(file));
    }
    if (this.filtered.length > 200) {
      this.listEl.createDiv({
        cls: 'blackboard-vault-command-hint',
        text: 'Escribe más caracteres para reducir los resultados.',
      });
    }
    void this.renderPreview();
  }

  private select(index: number): void {
    if (index < 0 || index >= Math.min(this.filtered.length, 200)) return;
    this.selectedIndex = index;
    for (const [rowIndex, row] of Array.from(this.listEl.querySelectorAll('.blackboard-vault-delete-item')).entries()) {
      row.toggleClass('is-selected', rowIndex === index);
    }
    void this.renderPreview();
  }

  private async renderPreview(): Promise<void> {
    const request = ++this.previewRequest;
    const file = this.filtered[this.selectedIndex];
    this.previewEl.empty();
    if (!file) {
      this.previewEl.createDiv({ cls: 'blackboard-vault-command-hint', text: 'Sin resultados.' });
      return;
    }
    this.previewEl.createEl('strong', { text: file.path });
    const content = this.previewEl.createEl('pre', { text: 'Cargando vista previa…' });
    try {
      const text = await this.app.vault.cachedRead(file);
      if (request !== this.previewRequest) return;
      content.textContent = text.slice(0, 20_000);
    } catch {
      if (request !== this.previewRequest) return;
      content.textContent = 'No se pudo leer la vista previa.';
    }
  }

  private onSearchKey(event: KeyboardEvent): void {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      this.select(Math.min(this.selectedIndex + 1, Math.min(this.filtered.length, 200) - 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      this.select(Math.max(0, this.selectedIndex - 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const file = this.filtered[this.selectedIndex];
      if (file) this.choose(file);
    }
  }

  private choose(file: TFile): void {
    this.settle(file);
    this.close();
  }

  private settle(file: TFile | null): void {
    if (this.settled) return;
    this.settled = true;
    this.resolveFile(file);
  }
}

class ConfirmDeleteModal extends Modal {
  private settled = false;

  constructor(
    app: App,
    private file: TFile,
    private resolveConfirmation: (confirmed: boolean) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    this.contentEl.empty();
    this.contentEl.createEl('h2', { text: 'Mover a la papelera' });
    this.contentEl.createEl('p', { text: 'Archivo seleccionado:' });
    this.contentEl.createEl('code', { text: this.file.path });
    this.contentEl.createEl('p', {
      cls: 'blackboard-vault-command-hint',
      text: 'La eliminación usa la configuración de papelera de Obsidian.',
    });
    const actions = this.contentEl.createDiv({ cls: 'blackboard-conversion-actions' });
    const cancel = actions.createEl('button', { text: 'Cancelar' });
    cancel.addEventListener('click', () => this.close());
    const remove = actions.createEl('button', { text: 'Mover a la papelera' });
    remove.addClass('mod-warning');
    remove.addEventListener('click', () => {
      this.settle(true);
      this.close();
    });
  }

  onClose(): void {
    this.settle(false);
    this.contentEl.empty();
  }

  private settle(confirmed: boolean): void {
    if (this.settled) return;
    this.settled = true;
    this.resolveConfirmation(confirmed);
  }
}

const DEFAULT_DIALOGS: VaultNoteCommandDialogs = {
  chooseFolder: (app) => new Promise((resolve) => new FolderModal(app, resolve).open()),
  promptNoteName: (app) => new Promise((resolve) => new NoteNameModal(app, resolve).open()),
  chooseDeleteFile: (app, files) =>
    new Promise((resolve) => new DeleteFileModal(app, files, resolve).open()),
  confirmDelete: (app, file) =>
    new Promise((resolve) => new ConfirmDeleteModal(app, file, resolve).open()),
};

export class VaultNoteCommands {
  constructor(
    private app: App,
    private dialogs: VaultNoteCommandDialogs = DEFAULT_DIALOGS,
  ) {}

  async createNote(): Promise<void> {
    try {
      const folder = await this.dialogs.chooseFolder(this.app);
      if (folder === null) return;
      const rawName = await this.dialogs.promptNoteName(this.app);
      if (rawName === null) return;
      const path = notePathForFolder(folder, rawName);
      if (!path) {
        new Notice(rawName.trim() ? 'El nombre no debe contener “/”.' : 'Nombre vacío. Cancelado.');
        return;
      }
      const existing = this.app.vault.getAbstractFileByPath(path);
      if (existing instanceof TFile) {
        new Notice(`La nota ya existe: ${path}`);
        await this.app.workspace.getLeaf(false).openFile(existing);
        return;
      }
      if (existing) {
        new Notice(`La ruta ya está ocupada: ${path}`, 8000);
        return;
      }
      const file = await this.app.vault.create(path, '');
      await this.app.workspace.getLeaf(false).openFile(file);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      new Notice(`No se pudo crear la nota: ${message}`, 8000);
    }
  }

  async deleteFile(): Promise<void> {
    try {
      const files = this.app.vault.getFiles()
        .filter((file) => isFishDeleteCandidate(file, this.app.vault.configDir))
        .sort((a, b) => a.path.localeCompare(b.path));
      const file = await this.dialogs.chooseDeleteFile(this.app, files);
      if (!file) return;
      if (!await this.dialogs.confirmDelete(this.app, file)) {
        new Notice('Cancelado.');
        return;
      }
      await this.app.fileManager.trashFile(file);
      new Notice(`Movido a la papelera: ${file.path}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      new Notice(`No se pudo eliminar el archivo: ${message}`, 8000);
    }
  }
}
