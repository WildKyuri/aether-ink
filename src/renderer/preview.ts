import MarkdownIt from 'markdown-it';
import { katex } from '@mdit/plugin-katex';
import type { OutputAsset } from '../core/recognition';
import { stripLeadingFrontmatter } from '../core/recognition/markdown-assembler';

/**
 * Preview renderer for the OCR panel. Markdown is parsed with raw HTML disabled and LaTeX is
 * converted to MathML, so no inline styles or external fonts are needed under the app's CSP.
 */
const md = new MarkdownIt({ html: false, linkify: false, breaks: true });
katex(md, { output: 'mathml', throwOnError: false, strict: 'ignore' });

const fallbackImage = md.renderer.rules.image
  ?? ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));

md.renderer.rules.image = (tokens, idx, options, env, self) => {
  const token = tokens[idx];
  const src = String(token.attrGet('src') ?? '');
  let name = src.split('/').pop() ?? '';
  try {
    name = decodeURIComponent(name);
  } catch {
    // A malformed escape stays literal; it simply will not match an exported asset.
  }
  const assets = (env as { assets?: ReadonlyMap<string, string> } | null)?.assets;
  const dataUrl = assets?.get(name);
  if (dataUrl) token.attrSet('src', dataUrl);
  return fallbackImage(tokens, idx, options, env, self);
};

function assetDataUrl(asset: OutputAsset): string | null {
  if (typeof asset.data !== 'string') return null;
  return `data:${asset.mimeType};charset=utf-8,${encodeURIComponent(asset.data)}`;
}

/** Renders the editable draft. Asset links resolve to the in-memory SVG that will be exported. */
export function renderPreview(markdown: string, assets: readonly OutputAsset[] = []): string {
  const byName = new Map<string, string>();
  for (const asset of assets) {
    const url = assetDataUrl(asset);
    if (url) byName.set(asset.fileName, url);
  }
  // Frontmatter is metadata, not note content: hide it here but keep it in the textarea.
  return md.render(stripLeadingFrontmatter(markdown), { assets: byName });
}
