/** The desktop owner configures the only destination for OCR. Remote notes travel over TLS. */
export function ollamaOrigin(value: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error('Introduce una URL válida de Ollama.');
  }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) {
    throw new Error('Usa HTTPS para Ollama remoto o HTTP en localhost.');
  }
  if (url.username || url.password || url.search || url.hash ||
      !['', '/v1'].includes(url.pathname.replace(/\/+$/, ''))) {
    throw new Error('Introduce el origen de Ollama sin credenciales, parámetros ni rutas (se admite /v1).');
  }
  return url.origin;
}
