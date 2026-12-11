import { join } from 'node:path';
import { Library } from '../../src/main/library';
import { NotebookService } from '../../src/main/notebook-service';
import type { NotebookManifest } from '../../src/core/notebook';

async function run(): Promise<void> {
  const [, , root, operation, checkpoint, from, pageId, to] = process.argv;
  const library = new Library(join(root, 'drawings'), join(root, 'trash'), join(root, 'index.json'));
  await library.init();
  const notebooks = new NotebookService(library);
  const instrumented = notebooks as unknown as { writeManifest(value: NotebookManifest): Promise<void> };
  const write = instrumented.writeManifest.bind(notebooks);
  let count = 0;
  instrumented.writeManifest = async (manifest) => {
    count++;
    if (`before:${count}` === checkpoint) process.kill(process.pid, 'SIGKILL');
    await write(manifest);
    if (`after:${count}` === checkpoint) process.kill(process.pid, 'SIGKILL');
  };
  if (operation === 'move') await notebooks.movePage(from, pageId, to, null);
  else if (operation === 'delete') await notebooks.deletePage(from, pageId);
  else await notebooks.restorePage(from, pageId);
}

void run().catch((error) => { console.error(error); process.exitCode = 1; });
