/**
 * Inline SVG icons for the global toolbar.
 *
 * This deliberately does not use Obsidian's `setIcon`/lucide: lucide icon names
 * vary between Obsidian desktop and mobile (iPad) builds, and a missing name
 * renders nothing, which showed up on iPad as no icons at all. Bundling these
 * high-contrast SVGs gives identical rendering on every platform.
 *
 * Each icon is a 24x24, stroke-based glyph using `currentColor`, so button color
 * (and the .active accent) controls appearance.
 */
export type IconName =
  | 'selection'
  | 'pen'
  | 'highlighter'
  | 'eraser'
  | 'size'
  | 'undo'
  | 'redo'
  | 'trash'
  | 'collapse'
  | 'plus'
  | 'insert-existing'
  | 'zoom-out'
  | 'fit-view'
  | 'zoom-in'
  | 'convert'
  | 'page'
  | 'grip';

const svg = (body: string): string =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ` +
  `stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const ICONS: Record<IconName, string> = {
  selection: svg(
    '<path d="M4 4h5M4 4v5M20 4h-5M20 4v5M4 20h5M4 20v-5M20 20h-5M20 20v-5"/>' +
      '<path d="M8 8l9 4-4 2-2 4z" fill="currentColor"/>',
  ),
  pen: svg('<path d="M4 20l4-1L19 8l-3-3L6 16l-2 4z"/><path d="M14 7l3 3"/>'),
  highlighter: svg(
    '<path d="M9 11l6-6a2 2 0 0 1 3 3l-6 6z"/><path d="M9 11l-4 4v4h4l4-4"/><path d="M4 21h16"/>',
  ),
  eraser: svg(
    '<g transform="rotate(-45 12 12)"><rect x="4" y="9" width="16" height="7" rx="2"/>' +
      '<line x1="12" y1="9" x2="12" y2="16"/></g><path d="M5 21h14"/>',
  ),
  size: svg(
    '<circle cx="7" cy="12" r="2" fill="currentColor" stroke="none"/>' +
      '<circle cx="16" cy="12" r="4" fill="currentColor" stroke="none"/>',
  ),
  undo: svg('<path d="M9 14L4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-6"/>'),
  redo: svg('<path d="M15 14l5-5-5-5"/><path d="M20 9H9a5 5 0 0 0 0 10h6"/>'),
  // Lidded bin: clear the whole board in one action.
  trash: svg(
    '<path d="M4 7h16"/><path d="M9 7V5h6v2"/>' +
      '<path d="M6 7l1 13h10l1-13"/><path d="M10 11v5"/><path d="M14 11v5"/>',
  ),
  collapse: svg('<path d="M7 4l5 5 5-5"/><path d="M7 20l5-5 5 5"/>'),
  plus: svg('<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>'),
  // Framed drawing with a "+": insert an existing drawing into the page.
  'insert-existing': svg(
    '<rect x="3" y="4" width="12" height="12" rx="2"/>' +
      '<circle cx="7" cy="8" r="1.2" fill="currentColor" stroke="none"/>' +
      '<path d="M3 13l3-3 2 2 3-3 4 4"/>' +
      '<line x1="18" y1="14" x2="18" y2="20"/><line x1="15" y1="17" x2="21" y2="17"/>',
  ),
  'zoom-out': svg(
    '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21"/><path d="M7.5 10.5h6"/>',
  ),
  'fit-view': svg(
    '<path d="M8 3H3v5M16 3h5v5M8 21H3v-5M16 21h5v-5"/>' +
      '<rect x="8" y="8" width="8" height="8" rx="1"/>',
  ),
  'zoom-in': svg(
    '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21"/>' +
      '<path d="M7.5 10.5h6M10.5 7.5v6"/>',
  ),
  convert: svg(
    '<path d="M6 3h9l3 3v15H6z"/><path d="M15 3v4h4"/>' +
      '<path d="M9 12h6M9 16h4"/><path d="M3 8h5M5.5 5.5v5"/>',
  ),
  page: svg(
    '<path d="M6 3h9l3 3v15H6z"/><path d="M15 3v4h4"/>' +
      '<path d="M8.5 9.5h7M8.5 13h7M11 9.5v7M8.5 16.5h7"/>',
  ),
  // Six dots: drag handle for moving the floating toolbar with the mouse.
  grip: svg(
    '<circle cx="9" cy="7" r="1.4" fill="currentColor" stroke="none"/>' +
      '<circle cx="15" cy="7" r="1.4" fill="currentColor" stroke="none"/>' +
      '<circle cx="9" cy="12" r="1.4" fill="currentColor" stroke="none"/>' +
      '<circle cx="15" cy="12" r="1.4" fill="currentColor" stroke="none"/>' +
      '<circle cx="9" cy="17" r="1.4" fill="currentColor" stroke="none"/>' +
      '<circle cx="15" cy="17" r="1.4" fill="currentColor" stroke="none"/>',
  ),
};

/**
 * Parse icon markup into a real SVG element without innerHTML (Obsidian's plugin review
 * guidelines) and without strict `image/svg+xml` parsing. text/html parsing is
 * namespace-forgiving: the HTML parser places <svg> subtrees in the SVG namespace
 * automatically. Strict image/svg+xml parsing rendered blank icons on iPad WKWebView
 * (1.0.1 to 1.0.4, fixed in 1.0.5), so do not switch back to it. The markup is a
 * compile-time constant from ICONS/`svg()` above, never user input.
 */
function svgFromString(markup: string, doc: Document): SVGSVGElement {
  const parsed = new DOMParser().parseFromString(markup, 'text/html');
  const svg = parsed.body.querySelector('svg');
  if (!svg) throw new Error('icon markup contained no <svg>');
  // Import into the target element's document (popout-safe), not the global one.
  return doc.importNode(svg, true);
}

export function setToolbarIcon(el: HTMLElement, name: IconName): void {
  el.empty();
  el.appendChild(svgFromString(ICONS[name], el.ownerDocument));
}

/**
 * Map a brush size to the diameter (px) of its indicator dot: size + 2, so the five
 * pen presets (2, 4, 8, 16, 30) each get a distinct dot. Capped at 22 to stay within
 * the 24x24 viewBox / button bounds.
 */
export function sizeToDotDiameter(size: number): number {
  return Math.min(22, size + 2);
}

/**
 * Render the brush-size button glyph: a single white-filled circle whose diameter
 * scales with the brush size (see `sizeToDotDiameter`), matching the growing white
 * dots in the size popover. Kept within the 24x24 viewBox.
 */
export function setSizeDotIcon(el: HTMLElement, size: number): void {
  const d = sizeToDotDiameter(size);
  el.empty();
  el.appendChild(
    svgFromString(
      `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">` +
        `<circle cx="12" cy="12" r="${d / 2}" fill="#ffffff" stroke="none"/></svg>`,
      el.ownerDocument,
    ),
  );
}
