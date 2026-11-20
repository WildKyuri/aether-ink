import { describe, expect, it, vi } from 'vitest';
import { TFile } from 'obsidian';
import {
  isFishDeleteCandidate,
  notePathForFolder,
  VaultNoteCommands,
  type VaultNoteCommandDialogs,
} from '../src/presentation/vault-note-commands';

function file(path: string): TFile {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return Object.assign(new TFile(), {
    path,
    name,
    extension: name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : '',
  });
}

function dialogs(overrides: Partial<VaultNoteCommandDialogs> = {}): VaultNoteCommandDialogs {
  return {
    chooseFolder: vi.fn().mockResolvedValue('Clases'),
    promptNoteName: vi.fn().mockResolvedValue('Álgebra'),
    chooseDeleteFile: vi.fn().mockResolvedValue(null),
    confirmDelete: vi.fn().mockResolvedValue(false),
    ...overrides,
  };
}

function app(files: TFile[] = []): any {
  const openFile = vi.fn().mockResolvedValue(undefined);
  return {
    vault: {
      configDir: '.obsidian',
      getAbstractFileByPath: vi.fn().mockReturnValue(null),
      create: vi.fn(async (path: string) => file(path)),
      getFiles: vi.fn(() => files),
    },
    workspace: {
      openFile,
      getLeaf: vi.fn(() => ({ openFile })),
    },
    fileManager: {
      trashFile: vi.fn().mockResolvedValue(undefined),
    },
  };
}

describe('Fish-compatible vault note commands', () => {
  it('builds note paths with the same name rules as onew', () => {
    expect(notePathForFolder('', '  Nueva nota  ')).toBe('Nueva nota.md');
    expect(notePathForFolder('Clases', 'Álgebra.md')).toBe('Clases/Álgebra.md');
    expect(notePathForFolder('Clases', '')).toBeNull();
    expect(notePathForFolder('Clases', 'otra/carpeta')).toBeNull();
  });

  it('creates and opens a note in the selected folder', async () => {
    const environment = app();
    const command = new VaultNoteCommands(environment, dialogs());

    await command.createNote();

    expect(environment.vault.create).toHaveBeenCalledWith('Clases/Álgebra.md', '');
    const created = await environment.vault.create.mock.results[0].value;
    expect(environment.workspace.openFile).toHaveBeenCalledWith(created);
  });

  it('opens an existing note instead of overwriting it', async () => {
    const existing = file('Clases/Álgebra.md');
    const environment = app();
    environment.vault.getAbstractFileByPath.mockReturnValue(existing);
    const command = new VaultNoteCommands(environment, dialogs());

    await command.createNote();

    expect(environment.vault.create).not.toHaveBeenCalled();
    expect(environment.workspace.openFile).toHaveBeenCalledWith(existing);
  });

  it('cancels note creation when folder or name selection is cancelled', async () => {
    const environment = app();
    await new VaultNoteCommands(environment, dialogs({
      chooseFolder: vi.fn().mockResolvedValue(null),
    })).createNote();
    await new VaultNoteCommands(environment, dialogs({
      promptNoteName: vi.fn().mockResolvedValue(null),
    })).createNote();

    expect(environment.vault.create).not.toHaveBeenCalled();
  });

  it('matches odel file types and excludes Obsidian internals and trash', () => {
    expect(isFishDeleteCandidate(file('Nota.md'), '.obsidian')).toBe(true);
    expect(isFishDeleteCandidate(file('Mapa.canvas'), '.obsidian')).toBe(true);
    expect(isFishDeleteCandidate(file('Dibujo.excalidraw'), '.obsidian')).toBe(true);
    expect(isFishDeleteCandidate(file('.oculto'), '.obsidian')).toBe(true);
    expect(isFishDeleteCandidate(file('imagen.png'), '.obsidian')).toBe(false);
    expect(isFishDeleteCandidate(file('.obsidian/workspace.json'), '.obsidian')).toBe(false);
    expect(isFishDeleteCandidate(file('.trash/Nota.md'), '.obsidian')).toBe(false);
  });

  it('offers only odel candidates, confirms and uses Obsidian trash', async () => {
    const target = file('Notas/Borrar.md');
    const environment = app([
      file('imagen.png'),
      file('.trash/Anterior.md'),
      target,
      file('Mapa.canvas'),
    ]);
    const chooseDeleteFile = vi.fn().mockResolvedValue(target);
    const confirmDelete = vi.fn().mockResolvedValue(true);
    const command = new VaultNoteCommands(environment, dialogs({
      chooseDeleteFile,
      confirmDelete,
    }));

    await command.deleteFile();

    expect(chooseDeleteFile.mock.calls[0][1].map((entry: TFile) => entry.path))
      .toEqual(['Mapa.canvas', 'Notas/Borrar.md']);
    expect(confirmDelete).toHaveBeenCalledWith(environment, target);
    expect(environment.fileManager.trashFile).toHaveBeenCalledWith(target);
  });

  it('does not delete when selection or confirmation is cancelled', async () => {
    const target = file('Borrar.md');
    const environment = app([target]);
    await new VaultNoteCommands(environment, dialogs()).deleteFile();
    await new VaultNoteCommands(environment, dialogs({
      chooseDeleteFile: vi.fn().mockResolvedValue(target),
      confirmDelete: vi.fn().mockResolvedValue(false),
    })).deleteFile();

    expect(environment.fileManager.trashFile).not.toHaveBeenCalled();
  });
});
