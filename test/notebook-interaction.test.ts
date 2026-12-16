// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { insertRelative } from '../src/core/insertion';
import { bindPointerSort } from '../src/renderer/pointer-sort';
import { bindRowMenu, bindRowMenus } from '../src/renderer/row-menu';
import { bindExportDialog } from '../src/renderer/export-dialog';

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function pointer(target: EventTarget, type: string, y: number, device: string, button = 0): void {
  const event = new MouseEvent(type, { clientY: y, bubbles: true, cancelable: true, button, buttons: type === 'pointerup' ? 0 : 1 });
  target.dispatchEvent(Object.assign(event, { pointerId: 8, pointerType: device, pressure: 0.45 }));
}

describe('ordering and right-click', () => {
  it.each([['mouse', 82, 'before'], ['pen', 118, 'after']] as const)(
    '%s drag inserts at the indicated %s position without swapping', (device, y, side) => {
      const list = document.body.appendChild(document.createElement('div'));
      list.innerHTML = ['a', 'b', 'c', 'd'].map((id) =>
        `<div data-sort-id="${id}"><button class="doc-open">${id}</button></div>`).join('');
      const first = list.querySelector('button')!;
      const destination = list.querySelector<HTMLElement>('[data-sort-id="d"]')!;
      vi.spyOn(destination, 'getBoundingClientRect').mockReturnValue({ top: 80, height: 40 } as DOMRect);
      Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => destination });
      const save = vi.fn();
      bindPointerSort(list, (source, drop) => {
        save(insertRelative(['a', 'b', 'c', 'd'], source.dataset.sortId!, drop.id, drop.position === 'after' ? 'after' : 'before'));
      });
      pointer(first, 'pointerdown', 15, device);
      pointer(first, 'pointermove', 17, device);
      expect(destination.dataset.insertion).toBeUndefined();
      pointer(first, 'pointermove', y, device);
      expect(destination.dataset.insertion).toBe(side);
      pointer(first, 'pointerup', y, device);
      expect(save.mock.calls).toEqual([[side === 'before' ? ['b', 'c', 'a', 'd'] : ['b', 'c', 'd', 'a']]]);
      expect(destination.dataset.insertion).toBeUndefined();
      pointer(first, 'pointerdown', 15, device);
      pointer(first, 'pointermove', y, device);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
      pointer(first, 'pointerup', y, device);
      expect(save).toHaveBeenCalledTimes(1);
      pointer(first, 'pointerdown', 15, device);
      pointer(first, 'pointermove', y, device);
      window.dispatchEvent(new Event('blur'));
      expect(destination.dataset.insertion).toBeUndefined();
      expect(save).toHaveBeenCalledTimes(1);
      pointer(first, 'pointerdown', 15, device);
      pointer(first, 'pointermove', y, device);
      pointer(first, 'pointercancel', y, device);
      expect(list.querySelector('.dragging, [data-insertion]')).toBeNull();
      expect(save).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps the row menu open through pen release; outside press and Escape close it', () => {
    const row = document.body.appendChild(document.createElement('div'));
    row.innerHTML = '<button class="doc-open">Documento</button><button class="more">Acciones</button><div><button>Renombrar</button></div>';
    vi.stubGlobal('CSS', { escape: (input: string) => input });
    const more = row.querySelector<HTMLButtonElement>('.more')!;
    const menu = row.querySelector('div')!;
    let opened = false;
    menu.matches = () => opened;
    menu.showPopover = () => { opened = true; menu.dispatchEvent(new Event('toggle')); };
    menu.hidePopover = () => { opened = false; menu.dispatchEvent(new Event('toggle')); };
    bindRowMenus(document);
    bindRowMenu(row, more, menu, 'item', 'Documento');
    const item = row.querySelector('button')!;
    pointer(item, 'pointerdown', 10, 'pen', 2);
    pointer(item, 'contextmenu', 10, 'pen', 2);
    pointer(item, 'pointerup', 10, 'pen', 2);
    expect(opened).toBe(true);
    expect(more.getAttribute('aria-expanded')).toBe('true');
    pointer(document.body, 'pointerdown', 15, 'mouse');
    expect(opened).toBe(false);
    more.click();
    expect(opened).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    expect(opened).toBe(false);
    expect(document.activeElement).toBe(more);
  });
});

describe('export dialog', () => {
  function setup() {
    const html = readFileSync(resolve('src/renderer/index.html'), 'utf8');
    const fragment = new DOMParser().parseFromString(html, 'text/html');
    const dialog = document.body.appendChild(fragment.querySelector<HTMLDialogElement>('#export-dialog')!);
    dialog.showModal = () => { dialog.open = true; };
    dialog.close = () => { dialog.open = false; };
    const api = {
      pickFolder: vi.fn<() => Promise<string | null>>().mockResolvedValue('/temporal'),
      markdown: vi.fn().mockImplementation(async (note) => ({ notePath: `/temporal/${note.documentName}.md`, assetFolder: null, created: true })),
      vector: vi.fn(), bundle: vi.fn(), openFolder: vi.fn().mockResolvedValue(undefined),
    };
    const show = bindExportDialog(dialog, api);
    const button = (id: string) => dialog.querySelector<HTMLButtonElement>(`#${id}`)!;
    const progress = () => dialog.querySelector('#export-progress')?.textContent;
    const note = (name: string) => ({ documentName: name, markdown: `$x=2$`, assetFolder: 'assets', assets: [] });
    return { api, show, button, progress, note, dialog };
  }

  it('reports native cancellation and exports the edited single note only after explicit confirmation', async () => {
    const { api, show, button, progress, note, dialog } = setup();
    api.pickFolder.mockResolvedValueOnce(null);
    const edited = { ...note('Página'), markdown: 'Corrección manual: $x=2$' };
    show('Cuaderno · Página', [{ label: 'Markdown · Página actual', content: { notes: [edited] } }]);
    button('export-destination-pick').click();
    await vi.waitFor(() => expect(progress()).toMatch(/cancelada/));
    expect(api.markdown).not.toHaveBeenCalled();
    expect(button('export-save').disabled).toBe(true);
    button('export-destination-pick').click();
    await vi.waitFor(() => expect(button('export-save').disabled).toBe(false));
    button('export-save').click();
    await vi.waitFor(() => expect(progress()).toMatch(/completada/));
    expect(api.markdown.mock.calls).toEqual([[{ ...edited, folder: '/temporal' }]]);
    expect(dialog.querySelector('#export-results')?.textContent).toBe('/temporal/Página.md');
    expect(api.openFolder).not.toHaveBeenCalled();
    button('export-open-folder').click();
    expect(api.openFolder.mock.calls).toEqual([['/temporal']]);
  });

  it('shows completed paths and reports a later write failure instead of claiming the batch succeeded', async () => {
    const { api, show, button, progress, note, dialog } = setup();
    api.markdown.mockResolvedValueOnce({ notePath: '/temporal/1.md', created: true, assetFolder: null })
      .mockRejectedValueOnce(new Error('Permiso denegado'));
    show('Cuaderno', [{ label: 'Markdown · Una nota por página', content: { notes: [note('1'), note('2'), note('3')] } }]);
    button('export-destination-pick').click();
    await vi.waitFor(() => expect(button('export-save').disabled).toBe(false));
    button('export-save').click();
    await vi.waitFor(() => expect(progress()).toMatch(/Error.*1 salida.*Permiso denegado/));
    expect(api.markdown.mock.calls.map(([request]) => request.documentName)).toEqual(['1', '2']);
    expect(dialog.querySelector('#export-results')?.textContent).toBe('/temporal/1.md');
  });

  it('serializes SVG only at save and shows a readable failure before allowing a retry', async () => {
    const { api, show, button, progress, dialog } = setup();
    const serialize = vi.fn(() => '{"strokes":[]}');
    const message = 'El SVG supera el límite de 128.000.000 bytes.';
    api.vector.mockResolvedValueOnce({ ok: false, message })
      .mockResolvedValueOnce({ ok: true, path: '/temporal/Tinta.svg' });
    show('Tinta', [{ label: 'SVG vectorial', content: { vector: { name: 'Tinta', serialize } } }]);
    button('export-destination-pick').click();
    await vi.waitFor(() => expect(button('export-save').disabled).toBe(false));
    expect(serialize).not.toHaveBeenCalled();
    button('export-save').click();
    await vi.waitFor(() => expect(progress()).toBe(message));
    expect(dialog.querySelector('#export-results')?.textContent).toBe('');
    expect(button('export-open-folder').hidden).toBe(true);
    button('export-save').click();
    await vi.waitFor(() => expect(progress()).toMatch(/completada/));
    expect(api.vector).toHaveBeenLastCalledWith('Tinta', '{"strokes":[]}', '/temporal');
    expect(dialog.querySelector('#export-results')?.textContent).toBe('/temporal/Tinta.svg');
  });
});
