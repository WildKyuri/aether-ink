import type { AppSettings, OcrRequest, OcrResult, OcrStatus } from '../shared/api';

/**
 * Prompt and bounded retry policy adapted from kkbin505/pdf-to-md (MIT), commit b0de779, and
 * from Caelestia-Ink's Ollama integration. Transport is Ollama's native API, called from the
 * main process so the renderer never talks to the network.
 */
const OCR_PROMPT = `Transcribe only the visible content of this handwritten page as Markdown.
Requirements:
1. Preserve the reading order and the original text; do not solve, correct, or explain exercises.
2. Convert mathematical expressions to Obsidian-compatible LaTeX using $...$ or $$...$$.
3. Preserve tables as Markdown when their structure is clear.
4. Do not invent illegible content. Use [ilegible] only where content cannot be read.
5. Output only Markdown, without commentary or code fences.`;

const MAX_IMAGE_BASE64 = 32 * 1024 * 1024;

class OcrError extends Error {
  constructor(message: string, readonly retryable: boolean) {
    super(message);
    this.name = 'OcrError';
  }
}

function localOrigin(value: string): string {
  const url = new URL(value);
  const path = url.pathname.replace(/\/+$/, '');
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new OcrError('Ollama debe usar HTTP local en 127.0.0.1 o localhost.', false);
  }
  if (url.port && url.port !== '11434') {
    throw new OcrError('Ollama debe usar el puerto local 11434.', false);
  }
  if (path !== '' && path !== '/v1') {
    throw new OcrError('La URL de Ollama no puede incluir una ruta distinta de /v1.', false);
  }
  return url.origin;
}

function normalizeMarkdown(value: unknown): string {
  if (typeof value !== 'string') throw new OcrError('Ollama devolvió una respuesta sin Markdown.', false);
  let markdown = value.trim();
  const fenced = markdown.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i);
  if (fenced) markdown = fenced[1].trim();
  if (!markdown) throw new OcrError('Ollama devolvió una respuesta vacía.', false);
  if (markdown.length > 1_000_000) throw new OcrError('La respuesta excede el tamaño permitido.', false);
  return markdown;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class OcrService {
  constructor(private readonly settings: () => AppSettings) {}

  async status(): Promise<OcrStatus> {
    const settings = this.settings();
    try {
      const origin = localOrigin(settings.ollamaBaseUrl);
      const models = await this.listModels(origin, 5_000);
      return {
        available: models.includes(settings.ollamaModel),
        model: settings.ollamaModel,
        models,
        error: models.includes(settings.ollamaModel)
          ? undefined
          : `El modelo ${settings.ollamaModel} no está descargado en Ollama.`,
      };
    } catch (error) {
      return {
        available: false,
        model: settings.ollamaModel,
        models: [],
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async run(request: OcrRequest): Promise<OcrResult> {
    const settings = this.settings();
    const started = Date.now();
    if (typeof request.pngBase64 !== 'string' || request.pngBase64.length === 0) {
      throw new OcrError('No hay imagen para reconocer.', false);
    }
    if (request.pngBase64.length > MAX_IMAGE_BASE64) {
      throw new OcrError('La imagen de referencia excede el tamaño permitido.', false);
    }
    const origin = localOrigin(settings.ollamaBaseUrl);
    const models = await this.listModels(origin, 10_000);
    if (!models.includes(settings.ollamaModel)) {
      throw new OcrError(`El modelo ${settings.ollamaModel} no está disponible en Ollama.`, false);
    }
    const markdown = await this.recognizeWithRetry(origin, settings, request.pngBase64);
    return { markdown, model: settings.ollamaModel, durationMs: Date.now() - started };
  }

  private async listModels(origin: string, timeoutMs: number): Promise<string[]> {
    const response = await this.fetchWithTimeout(`${origin}/api/tags`, { method: 'GET' }, timeoutMs);
    const body = (await response.json().catch(() => null)) as { models?: Array<{ name?: string; model?: string }> } | null;
    if (!response.ok) {
      throw new OcrError(`Ollama no respondió correctamente (HTTP ${response.status}).`, response.status >= 500);
    }
    if (!Array.isArray(body?.models)) throw new OcrError('Ollama devolvió una lista de modelos inválida.', false);
    return body.models
      .map((entry) => entry.name ?? entry.model ?? '')
      .filter((name): name is string => name.length > 0);
  }

  private async recognizeWithRetry(origin: string, settings: AppSettings, imageBase64: string): Promise<string> {
    let lastError: Error | null = null;
    const attempts = Math.min(3, Math.max(1, Math.round(settings.ollamaMaxRetries)));
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        return await this.recognizeOnce(origin, settings, imageBase64);
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        const retryable = error instanceof OcrError ? error.retryable : true;
        if (!retryable || attempt === attempts) break;
        await delay(1_000 * attempt);
      }
    }
    throw lastError ?? new OcrError('Ollama no pudo reconocer la superficie.', false);
  }

  private async recognizeOnce(origin: string, settings: AppSettings, imageBase64: string): Promise<string> {
    const payload = {
      model: settings.ollamaModel,
      messages: [{ role: 'user', content: OCR_PROMPT, images: [imageBase64] }],
      stream: false,
      options: { num_ctx: 8192, num_predict: 2000, temperature: 0 },
    };
    let response: Response;
    try {
      response = await this.fetchWithTimeout(
        `${origin}/api/chat`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
        settings.ollamaTimeoutSeconds * 1_000,
      );
    } catch (error) {
      if (error instanceof OcrError) throw error;
      throw new OcrError('Se perdió la conexión con Ollama durante el reconocimiento.', true);
    }
    const body = (await response.json().catch(() => null)) as { message?: { content?: unknown }; error?: unknown } | null;
    if (!response.ok) {
      const detail = typeof body?.error === 'string' ? `: ${body.error}` : '';
      throw new OcrError(
        `Ollama rechazó el reconocimiento (HTTP ${response.status})${detail}`,
        response.status >= 500 || response.status === 429,
      );
    }
    return normalizeMarkdown(body?.message?.content);
  }

  private async fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } catch (error) {
      if ((error as Error).name === 'AbortError') {
        throw new OcrError(`Ollama excedió el timeout de ${Math.round(timeoutMs / 1000)} s.`, true);
      }
      throw new OcrError('No se pudo conectar con Ollama en 127.0.0.1:11434.', true);
    } finally {
      clearTimeout(timer);
    }
  }
}
