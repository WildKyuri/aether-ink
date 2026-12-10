import type { AppSettings, OcrRequest, OcrResult, OcrStatus } from '../shared/api';
import { setTimeout as delay } from 'node:timers/promises';
import { ollamaOrigin } from './ollama-origin';
import { transcriptionBody } from '../core/recognition/frontmatter';

/**
 * Prompt and bounded retry policy adapted from kkbin505/pdf-to-md (MIT), commit b0de779, and
 * from Caelestia-Ink's Ollama integration. Transport is Ollama's native API, called from the
 * main process so the renderer never talks to the network.
 */
const OCR_PROMPT = `Transcribe only the visible content of this handwritten page as Markdown.
Requirements:
1. Preserve the reading order, line breaks and original text. Keep definitions, equations, paragraphs and procedure steps on separate lines; never join them into one paragraph. Do not solve, correct or explain exercises, and keep even wrong operations exactly as written.
2. Preserve units, upper/lower case of variables, accents, punctuation, signs, subscripts, superscripts, \\boxed and headings exactly as written.
3. Use Obsidian-compatible LaTeX. Use $...$ inline inside a sentence, and $$...$$ only for equations, matrices, determinants or long formulas on their own lines. Keep prose outside display math: write a definition as $Q=$ calor recibido. Keep labels and units that are part of the formula in valid LaTeX.
4. Do not add YAML frontmatter, cssclasses or any metadata. Output only the note body.
5. Preserve headings, lists, procedures and clear tables.
6. Do not invent illegible content. Use [ilegible] only where content cannot be read.
7. Output only Markdown, without commentary or an outer code fence.
8. If the image contains only a diagram or plot, output [gráfico]. In mixed content use [gráfico] on a separate line where a diagram appears; do not describe or invent it.`;

const MAX_IMAGE_BASE64 = 32 * 1024 * 1024;

class OcrError extends Error {
  constructor(message: string, readonly retryable: boolean) {
    super(message);
    this.name = 'OcrError';
  }
}

function normalizeMarkdown(value: unknown): string {
  if (typeof value !== 'string') throw new OcrError('Ollama devolvió una respuesta sin Markdown.', false);
  let markdown = value.trim();
  const fenced = markdown.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i);
  if (fenced) markdown = fenced[1].trim();
  if (markdown.length > 1_000_000) throw new OcrError('La respuesta excede el tamaño permitido.', false);
  markdown = transcriptionBody(markdown).trimEnd();
  if (!markdown) throw new OcrError('Ollama devolvió una transcripción vacía.', false);
  return markdown;
}

export class OcrService {
  constructor(private readonly settings: () => AppSettings) {}

  async status(): Promise<OcrStatus> {
    const settings = this.settings();
    try {
      const origin = ollamaOrigin(settings.ollamaBaseUrl);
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

  async run(request: OcrRequest, signal?: AbortSignal): Promise<OcrResult> {
    const settings = this.settings();
    const started = Date.now();
    if (request.pngBase64.length > MAX_IMAGE_BASE64) {
      throw new OcrError('La imagen de referencia excede el tamaño permitido.', false);
    }
    if (!request.pngBase64.startsWith('iVBORw0KGgo') || !/^[A-Za-z0-9+/]+={0,2}$/.test(request.pngBase64)) {
      throw new OcrError('La imagen de referencia no es un PNG válido.', false);
    }
    const origin = ollamaOrigin(settings.ollamaBaseUrl);
    const models = await this.listModels(origin, 10_000, signal);
    if (!models.includes(settings.ollamaModel)) {
      throw new OcrError(`El modelo ${settings.ollamaModel} no está disponible en Ollama.`, false);
    }
    const markdown = await this.recognizeWithRetry(origin, settings, request.pngBase64, signal);
    return { markdown, model: settings.ollamaModel, durationMs: Date.now() - started };
  }

  private async listModels(origin: string, timeoutMs: number, signal?: AbortSignal): Promise<string[]> {
    const body = await this.readJson(`${origin}/api/tags`, { method: 'GET' }, timeoutMs, signal) as {
      models?: Array<{ name?: unknown; model?: unknown } | null>;
    } | null;
    if (!Array.isArray(body?.models)) throw new OcrError('Ollama devolvió una lista de modelos inválida.', false);
    return body.models
      .map((entry) => entry?.name ?? entry?.model)
      .filter((name): name is string => typeof name === 'string' && name.length > 0);
  }

  private async recognizeWithRetry(origin: string, settings: AppSettings, imageBase64: string, signal?: AbortSignal): Promise<string> {
    let lastError: Error | null = null;
    const attempts = Math.min(3, Math.max(1, Math.round(settings.ollamaMaxRetries)));
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        return await this.recognizeOnce(origin, settings, imageBase64, signal);
      } catch (error) {
        signal?.throwIfAborted();
        lastError = error instanceof Error ? error : new Error(String(error));
        const retryable = error instanceof OcrError ? error.retryable : true;
        if (!retryable || attempt === attempts) break;
        await delay(1_000 * attempt, undefined, { signal });
      }
    }
    throw lastError ?? new OcrError('Ollama no pudo reconocer la superficie.', false);
  }

  private async recognizeOnce(origin: string, settings: AppSettings, imageBase64: string, signal?: AbortSignal): Promise<string> {
    const payload = {
      model: settings.ollamaModel,
      messages: [{ role: 'user', content: OCR_PROMPT, images: [imageBase64] }],
      stream: false,
      options: { num_ctx: 8192, num_predict: 2000, temperature: 0 },
    };
    const body = await this.readJson(
        `${origin}/api/chat`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
        settings.ollamaTimeoutSeconds * 1_000, signal,
      ) as { message?: { content?: unknown }; done?: unknown; done_reason?: unknown } | null;
    if (body?.done === false || body?.done_reason === 'length') {
      throw new OcrError('Ollama interrumpió la transcripción antes de terminar.', false);
    }
    return normalizeMarkdown(body?.message?.content);
  }

  private async readJson(url: string, init: RequestInit, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      const response = await fetch(url, {
        ...init, redirect: 'manual', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new OcrError(`Ollama respondió HTTP ${response.status}.`, response.status >= 500 || response.status === 429);
      }
      const reader = response.body?.getReader();
      if (!reader) throw new OcrError('Ollama no devolvió un cuerpo JSON.', false);
      let bytes = 0;
      const decoder = new TextDecoder();
      let text = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 4_000_000) {
          await reader.cancel();
          throw new OcrError('La respuesta de Ollama excede el tamaño permitido.', false);
        }
        text += decoder.decode(value, { stream: true });
      }
      try {
        return JSON.parse(text + decoder.decode()) as unknown;
      } catch {
        throw new OcrError('Ollama devolvió JSON inválido.', false);
      }
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof OcrError) throw error;
      if (timeout.aborted) {
        throw new OcrError(`Ollama excedió el timeout de ${Math.round(timeoutMs / 1000)} s.`, true);
      }
      throw new OcrError('No se pudo conectar con el servidor de Ollama configurado.', true);
    }
  }
}
