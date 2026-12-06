import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DEFAULT_PLUGIN_SETTINGS, validateSettings } from '../src/domain/entities';
import { installObsidianDom } from './setup';

vi.mock('../src/presentation/canvas-integration');
vi.mock('../src/presentation/embed');
vi.mock('../src/presentation/settings');
vi.mock('../src/presentation/blackboard-view', () => ({
  BlackboardView: vi.fn(),
  VIEW_TYPE: 'blackboard-view',
  FILE_EXTENSION: 'blackboard',
}));
vi.mock('../src/infrastructure/obsidian-drawing-repository', () => ({
  ObsidianDrawingRepository: class {
    load = vi.fn();
    save = vi.fn();
    writeRaw = vi.fn();
    create = vi.fn();
    exists = vi.fn();
    ensureFolder = vi.fn();
    delete = vi.fn();
    rename = vi.fn();
  },
}));
vi.mock('../src/application/use-cases/create-drawing', () => ({
  CreateDrawingUseCase: class {
    execute = vi.fn().mockResolvedValue('Blackboard/Drawing 123.blackboard');
  },
}));
vi.mock('../src/application/use-cases/export-svg', () => ({
  ExportSvgUseCase: class {
    execute = vi.fn().mockResolvedValue(undefined);
  },
}));
vi.mock('../src/domain/entities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/domain/entities')>();
  return {
    ...actual,
    createDefaultFile: vi.fn().mockReturnValue({
      version: 1,
      strokes: [],
      background: { color: '#1a1a2e' },
      viewport: { x: 0, y: 0, zoom: 1 },
      settings: { smoothing: 0.5, streamline: 0.5 },
    }),
  };
});

import BlackboardPlugin, { isPillHostViewType } from '../src/main';
import { TFile } from 'obsidian';
import { patchCanvas, insertDrawingAtCursor, insertExistingDrawing } from '../src/presentation/canvas-integration';
import { mountBlackboardEmbed } from '../src/presentation/embed';
import { BlackboardView } from '../src/presentation/blackboard-view';
import { ToolManager } from '../src/domain/tool-manager';

function createPlugin(settingsOverrides: Partial<typeof DEFAULT_PLUGIN_SETTINGS> = {}): BlackboardPlugin {
  const plugin = new BlackboardPlugin();
  plugin.settings = { ...DEFAULT_PLUGIN_SETTINGS, ...settingsOverrides };
  plugin.app = {
    vault: {
      create: vi.fn().mockResolvedValue(undefined),
      createFolder: vi.fn().mockResolvedValue(undefined),
      modify: vi.fn().mockResolvedValue(undefined),
      read: vi.fn().mockResolvedValue('{"version":1}'),
      getAbstractFileByPath: vi.fn().mockReturnValue(null),
      on: vi.fn().mockReturnValue({ type: 'event' }),
    },
    workspace: {
      getActiveFile: vi.fn().mockReturnValue(null),
      getLeaf: vi.fn().mockReturnValue({ openFile: vi.fn() }),
      on: vi.fn().mockReturnValue({ type: 'event' }),
      iterateAllLeaves: vi.fn(),
    },
    metadataCache: {
      getFirstLinkpathDest: vi.fn().mockReturnValue(null),
    },
  };
  return plugin;
}

describe('BlackboardPlugin', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('loadSettings', () => {
    it('merges saved data with defaults', async () => {
      const plugin = createPlugin();
      plugin.loadData = vi.fn().mockResolvedValue({ drawingFolder: 'custom-folder' });

      await plugin.loadSettings();

      expect(plugin.settings.drawingFolder).toBe('custom-folder');
    });

    it('validates settings after loading', async () => {
      const plugin = createPlugin();
      plugin.loadData = vi.fn().mockResolvedValue({ newFileLocation: 'somewhere' });

      await plugin.loadSettings();

      expect(plugin.settings.newFileLocation).toBe('fixed');
    });
  });

  describe('embedded conversion destination', () => {
    it('resolves the note owning the embed instead of the globally active note', () => {
      const plugin = createPlugin();
      const ownerContainer = document.createElement('div');
      const embed = ownerContainer.createDiv({ cls: 'internal-embed' });
      const otherContainer = document.createElement('div');
      const owner = Object.assign(new TFile(), { path: 'Clases/Correcta.md', extension: 'md' });
      const other = Object.assign(new TFile(), { path: 'Clases/Activa.md', extension: 'md' });
      plugin.app.workspace.getActiveFile = vi.fn().mockReturnValue(other);
      plugin.app.workspace.iterateAllLeaves = (callback: (leaf: any) => void) => {
        callback({ view: { containerEl: otherContainer, file: other } });
        callback({ view: { containerEl: ownerContainer, file: owner } });
      };

      expect((plugin as any).markdownNotePathForElement(embed)).toBe('Clases/Correcta.md');
      expect(plugin.app.workspace.getActiveFile).not.toHaveBeenCalled();
    });

    it('does not infer a Markdown destination from a Canvas owner', () => {
      const plugin = createPlugin();
      const containerEl = document.createElement('div');
      const embed = containerEl.createDiv();
      const canvas = Object.assign(new TFile(), { path: 'Mapa.canvas', extension: 'canvas' });
      plugin.app.workspace.iterateAllLeaves = (callback: (leaf: any) => void) => {
        callback({ view: { containerEl, file: canvas } });
      };
      expect((plugin as any).markdownNotePathForElement(embed)).toBeNull();
    });
  });

  describe('saveSettings', () => {
    it('calls saveData with current settings', async () => {
      const plugin = createPlugin();

      await plugin.saveSettings();

      expect(plugin.saveData).toHaveBeenCalledWith(plugin.settings);
    });
  });

  describe('onload', () => {
    function toolbarWorkspace() {
      const plugin = createPlugin();
      const workspace = plugin.app.workspace;
      const host = document.body.createDiv();
      const leaves: { view: ReturnType<typeof makeView> }[] = [];
      workspace.containerEl = host;
      workspace.iterateAllLeaves = (callback: (leaf: (typeof leaves)[number]) => void) => leaves.forEach(callback);
      workspace.onLayoutReady = (ready: () => void) => ready();

      function makeView(containerEl: HTMLElement, type: string, path: string) {
        const file = Object.assign(new TFile(), { path, extension: path.split('.').at(-1) });
        return { containerEl, contentEl: containerEl.createDiv({ cls: 'view-content' }), getViewType: () => type, file };
      }
      function createLeaf(type: string, path: string, parent = host) {
        const container = parent.createDiv({ cls: 'workspace-leaf' });
        const leaf = { view: makeView(container, type, path) };
        leaves.push(leaf);
        return leaf;
      }
      function mount(view: ReturnType<typeof makeView>) {
        const element = view.contentEl.createDiv();
        const surface = {
          activeTool: 'pen' as const, activeSize: 2, activeColor: '#ffffff', penColor: '#ffffff',
          highlighterColor: '#ffff00', canUndo: () => false, canRedo: () => false,
          setTool: vi.fn(), setColor: vi.fn(), setSize: vi.fn(), undo: vi.fn(), redo: vi.fn(), clearAll: vi.fn(),
        };
        plugin.surfaceManager.register(surface, element);
        return { surface, element };
      }
      function emit(name: string, ...args: unknown[]) {
        for (const [event, callback] of vi.mocked(workspace.on).mock.calls) {
          if (event === name) (callback as (...args: unknown[]) => void)(...args);
        }
      }
      function dispose() {
        for (const callback of vi.mocked(plugin.register).mock.calls) callback[0]();
        host.remove();
      }
      return { plugin, workspace, host, makeView, createLeaf, mount, emit, dispose };
    }

    it.each(['new note in the same tab', 'new note in an extra tab'])(
      'keeps the native file-open transition hidden through layout and deferred routing (%s)',
      async (placement) => {
        vi.useFakeTimers();
        const app = toolbarWorkspace();
        try {
          const leaf = app.createLeaf('blackboard-view', 'A.blackboard');
          leaf.view.containerEl.addClass('mod-active');
          app.workspace.activeLeaf = leaf;
          const original = app.mount(leaf.view);
          await app.plugin.onload();
          const root = app.host.querySelector<HTMLElement>('.blackboard-global-toolbar')!;
          const pen = root.querySelector<HTMLButtonElement>('[data-tool="pen"]')!;
          expect(root.style.display).toBe('');
          expect(pen.disabled).toBe(false);

          // Obsidian has announced the native button's new file but the outgoing view is still live.
          const plain = Object.assign(new TFile(), { path: 'Untitled.md', extension: 'md' });
          app.emit('file-open', plain);
          expect(root.style.display).toBe('none');
          app.emit('layout-change');
          expect(root.style.display).toBe('none');
          await vi.runAllTimersAsync();
          expect(root.style.display).toBe('none');
          expect(pen.disabled).toBe(true);
          app.plugin.surfaceManager.setActive(original.surface);
          expect(root.style.display).toBe('none');

          const nextLeaf = placement === 'new note in the same tab' ? leaf : app.createLeaf('markdown', plain.path);
          const previousView = leaf.view;
          if (nextLeaf === leaf) nextLeaf.view = app.makeView(leaf.view.containerEl, 'markdown', plain.path);
          app.workspace.activeLeaf = nextLeaf;
          app.emit('active-leaf-change', nextLeaf);
          app.emit('layout-change');
          // The outgoing drawing is still connected and its DOM active flag deliberately stale.
          expect(original.element.isConnected).toBe(true);
          expect(root.style.display).toBe('none');
          expect(pen.disabled).toBe(true);

          const existing = app.createLeaf('markdown', 'Existing.md');
          app.workspace.activeLeaf = existing;
          app.emit('file-open', existing.view.file);
          app.emit('active-leaf-change', existing);
          expect(root.style.display).toBe('none');

          leaf.view = previousView;
          app.workspace.activeLeaf = leaf;
          app.emit('file-open', leaf.view.file);
          app.emit('active-leaf-change', leaf);
          app.emit('file-open', plain);
          app.emit('file-open', leaf.view.file); // The last open intent wins without draining timers.
          await vi.runAllTimersAsync();
          expect(root.style.display).toBe('');
          pen.click();
          expect(original.surface.setTool).toHaveBeenCalledExactlyOnceWith('pen');
        } finally {
          app.dispose();
          vi.useRealTimers();
        }
      },
    );

    it('routes controls to the actual pane and window, dropping hidden, detached and destroyed surfaces', async () => {
      vi.useFakeTimers();
      const app = toolbarWorkspace();
      const frame = document.body.createEl('iframe');
      const popout = frame.contentWindow!;
      installObsidianDom(popout as Window & typeof globalThis);
      try {
        const outgoing = app.createLeaf('blackboard-view', 'Outgoing.blackboard');
        outgoing.view.containerEl.addClass('mod-active');
        const old = app.mount(outgoing.view);
        const created = app.createLeaf('blackboard-view', 'New.blackboard');
        const board = app.mount(created.view);
        const other = app.createLeaf('canvas', 'Other.canvas', popout.document.body);
        other.view.containerEl.addClass('mod-active');
        const canvas = app.mount(other.view);
        app.workspace.activeLeaf = outgoing;
        await app.plugin.onload();
        const root = app.host.querySelector<HTMLElement>('.blackboard-global-toolbar')!;
        const tool = root.querySelector<HTMLButtonElement>('[data-tool="pen"]')!;
        const popTool = popout.document.querySelector<HTMLButtonElement>('[data-tool="pen"]')!;
        app.workspace.activeLeaf = created;
        app.emit('file-open', created.view.file);
        app.emit('active-leaf-change', created);
        expect(root.style.display).toBe('');
        tool.click();
        expect(board.surface.setTool).toHaveBeenCalledExactlyOnceWith('pen');
        expect(old.surface.setTool).not.toHaveBeenCalled();
        popTool.click();
        expect(canvas.surface.setTool).toHaveBeenCalledExactlyOnceWith('pen');

        const modal = document.body.createDiv({ cls: 'modal-container' });
        modal.createEl('input').focus();
        app.emit('layout-change');
        modal.remove();
        app.emit('layout-change');
        expect(tool.disabled).toBe(false);

        board.element.hidden = true;
        app.emit('layout-change');
        expect(tool.disabled).toBe(true);
        expect(root.style.display).toBe('none');
        board.element.hidden = false;
        app.emit('layout-change');
        expect(tool.disabled).toBe(false);
        board.element.remove();
        app.emit('layout-change');
        expect(tool.disabled).toBe(true);
        app.plugin.surfaceManager.unregister(board.surface);
        created.view.containerEl.remove(); // Active split closes while workspace still reports it.
        app.emit('layout-change');
        expect(root.style.display).toBe('none');
        expect(popTool.disabled).toBe(false);

        const markdown = app.createLeaf('markdown', 'Embed.md');
        const embed = app.mount(markdown.view);
        app.workspace.activeLeaf = markdown;
        app.emit('file-open', markdown.view.file);
        app.emit('active-leaf-change', markdown);
        app.plugin.surfaceManager.setActive(embed.surface);
        expect(root.style.display).toBe('none'); // Cornell's Markdown embed policy remains in effect.
        expect(app.plugin.surfaceManager.getActive()).toBe(embed.surface);
        expect(popTool.disabled).toBe(false);

        // Creating Markdown in the popout must not change another window's binding.
        outgoing.view.containerEl.addClass('mod-active');
        app.workspace.activeLeaf = other;
        vi.stubGlobal('activeWindow', popout);
        app.emit('file-open', Object.assign(new TFile(), { path: 'Popout.md', extension: 'md' }));
        app.emit('layout-change');
        expect(popTool.disabled).toBe(true);
        expect(tool.disabled).toBe(false);
      } finally {
        vi.unstubAllGlobals();
        app.dispose();
        frame.remove();
        vi.useRealTimers();
      }
    });

    it.each(['directly to A', 'through B then A'])(
      'rebinds the toolbar after native new-note navigation %s without requiring file-open on return',
      async (route) => {
        vi.useFakeTimers();
        const app = toolbarWorkspace();
        try {
          const boardA = app.createLeaf('blackboard-view', 'Blackboard/A.blackboard');
          const a = app.mount(boardA.view);
          const boardB = app.createLeaf('blackboard-view', 'Blackboard/B.blackboard');
          const b = app.mount(boardB.view);
          app.workspace.activeLeaf = boardA;
          await app.plugin.onload();
          const root = app.host.querySelector<HTMLElement>('.blackboard-global-toolbar')!;
          const pen = root.querySelector<HTMLButtonElement>('[data-tool="pen"]')!;
          expect(root.style.display).toBe('');

          const note = app.createLeaf('markdown', 'Untitled.md');
          // The native creation has signaled the file, but the new tab is still mounting.
          app.emit('file-open', note.view.file);
          expect(root.style.display).toBe('none');
          app.emit('layout-change');
          expect(pen.disabled).toBe(true);
          boardA.view.containerEl.hidden = true;
          app.workspace.activeLeaf = note;
          Object.assign(note.view, { file: null }); // The view is already Markdown before its file state settles.
          app.emit('active-leaf-change', note);
          app.emit('layout-change');
          expect(root.style.display).toBe('none');

          if (route === 'through B then A') {
            app.workspace.activeLeaf = boardB;
            app.emit('active-leaf-change', boardB);
            app.emit('file-open', boardB.view.file);
            app.emit('layout-change');
            expect(root.style.display).toBe('');
            pen.click();
            expect(b.surface.setTool).toHaveBeenCalledExactlyOnceWith('pen');
          }
          app.workspace.activeLeaf = boardA; // A is the same mounted surface as before.
          app.emit('active-leaf-change', boardA);
          boardA.view.containerEl.hidden = false;
          app.emit('layout-change');
          await vi.runAllTimersAsync();
          expect(root.style.display).toBe('');
          pen.click();
          expect(a.surface.setTool).toHaveBeenCalledExactlyOnceWith('pen');
          expect(b.surface.setTool).toHaveBeenCalledTimes(route === 'through B then A' ? 1 : 0);
        } finally {
          app.dispose();
          vi.useRealTimers();
        }
      },
    );

    it('re-routes after a same-leaf Markdown transition commits', async () => {
      vi.useFakeTimers();
      try {
        const plugin = createPlugin();
        const leafContainer = document.body.createDiv({ cls: 'workspace-leaf mod-active' });
        const markdownContent = leafContainer.createDiv({ cls: 'view-content' });
        let currentView = {
          containerEl: leafContainer,
          contentEl: markdownContent,
          getViewType: () => 'markdown',
        };
        const leaf = { get view() { return currentView; } };
        plugin.app.workspace.containerEl = document.body;
        plugin.app.workspace.activeLeaf = leaf;
        plugin.app.workspace.iterateAllLeaves = (callback: (entry: any) => void) => callback(leaf);

        const toolbar = {
          setSurfaceBindingEnabled: vi.fn(),
          setHost: vi.fn(),
          refreshBinding: vi.fn(),
        };
        (plugin as any).toolbars.set(window, toolbar);
        const surface = {} as any;
        const boardContent = document.createElement('div');
        boardContent.className = 'view-content';
        const drawing = boardContent.createDiv();
        plugin.surfaceManager.register(surface, drawing);

        // This is the event ordering that caused the regression: file-open runs while the leaf
        // still reports Markdown, then Obsidian commits Blackboard later in the same task.
        (plugin as any).routeToolbarAfterViewChange();
        expect(toolbar.setSurfaceBindingEnabled).toHaveBeenLastCalledWith(false);
        markdownContent.replaceWith(boardContent);
        currentView = {
          containerEl: leafContainer,
          contentEl: boardContent,
          getViewType: () => 'blackboard-view',
        };

        await vi.runAllTimersAsync();

        expect(toolbar.setSurfaceBindingEnabled).toHaveBeenLastCalledWith(true, boardContent);
        expect(plugin.surfaceManager.getActive()).toBe(surface);
        expect(toolbar.refreshBinding).toHaveBeenCalled();
        leafContainer.remove();
      } finally {
        vi.useRealTimers();
      }
    });

    it('hides immediately from file-open intent while Blackboard is still the reported view', async () => {
      vi.useFakeTimers();
      try {
        const plugin = createPlugin();
        const leafContainer = document.body.createDiv({ cls: 'workspace-leaf mod-active' });
        const boardContent = leafContainer.createDiv({ cls: 'view-content' });
        const currentView = {
          containerEl: leafContainer,
          contentEl: boardContent,
          getViewType: () => 'blackboard-view',
        };
        const leaf = { view: currentView };
        plugin.app.workspace.containerEl = document.body;
        plugin.app.workspace.activeLeaf = leaf;
        plugin.app.workspace.iterateAllLeaves = (callback: (entry: any) => void) => callback(leaf);

        const toolbar = {
          setSurfaceBindingEnabled: vi.fn(),
          setHost: vi.fn(),
          refreshBinding: vi.fn(),
        };
        (plugin as any).toolbars.set(window, toolbar);
        const markdown = Object.assign(new TFile(), {
          path: 'Clases/Destino.md',
          extension: 'md',
        });

        // Obsidian announces the incoming file before replacing the outgoing board view.
        (plugin as any).routeToolbarAfterFileOpen(markdown);

        expect(toolbar.setSurfaceBindingEnabled).toHaveBeenLastCalledWith(false);
        expect(toolbar.setHost).toHaveBeenLastCalledWith(null);
        expect(toolbar.refreshBinding).toHaveBeenCalledOnce();
        leafContainer.remove();
      } finally {
        vi.useRealTimers();
      }
    });

    it('keeps only the newest deferred toolbar verification during rapid file changes', async () => {
      vi.useFakeTimers();
      try {
        const plugin = createPlugin();
        plugin.app.workspace.containerEl = document.body;
        plugin.app.workspace.iterateAllLeaves = () => {};
        const route = vi.spyOn(plugin as any, 'routeToolbar');

        (plugin as any).routeToolbarAfterFileOpen(null);
        (plugin as any).routeToolbarAfterFileOpen(null);
        expect(vi.getTimerCount()).toBe(1);

        route.mockClear();
        await vi.runAllTimersAsync();
        expect(route).toHaveBeenCalledOnce();
      } finally {
        vi.useRealTimers();
      }
    });

    it('keeps one deferred verification after 100 rapid tab transitions', async () => {
      vi.useFakeTimers();
      try {
        const plugin = createPlugin();
        plugin.app.workspace.containerEl = document.body;
        plugin.app.workspace.iterateAllLeaves = () => {};
        const route = vi.spyOn(plugin as any, 'routeToolbar');

        for (let i = 0; i < 100; i++) {
          (plugin as any).routeToolbarAfterViewChange(null);
        }

        expect(vi.getTimerCount()).toBe(1);
        route.mockClear();
        await vi.runAllTimersAsync();
        expect(route).toHaveBeenCalledOnce();
      } finally {
        vi.useRealTimers();
      }
    });

    it('heals stale bbMounted markers from a previous plugin instance at startup', async () => {
      // A prior instance (old version / hot-swap) left a mounted embed behind: marker
      // set and engine DOM present. onload must clear both so re-mount can happen.
      const stale = document.body.createDiv();
      stale.dataset.bbMounted = 'true';
      stale.createDiv({ cls: 'blackboard-static' });
      const plugin = createPlugin();

      await plugin.onload();

      expect(stale.dataset.bbMounted).toBe('false');
      expect(stale.querySelector('.blackboard-static')).toBeNull();
      stale.remove();
    });

    it('processes Markdown embeds in detached workspace windows', async () => {
      vi.useFakeTimers();
      try {
        const plugin = createPlugin();
        plugin.app.workspace.containerEl = document.body;
        const frame = document.createElement('iframe');
        document.body.appendChild(frame);
        const doc = frame.contentDocument!;
        const leafContainer = doc.createElement('div');
        leafContainer.className = 'workspace-leaf mod-active';
        const contentEl = doc.createElement('div');
        contentEl.className = 'view-content';
        const embed = doc.createElement('div');
        embed.className = 'internal-embed mod-generic is-loaded';
        embed.setAttribute('src', 'Blackboard/Popout.blackboard');
        contentEl.appendChild(embed);
        leafContainer.appendChild(contentEl);
        doc.body.appendChild(leafContainer);
        const board = Object.assign(new TFile(), {
          path: 'Blackboard/Popout.blackboard',
          extension: 'blackboard',
        });
        const leaf = { view: { containerEl: leafContainer, contentEl } };
        plugin.app.workspace.iterateAllLeaves = (callback: (entry: any) => void) => callback(leaf);
        plugin.app.metadataCache.getFirstLinkpathDest = vi.fn().mockReturnValue(board);

        await plugin.onload();
        await vi.runAllTimersAsync();

        expect(vi.mocked(mountBlackboardEmbed)).toHaveBeenCalledWith(
          expect.anything(),
          embed,
          board.path,
          expect.anything(),
          plugin.surfaceManager,
          plugin.toolManager,
          plugin.documentStore,
          expect.any(Function),
        );
        frame.remove();
      } finally {
        vi.useRealTimers();
      }
    });

    it('removes a stale card-menu pencil button at startup', async () => {
      const btn = document.body.createDiv();
      btn.id = 'blackboard-add-drawing';
      const plugin = createPlugin();

      await plugin.onload();

      expect(document.querySelector('#blackboard-add-drawing')).toBeNull();
    });

    it('registers view, extensions, commands, and settings tab', async () => {
      const plugin = createPlugin();

      await plugin.onload();

      expect(plugin.registerView).toHaveBeenCalledWith('blackboard-view', expect.any(Function));
      expect(plugin.registerExtensions).toHaveBeenCalledWith(['blackboard'], 'blackboard-view');
      // Drawing commands, stroke history, conversion history, clear and convert.
      expect(plugin.addCommand).toHaveBeenCalledTimes(12);
      expect(plugin.addSettingTab).toHaveBeenCalledTimes(1);
    });

    it('registers new-drawing command', async () => {
      const plugin = createPlugin();

      await plugin.onload();

      const commands = (plugin.addCommand as any).mock.calls.map((c: any) => c[0]);
      const newDrawingCmd = commands.find((c: any) => c.id === 'new-drawing');
      expect(newDrawingCmd).toBeDefined();
      expect(newDrawingCmd.name).toBe('New drawing');
    });

    it('registers insert-drawing command', async () => {
      const plugin = createPlugin();

      await plugin.onload();

      const commands = (plugin.addCommand as any).mock.calls.map((c: any) => c[0]);
      const insertCmd = commands.find((c: any) => c.id === 'insert-drawing');
      expect(insertCmd).toBeDefined();
      expect(insertCmd.name).toBe('Insert drawing');
    });

    it('registers insert-existing-drawing command', async () => {
      const plugin = createPlugin();

      await plugin.onload();

      const commands = (plugin.addCommand as any).mock.calls.map((c: any) => c[0]);
      const cmd = commands.find((c: any) => c.id === 'insert-existing-drawing');
      expect(cmd).toBeDefined();
      expect(cmd.name).toBe('Insert existing drawing');
    });

    it('does not register a fit-drawing-to-content command', async () => {
      const plugin = createPlugin();

      await plugin.onload();

      const commands = (plugin.addCommand as any).mock.calls.map((c: any) => c[0]);
      const fitCmd = commands.find((c: any) => c.id === 'fit-drawing-to-content');
      expect(fitCmd).toBeUndefined();
    });

    it('registers the configurable conversion command without a default hotkey', async () => {
      const plugin = createPlugin();
      await plugin.onload();
      const commands = (plugin.addCommand as any).mock.calls.map((c: any) => c[0]);
      const command = commands.find((c: any) => c.id === 'convert-to-note');
      expect(command).toBeDefined();
      expect(command.name).toBe('Caelestia-Ink: Convertir a nota');
      expect(command.hotkeys).toBeUndefined();
    });

    it('offers selection conversion only when the visible surface has selected vectors', async () => {
      const plugin = createPlugin();
      const surface = { hasSelection: () => true };
      vi.spyOn(plugin.surfaceManager, 'getActiveVisibleSurface').mockReturnValue(surface as never);
      await plugin.onload();
      const start = vi.spyOn((plugin as any).conversionController, 'start').mockResolvedValue(undefined);
      const commands = (plugin.addCommand as any).mock.calls.map((call: any) => call[0]);
      const command = commands.find((entry: any) => entry.id === 'convert-selection-to-markdown');

      expect(command.hotkeys).toBeUndefined();
      expect(command.checkCallback(true)).toBe(true);
      expect(command.checkCallback(false)).toBe(true);
      expect(start).toHaveBeenCalledWith(surface, 'selection');
    });

    it('registers configurable group commands without claiming Ctrl+G', async () => {
      const plugin = createPlugin();
      const group = vi.fn().mockReturnValue(true);
      const ungroup = vi.fn().mockReturnValue(true);
      vi.spyOn(plugin.surfaceManager, 'getActiveVisibleSurface').mockReturnValue({
        canGroupSelection: () => true,
        canUngroupSelection: () => true,
        groupSelection: group,
        ungroupSelection: ungroup,
      } as never);
      await plugin.onload();
      const commands = (plugin.addCommand as any).mock.calls.map((call: any) => call[0]);
      const groupCommand = commands.find((command: any) => command.id === 'group-selection');
      const ungroupCommand = commands.find((command: any) => command.id === 'ungroup-selection');

      expect(groupCommand.hotkeys).toBeUndefined();
      expect(ungroupCommand.hotkeys).toBeUndefined();
      expect(groupCommand.checkCallback(true)).toBe(true);
      expect(ungroupCommand.checkCallback(true)).toBe(true);
      groupCommand.checkCallback(false);
      ungroupCommand.checkCallback(false);
      expect(group).toHaveBeenCalledOnce();
      expect(ungroup).toHaveBeenCalledOnce();
    });

    it('registers vault event handlers', async () => {
      const plugin = createPlugin();

      await plugin.onload();

      // registerEvent is called for: active-leaf-change, resize, layout-change (x3), editor-menu,
      // modify, rename, delete
      expect(plugin.registerEvent).toHaveBeenCalled();
    });

    it('discards pending document writes immediately when a Blackboard file is deleted', async () => {
      const plugin = createPlugin();
      await plugin.onload();
      const discard = vi.spyOn(plugin.documentStore, 'discard');
      const deleteRegistration = (plugin.app.vault.on as any).mock.calls.find(
        (call: any[]) => call[0] === 'delete',
      );
      const deleted = Object.assign(new TFile(), {
        path: 'Blackboard/Deleted.blackboard',
        extension: 'blackboard',
      });

      await deleteRegistration[1](deleted);

      expect(discard).toHaveBeenCalledWith('Blackboard/Deleted.blackboard');
    });

    it('calls patchCanvas', async () => {
      const plugin = createPlugin();

      await plugin.onload();

      expect(patchCanvas).toHaveBeenCalled();
    });

    it('owns exactly one shared ToolManager and passes it to the view factory and patchCanvas', async () => {
      const plugin = createPlugin();

      await plugin.onload();

      // One shared manager lives on the plugin.
      expect(plugin.toolManager).toBeInstanceOf(ToolManager);

      // The registered view factory builds a BlackboardView with the shared manager (4th arg).
      const viewFactory = (plugin.registerView as any).mock.calls[0][1];
      viewFactory({});
      const viewArgs = (BlackboardView as any).mock.calls.at(-1);
      expect(viewArgs[3]).toBe(plugin.toolManager);

      // patchCanvas receives the same shared manager (7th arg, index 6).
      expect((patchCanvas as any).mock.calls[0][6]).toBe(plugin.toolManager);
    });

    it('owns one shared DocumentStore and threads it to the view factory and patchCanvas', async () => {
      const plugin = createPlugin();

      await plugin.onload();

      expect(plugin.documentStore).toBeDefined();

      // The view factory builds a BlackboardView with the shared store (5th arg, index 4).
      const viewFactory = (plugin.registerView as any).mock.calls[0][1];
      viewFactory({});
      const viewArgs = (BlackboardView as any).mock.calls.at(-1);
      expect(viewArgs[4]).toBe(plugin.documentStore);

      // patchCanvas receives the same shared store (8th arg, index 7).
      expect((patchCanvas as any).mock.calls[0][7]).toBe(plugin.documentStore);
    });

    it('modify handler reads the file and reconciles the shared document (external-edit channel)', async () => {
      const plugin = createPlugin();
      await plugin.onload();
      const reconcileSpy = vi.spyOn(plugin.documentStore, 'reconcile');
      plugin.app.vault.read = vi.fn().mockResolvedValue('{"version":3,"strokes":[]}');

      const modifyHandler = plugin.app.vault.on.mock.calls.find((c: any) => c[0] === 'modify')![1];
      const tfile = Object.assign(new TFile(), { path: 'Draw.blackboard', extension: 'blackboard' });
      await modifyHandler(tfile);

      expect(plugin.app.vault.read).toHaveBeenCalledWith(tfile);
      expect(reconcileSpy).toHaveBeenCalledWith(
        'Draw.blackboard',
        '{"version":3,"strokes":[]}',
        expect.any(Number),
      );
    });

    it('modify handler ignores non-blackboard files (no read, no reconcile)', async () => {
      const plugin = createPlugin();
      await plugin.onload();
      const reconcileSpy = vi.spyOn(plugin.documentStore, 'reconcile');
      plugin.app.vault.read = vi.fn().mockResolvedValue('x');

      const modifyHandler = plugin.app.vault.on.mock.calls.find((c: any) => c[0] === 'modify')![1];
      const tfile = Object.assign(new TFile(), { path: 'note.md', extension: 'md' });
      await modifyHandler(tfile);

      expect(plugin.app.vault.read).not.toHaveBeenCalled();
      expect(reconcileSpy).not.toHaveBeenCalled();
    });

    it('creates drawingFolder if it does not exist', async () => {
      const plugin = createPlugin();
      // loadData returns drawingFolder so loadSettings preserves it
      plugin.loadData = vi.fn().mockResolvedValue({ drawingFolder: 'Blackboard' });
      plugin.app.vault.getAbstractFileByPath.mockReturnValue(null);

      await plugin.onload();

      expect(plugin.app.vault.createFolder).toHaveBeenCalledWith('Blackboard');
    });

    it('does not create drawingFolder if it already exists', async () => {
      const plugin = createPlugin();
      plugin.loadData = vi.fn().mockResolvedValue({ drawingFolder: 'Blackboard' });
      plugin.app.vault.getAbstractFileByPath.mockImplementation((path: string) => {
        if (path === 'Blackboard') return {};
        return null;
      });

      await plugin.onload();

      expect(plugin.app.vault.createFolder).not.toHaveBeenCalled();
    });

    it('new-drawing command callback executes without error', async () => {
      const plugin = createPlugin();
      await plugin.onload();

      const commands = (plugin.addCommand as any).mock.calls.map((c: any) => c[0]);
      const newDrawingCmd = commands.find((c: any) => c.id === 'new-drawing');

      await expect(newDrawingCmd.callback()).resolves.not.toThrow();
    });

    it('insert-drawing command callback executes without error', async () => {
      const plugin = createPlugin();
      await plugin.onload();

      const commands = (plugin.addCommand as any).mock.calls.map((c: any) => c[0]);
      const insertCmd = commands.find((c: any) => c.id === 'insert-drawing');

      await expect(insertCmd.callback()).resolves.not.toThrow();
    });

    it('insert-drawing command passes the shared DocumentStore (inserted node reads live doc, not stale disk)', async () => {
      const plugin = createPlugin();
      await plugin.onload();
      const commands = (plugin.addCommand as any).mock.calls.map((c: any) => c[0]);
      await commands.find((c: any) => c.id === 'insert-drawing').callback();
      // insertDrawingAtCursor(app, settings, createDrawing, repo, surfaceManager, toolManager, store)
      const args = (insertDrawingAtCursor as any).mock.calls.at(-1);
      expect(args[6]).toBe(plugin.documentStore);
    });

    it('insert-existing-drawing command passes the shared DocumentStore', async () => {
      const plugin = createPlugin();
      await plugin.onload();
      const commands = (plugin.addCommand as any).mock.calls.map((c: any) => c[0]);
      commands.find((c: any) => c.id === 'insert-existing-drawing').callback();
      // insertExistingDrawing(app, repo, settings, surfaceManager, toolManager, store)
      const args = (insertExistingDrawing as any).mock.calls.at(-1);
      expect(args[5]).toBe(plugin.documentStore);
    });

    it('vault modify handler handles a .blackboard file without throwing', async () => {
      const plugin = createPlugin({ autoExportSvg: true });
      await plugin.onload();

      // Find the modify handler
      const vaultOnCalls = plugin.app.vault.on.mock.calls;
      const modifyCall = vaultOnCalls.find((c: any) => c[0] === 'modify');
      expect(modifyCall).toBeDefined();

      const modifyHandler = modifyCall![1];
      const tfile = Object.assign(new TFile(), { path: 'test.blackboard', extension: 'blackboard' });

      await modifyHandler(tfile);
      // Should not throw - the handler catches errors internally
    });

    it('vault rename handler handles a .blackboard file without throwing', async () => {
      const plugin = createPlugin({ autoExportSvg: true });
      await plugin.onload();

      const vaultOnCalls = plugin.app.vault.on.mock.calls;
      const renameCall = vaultOnCalls.find((c: any) => c[0] === 'rename');
      expect(renameCall).toBeDefined();

      const renameHandler = renameCall![1];
      const tfile = Object.assign(new TFile(), { path: 'new.blackboard', extension: 'blackboard' });

      await renameHandler(tfile, 'old.blackboard');
    });

    it('vault delete handler handles a .blackboard file without throwing', async () => {
      const plugin = createPlugin({ autoExportSvg: true });
      await plugin.onload();

      const vaultOnCalls = plugin.app.vault.on.mock.calls;
      const deleteCall = vaultOnCalls.find((c: any) => c[0] === 'delete');
      expect(deleteCall).toBeDefined();

      const deleteHandler = deleteCall![1];
      const tfile = Object.assign(new TFile(), { path: 'test.blackboard', extension: 'blackboard' });

      await deleteHandler(tfile);
    });

    it('rename handler targets the sibling .svg regardless of svgExportPath', async () => {
      const plugin = createPlugin();
      await plugin.onload();
      // onload's loadSettings resets settings from loadData(); apply the flags the handler reads at call-time.
      plugin.settings.autoExportSvg = true;
      plugin.settings.svgExportPath = 'exports';
      const renameSpy = vi.fn().mockResolvedValue(undefined);
      (plugin as any).repo.rename = renameSpy;

      const renameHandler = plugin.app.vault.on.mock.calls.find((c: any) => c[0] === 'rename')![1];
      const tfile = Object.assign(new TFile(), { path: 'sub/new.blackboard', extension: 'blackboard' });
      await renameHandler(tfile, 'sub/old.blackboard');

      // Sibling paths are used and svgExportPath is ignored, although the export itself writes there.
      expect(renameSpy).toHaveBeenCalledWith('sub/old.svg', 'sub/new.svg');
    });

    it('delete handler targets the sibling .svg regardless of svgExportPath', async () => {
      const plugin = createPlugin();
      await plugin.onload();
      plugin.settings.autoExportSvg = true;
      plugin.settings.svgExportPath = 'exports';
      const deleteSpy = vi.fn().mockResolvedValue(undefined);
      (plugin as any).repo.delete = deleteSpy;

      const deleteHandler = plugin.app.vault.on.mock.calls.find((c: any) => c[0] === 'delete')![1];
      const tfile = Object.assign(new TFile(), { path: 'sub/test.blackboard', extension: 'blackboard' });
      await deleteHandler(tfile);

      expect(deleteSpy).toHaveBeenCalledWith('sub/test.svg');
    });

    it('vault modify handler runs without throwing when autoExportSvg is false', async () => {
      const plugin = createPlugin({ autoExportSvg: false });
      await plugin.onload();

      const vaultOnCalls = plugin.app.vault.on.mock.calls;
      const modifyCall = vaultOnCalls.find((c: any) => c[0] === 'modify');
      if (modifyCall) {
        const modifyHandler = modifyCall[1];
        const tfile = Object.assign(new TFile(), { path: 'test.blackboard', extension: 'blackboard' });
        await modifyHandler(tfile);
      }
    });

    it('vault rename handler runs without throwing for a non-blackboard file', async () => {
      const plugin = createPlugin({ autoExportSvg: true });
      await plugin.onload();

      const vaultOnCalls = plugin.app.vault.on.mock.calls;
      const renameCall = vaultOnCalls.find((c: any) => c[0] === 'rename');
      if (renameCall) {
        const renameHandler = renameCall[1];
        const tfile = Object.assign(new TFile(), { path: 'test.md', extension: 'md' });
        await renameHandler(tfile, 'old.md');
      }
    });

    it('vault delete handler runs without throwing for a non-blackboard file', async () => {
      const plugin = createPlugin({ autoExportSvg: true });
      await plugin.onload();

      const vaultOnCalls = plugin.app.vault.on.mock.calls;
      const deleteCall = vaultOnCalls.find((c: any) => c[0] === 'delete');
      if (deleteCall) {
        const deleteHandler = deleteCall[1];
        const tfile = Object.assign(new TFile(), { path: 'test.md', extension: 'md' });
        await deleteHandler(tfile);
      }
    });
  });

  describe('flush-on-suspend (iPad lock-screen data loss)', () => {
    it('registers a visibilitychange handler that flushes pending saves when hidden', async () => {
      const plugin = createPlugin();
      await plugin.onload();
      const spy = vi.spyOn((plugin as any).documentStore, 'flushAll');

      const calls = (plugin.registerDomEvent as any).mock.calls as any[];
      const vis = calls.find((c) => c[1] === 'visibilitychange')
      const hide = calls.find((c) => c[1] === 'pagehide')
      expect(vis).toBeDefined();
      expect(hide).toBeDefined();

      // pagehide flushes unconditionally.
      hide![2]();
      expect(spy).toHaveBeenCalledTimes(1);

      // visibilitychange only flushes when the document is hidden.
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      vis![2]();
      expect(spy).toHaveBeenCalledTimes(1);
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      vis![2]();
      expect(spy).toHaveBeenCalledTimes(2);
    });
  });

  describe('isPillHostViewType (issue #9)', () => {
    it('treats only Canvas as a no-surface pill host', () => {
      expect(isPillHostViewType('canvas')).toBe(true);
    });

    it('does NOT treat Markdown as a pill host (no pill on plain notes)', () => {
      expect(isPillHostViewType('markdown')).toBe(false);
    });

    it('does not treat other view types or undefined as a pill host', () => {
      for (const t of ['graph', 'empty', 'blackboard-view', undefined]) {
        expect(isPillHostViewType(t)).toBe(false);
      }
    });
  });

  describe('editor context-menu (issue #9 discoverability)', () => {
    it('registers an editor-menu handler that adds an "Insert drawing" item', async () => {
      const plugin = createPlugin();
      await plugin.onload();
      const editorMenuCall = plugin.app.workspace.on.mock.calls.find((c: any) => c[0] === 'editor-menu');
      expect(editorMenuCall).toBeDefined();
      const handler = editorMenuCall![1];
      const added: string[] = [];
      const menu = { addItem: (cb: any) => { cb({ setTitle: (t: string) => { added.push(t); return { setIcon: () => ({ onClick: () => {} }) }; } }); } };
      handler(menu, {}, {});
      expect(added).toContain('Insert drawing');
    });
  });
});
