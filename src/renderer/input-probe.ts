import { observeInput } from './input-diagnostics';

const trace = observeInput(document.getElementById('events')!, {
  onTransition: (text) => console.info(`[entrada] ${text}`),
});
const clicks = document.getElementById('clicks')!;
document.getElementById('runtime')!.textContent = new URLSearchParams(location.search).get('runtime') ?? '';

document.getElementById('sample')!.addEventListener('click', () => {
  clicks.textContent = String(Number(clicks.textContent) + 1);
});

function clear(): void {
  clicks.textContent = '0';
  trace.clear();
}

document.getElementById('clear')!.addEventListener('click', clear);
window.addEventListener('keydown', (event) => {
  if (event.code === 'KeyR' && !event.ctrlKey && !event.metaKey && !event.altKey) clear();
});
