import type { AetherApi, MarkdownExportRequest } from '../shared/api';

type ExportContent =
  | { notes: readonly MarkdownExportRequest[] }
  | { vector: { name: string; serialize: () => string } }
  | { recognize: () => void }
  | { unavailable: string };

export interface ExportChoice {
  label: string;
  content: ExportContent;
}

export function bindExportDialog(dialog: HTMLDialogElement, api: AetherApi['export']) {
  const source = dialog.querySelector<HTMLElement>('#export-source')!;
  const select = dialog.querySelector<HTMLSelectElement>('#export-option')!;
  const expected = dialog.querySelector<HTMLElement>('#export-expected')!;
  const destination = dialog.querySelector<HTMLElement>('#export-destination')!;
  const progress = dialog.querySelector<HTMLElement>('#export-progress')!;
  const results = dialog.querySelector<HTMLOListElement>('#export-results')!;
  const picker = dialog.querySelector<HTMLButtonElement>('#export-destination-pick')!;
  const submit = dialog.querySelector<HTMLButtonElement>('#export-save')!;
  const reveal = dialog.querySelector<HTMLButtonElement>('#export-open-folder')!;
  let choices: readonly ExportChoice[] = [];
  let folder: string | null = null;
  let writtenFolder: string | null = null;
  let busy = false;

  const chosen = () => choices[select.selectedIndex].content;
  function sync(): void {
    const content = chosen();
    const recognizes = 'recognize' in content;
    const files = 'notes' in content ? content.notes.length : 'vector' in content ? 1 : 0;
    const assets = 'notes' in content ? content.notes.reduce((sum, note) => sum + note.assets.length, 0) : 0;
    expected.textContent = 'unavailable' in content ? content.unavailable : recognizes
      ? 'Este alcance aún no tiene un borrador. Reconócelo y revisa el resultado antes de guardar.'
      : `${files} ${'vector' in content ? 'SVG' : 'Markdown'}${assets ? ` + ${assets} SVG de referencia` : ''}`;
    destination.textContent = folder ?? 'Sin elegir';
    picker.disabled = busy || !files;
    select.disabled = busy;
    submit.disabled = busy || (!recognizes && (!files || !folder));
    submit.textContent = recognizes ? 'Iniciar OCR' : 'Guardar';
    reveal.hidden = !writtenFolder;
    reveal.disabled = busy;
  }

  select.addEventListener('change', () => {
    progress.textContent = '';
    sync();
  });
  dialog.addEventListener('cancel', (event) => { if (busy) event.preventDefault(); });
  dialog.querySelector('#export-close')!.addEventListener('click', () => { if (!busy) dialog.close(); });
  picker.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    progress.textContent = 'Eligiendo destino…';
    sync();
    try {
      const selected = await api.pickFolder();
      if (selected) folder = selected;
      progress.textContent = selected ? 'Destino seleccionado.' : 'Selección cancelada. No se escribió ningún archivo.';
    } catch (error) {
      progress.textContent = `No se pudo elegir el destino: ${String(error)}`;
    } finally {
      busy = false;
      sync();
    }
  });
  submit.addEventListener('click', async () => {
    if (busy) return;
    const content = chosen();
    if ('recognize' in content) {
      dialog.close();
      content.recognize();
      return;
    }
    if (!folder || 'unavailable' in content) return;
    const target = folder;
    busy = true;
    results.replaceChildren();
    writtenFolder = null;
    sync();
    function published(path: string): void {
      const item = document.createElement('li');
      item.textContent = path;
      results.append(item);
      writtenFolder = target;
    }
    let finished = 0;
    try {
      if ('notes' in content) {
        for (const [index, note] of content.notes.entries()) {
          progress.textContent = `Guardando nota ${index + 1} de ${content.notes.length}…`;
          const result = await api.markdown({ ...note, folder: target });
          if (!result?.created) throw new Error('No se confirmó la escritura.');
          published(result.notePath);
          if (result.assetFolder) {
            const directory = result.notePath.replace(/[/\\][^/\\]+$/, '');
            for (const asset of note.assets) published(`${directory}/${result.assetFolder}/${asset.fileName}`);
          }
          finished++;
        }
      } else {
        progress.textContent = 'Guardando SVG…';
        const result = await api.vector(content.vector.name, content.vector.serialize(), target);
        if (!result.ok) {
          progress.textContent = result.message;
          return;
        }
        published(result.path);
        finished++;
      }
      progress.textContent = `Exportación completada: ${results.children.length} archivo(s) guardado(s).`;
    } catch (error) {
      progress.textContent = 'vector' in content ? 'No se pudo completar la exportación SVG.'
        : `Error al guardar (${finished} salida(s) completada(s)): ${String(error)}`;
    } finally {
      busy = false;
      sync();
    }
  });
  reveal.addEventListener('click', async () => {
    if (!writtenFolder) return;
    try { await api.openFolder(writtenFolder); }
    catch (error) { progress.textContent = String(error); }
  });

  return (title: string, options: readonly ExportChoice[], selected = 0): void => {
    if (!options.length || dialog.open) return;
    choices = options;
    source.textContent = title;
    select.replaceChildren(...choices.map((choice) => new Option(choice.label)));
    select.selectedIndex = selected;
    writtenFolder = null;
    progress.textContent = '';
    results.replaceChildren();
    sync();
    dialog.showModal();
  };
}
