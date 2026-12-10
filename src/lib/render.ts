import {
  buildPresentation,
  parseZip,
  renderSlide,
  type PresentationData,
  type SlideHandle,
} from '@aiden0z/pptx-renderer';
import { getDeck } from './decks.ts';

/**
 * Preview rendering runs entirely in the browser: the original package is
 * parsed once per deck and slides are drawn as HTML/SVG. There is no server,
 * no upload and no extra native dependency.
 */

const presentations = new Map<string, Promise<PresentationData | null>>();

export function loadPresentation(deckId: string): Promise<PresentationData | null> {
  let pending = presentations.get(deckId);
  if (!pending) {
    pending = (async () => {
      const deck = getDeck(deckId);
      if (!deck) return null;
      try {
        const files = await parseZip(deck.bytes);
        return buildPresentation(files, { lazySlides: true });
      } catch {
        return null;
      }
    })();
    presentations.set(deckId, pending);
  }
  return pending;
}

export function renderThumbnail(
  presentation: PresentationData,
  index: number,
  host: HTMLElement,
): SlideHandle | null {
  const slide = presentation.slides[index];
  if (!slide) return null;
  const handle = renderSlide(presentation, slide, { externalMedia: 'block' });
  host.appendChild(handle.element);
  normaliseSymbolBullets(handle.element);
  return handle;
}

/**
 * PowerPoint bullet runs use symbol fonts (Wingdings/Symbol). Browsers lack
 * them, so the raw character leaks through. Map the common bullets to Unicode
 * and drop the symbol font; export is unaffected because it copies the XML.
 */
const SYMBOL_BULLETS: Record<string, string> = {
  '\u00d8': '\u27a2', // Ø -> ➢
  '\u00fc': '\u2714', // ü -> ✔
  '\u00a7': '\u25a0', // § -> ■
  n: '\u25a0',
  l: '\u25cf',
  u: '\u25c6',
  v: '\u2714',
  w: '\u25c6',
  q: '\u2751',
};

export function normaliseSymbolBullets(root: HTMLElement): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) {
    if (walker.currentNode instanceof Text) nodes.push(walker.currentNode);
  }
  for (const node of nodes) {
    const parent = node.parentElement;
    if (!parent) continue;
    const family = getComputedStyle(parent).fontFamily;
    if (!/wingdings|webdings|symbol/i.test(family)) continue;
    let text = node.textContent ?? '';
    let changed = false;
    for (const [from, to] of Object.entries(SYMBOL_BULLETS)) {
      if (text.includes(from)) {
        text = text.split(from).join(to);
        changed = true;
      }
    }
    if (!changed) continue;
    node.textContent = text;
    parent.style.fontFamily = 'Arial, Helvetica, sans-serif';
  }
}
