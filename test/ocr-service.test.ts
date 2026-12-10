import { afterEach, describe, expect, it, vi } from 'vitest';
import { ollamaOrigin } from '../src/main/ollama-origin';
import { DEFAULT_SETTINGS } from '../src/main/settings-service';
import { OcrService } from '../src/main/ocr-service';
import type { OcrRequest } from '../src/shared/api';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const request: OcrRequest = { pngBase64: PNG, sourcePath: 'nota.md' };

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
  vi.restoreAllMocks();
});

function settings(overrides: Partial<typeof DEFAULT_SETTINGS> = {}): typeof DEFAULT_SETTINGS {
  return { ...DEFAULT_SETTINGS, ollamaMaxRetries: 1, ollamaTimeoutSeconds: 5, ...overrides };
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
}

function routes(handlers: { tags?: () => Response; chat?: (init: RequestInit) => Response | Promise<Response> }) {
  global.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const path = String(url instanceof Request ? url.url : url);
    if (path.endsWith('/api/tags')) return handlers.tags?.() ?? json({ models: [{ name: SETTINGS.ollamaModel }] });
    if (path.endsWith('/api/chat')) return handlers.chat?.(init ?? {}) ?? json({ message: { content: 'texto' }, done: true });
    throw new Error(`inesperado ${path}`);
  }) as typeof fetch;
}

const SETTINGS = settings();

describe('ollamaOrigin', () => {
  it('accepts HTTP on loopback and HTTPS remotely', () => {
    expect(ollamaOrigin('http://127.0.0.1:11434')).toBe('http://127.0.0.1:11434');
    expect(ollamaOrigin('http://localhost:11434/v1/')).toBe('http://localhost:11434');
    expect(ollamaOrigin('https://ollama.example.com')).toBe('https://ollama.example.com');
  });

  it('rejects plain HTTP, credentials and unsupported paths', () => {
    expect(() => ollamaOrigin('http://ollama.example.com')).toThrow(/HTTPS/);
    expect(() => ollamaOrigin('https://user:pass@ollama.example.com')).toThrow(/credenciales/);
    expect(() => ollamaOrigin('https://ollama.example.com/api/chat')).toThrow(/rutas/);
    expect(() => ollamaOrigin('not a url')).toThrow(/URL/);
  });
});

describe('OcrService', () => {
  it('reports availability only when the configured model is listed', async () => {
    routes({});
    const service = new OcrService(() => SETTINGS);
    await expect(service.status()).resolves.toMatchObject({ available: true, model: SETTINGS.ollamaModel });

    routes({ tags: () => json({ models: [{ name: 'otro:1' }] }) });
    await expect(service.status()).resolves.toMatchObject({ available: false });
  });

  it('returns the model output for a valid PNG', async () => {
    routes({});
    const result = await new OcrService(() => SETTINGS).run(request);
    expect(result.markdown).toBe('texto');
    expect(result.model).toBe(SETTINGS.ollamaModel);
  });

  it('ignores properties even in wrapped OCR output and rejects a reply containing only properties', async () => {
    const frontmatter = '---\n"cssclasses": [daily]\naether_source: origen\n---\n\n';
    routes({ chat: () => json({ message: { content: `\`\`\`md\n${frontmatter}Energía (J)\n[gráfico]\n\`\`\`` }, done: true }) });
    const service = new OcrService(() => SETTINGS);
    await expect(service.run(request)).resolves.toMatchObject({ markdown: 'Energía (J)\n[gráfico]' });

    routes({ chat: () => json({ message: { content: frontmatter }, done: true }) });
    await expect(service.run(request)).rejects.toThrow(/vacía/);
  });

  it('rejects an empty or truncated response without retrying', async () => {
    routes({ chat: () => json({ message: { content: '   ' }, done: true }) });
    await expect(new OcrService(() => SETTINGS).run(request)).rejects.toThrow(/vacía/);

    const chat = vi.fn(() => json({ message: { content: 'corte' }, done: false }));
    routes({ chat });
    await expect(new OcrService(() => SETTINGS).run(request)).rejects.toThrow(/antes de terminar/);
    expect(chat).toHaveBeenCalledTimes(1);
  });

  it('rejects payloads that are not PNG before calling Ollama', async () => {
    const fetch = vi.fn();
    global.fetch = fetch as typeof global.fetch;
    await expect(new OcrService(() => SETTINGS).run({ ...request, pngBase64: 'bm90cG5n' }))
      .rejects.toThrow(/PNG/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reports a connection failure and invalid JSON', async () => {
    routes({ chat: () => Promise.reject(new Error('ECONNREFUSED')) });
    await expect(new OcrService(() => SETTINGS).run(request)).rejects.toThrow(/No se pudo conectar/);

    routes({ chat: () => new Response('no es json', { status: 200 }) });
    await expect(new OcrService(() => SETTINGS).run(request)).rejects.toThrow(/JSON inválido/);
  });

  it('retries a retryable failure and succeeds', async () => {
    let calls = 0;
    routes({
      chat: () => {
        calls++;
        if (calls === 1) throw new Error('reset');
        return json({ message: { content: 'recuperado' }, done: true });
      },
    });
    const result = await new OcrService(() => settings({ ollamaMaxRetries: 2 })).run(request);
    expect(result.markdown).toBe('recuperado');
    expect(calls).toBe(2);
  });

  it('aborts the in-flight request when cancelled', async () => {
    routes({
      chat: (init) => new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      }),
    });
    const controller = new AbortController();
    const pending = new OcrService(() => SETTINGS).run(request, controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});
