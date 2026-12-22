/**
 * DOM / pixel helpers shared by the specs. Everything here observes the page
 * from the main world; the extension's isolated world is never touched.
 *
 * World visibility (verified with a probe extension on Chromium 161):
 * `CSS.highlights` is per document, and Highlight objects registered by a
 * content script ARE visible from the page's main world — `highlightTexts()`
 * relies on that. Painting is still checked separately with
 * `coloredPixels()`, because a registered highlight inside a shadow root is
 * only painted if a `::highlight()` rule reaches that shadow tree.
 */
import type { Frame, Locator, Page } from '@playwright/test';

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Mark {
  text: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  /** Whatever the renderer tagged the span with (data-kind/data-severity/class). */
  kind: string;
  visible: boolean;
}

/** Unicode-aware whole-word search; returns the UTF-16 offset of the n-th hit (0-based) or -1. */
export function findWord(text: string, word: string, occurrence = 0): number {
  const esc = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?<![\\p{L}\\p{N}_])${esc}(?![\\p{L}\\p{N}_])`, 'gu');
  let i = 0;
  for (const m of text.matchAll(re)) {
    if (i++ === occurrence) return m.index ?? -1;
  }
  return -1;
}

/**
 * Underline spans the extension drew for a textarea/input: picks the
 * `[data-cc="mirror"]` whose box overlaps `editor` the most (several editors
 * can have a mirror at once) and returns its leaf spans.
 */
export async function mirrorMarks(editor: Locator): Promise<Mark[]> {
  return editor.evaluate(ed => {
    const er = ed.getBoundingClientRect();
    const mirrors: Element[] = Array.from(document.querySelectorAll('[data-cc="mirror"]'));
    for (const host of Array.from(document.querySelectorAll('[data-cc]'))) {
      if (host.shadowRoot) mirrors.push(...Array.from(host.shadowRoot.querySelectorAll('[data-cc="mirror"]')));
    }
    let best: Element | null = null;
    let bestArea = 0;
    for (const m of mirrors) {
      const r = m.getBoundingClientRect();
      const ix = Math.max(0, Math.min(r.right, er.right) - Math.max(r.left, er.left));
      const iy = Math.max(0, Math.min(r.bottom, er.bottom) - Math.max(r.top, er.top));
      if (ix * iy > bestArea) {
        bestArea = ix * iy;
        best = m;
      }
    }
    if (!best) return [];
    const spans = Array.from(best.querySelectorAll<HTMLElement>('span, mark, [data-cc-match]')).filter(
      s => s.childElementCount === 0 && (s.textContent ?? '') !== '',
    );
    return spans.map(s => {
      const r = s.getBoundingClientRect();
      const cs = getComputedStyle(s);
      return {
        text: s.textContent ?? '',
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
        width: r.width,
        height: r.height,
        kind: s.dataset.kind ?? s.dataset.severity ?? s.className,
        visible: cs.visibility !== 'hidden' && cs.display !== 'none' && r.width > 0 && r.height > 0,
      };
    });
  });
}

export async function markTexts(editor: Locator): Promise<string[]> {
  return (await mirrorMarks(editor)).map(m => m.text);
}

export interface ExpectedBox {
  left: number;
  width: number;
  /** Top of the line box the word sits on (no soft wrap assumed). */
  lineTop: number;
  lineHeight: number;
  /** Content box of the field, viewport coordinates. */
  contentTop: number;
  contentBottom: number;
  contentLeft: number;
  /** Vertical centre of the content box (inputs centre their single line). */
  contentCenterY: number;
}

/**
 * Where `value.slice(offset, offset + length)` is drawn in a textarea/input,
 * computed independently of the extension: field rect + border + padding −
 * scroll + canvas measureText of the line prefix. Valid when the text up to
 * the word has no soft wraps (tests use short lines).
 */
export async function expectedTextBox(field: Locator, offset: number, length: number): Promise<ExpectedBox> {
  return field.evaluate(
    (el, { offset, length }) => {
      const f = el as HTMLTextAreaElement | HTMLInputElement;
      const cs = getComputedStyle(f);
      const r = f.getBoundingClientRect();
      const ctx = document.createElement('canvas').getContext('2d')!;
      ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const value = f.value;
      const lineStart = value.lastIndexOf('\n', offset - 1) + 1;
      const lineIndex = value.slice(0, offset).split('\n').length - 1;
      const lh = parseFloat(cs.lineHeight);
      // Border widths from computed style: for <input>, Chromium's clientLeft/
      // clientTop include the padding (they measure up to the inner editor).
      const contentLeft = r.left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft);
      const contentTop = r.top + parseFloat(cs.borderTopWidth) + parseFloat(cs.paddingTop);
      const contentBottom = r.bottom - parseFloat(cs.borderBottomWidth) - parseFloat(cs.paddingBottom);
      return {
        left: contentLeft - f.scrollLeft + ctx.measureText(value.slice(lineStart, offset)).width,
        width: ctx.measureText(value.slice(offset, offset + length)).width,
        lineTop: contentTop - f.scrollTop + lineIndex * lh,
        lineHeight: lh,
        contentTop,
        contentBottom,
        contentLeft,
        contentCenterY: (contentTop + contentBottom) / 2,
      };
    },
    { offset, length },
  );
}

/**
 * Viewport box of the n-th whole-word occurrence of `word` inside a DOM
 * editor (contenteditable, shadow-root editor, iframe body). For a locator
 * inside a frame, pass the iframe element locator as `frameElement` to get
 * page coordinates.
 */
export async function wordBox(root: Locator, word: string, occurrence = 0, frameElement?: Locator): Promise<Box> {
  const inner = await root.evaluate(
    (el, { word, occurrence }) => {
      const esc = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`(?<![\\p{L}\\p{N}_])${esc}(?![\\p{L}\\p{N}_])`, 'gu');
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let seen = 0;
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const t = n as Text;
        for (const m of t.data.matchAll(re)) {
          if (seen++ !== occurrence) continue;
          const range = document.createRange();
          range.setStart(t, m.index ?? 0);
          range.setEnd(t, (m.index ?? 0) + word.length);
          const b = range.getBoundingClientRect();
          return { x: b.left, y: b.top, width: b.width, height: b.height };
        }
      }
      return null;
    },
    { word, occurrence },
  );
  if (!inner) throw new Error(`"${word}" (#${occurrence}) not found in editor text`);
  if (!frameElement) return inner;
  const off = await frameElement.evaluate(f => {
    const r = f.getBoundingClientRect();
    return { x: r.left + f.clientLeft, y: r.top + f.clientTop };
  });
  return { ...inner, x: inner.x + off.x, y: inner.y + off.y };
}

export function center(b: { x: number; y: number; width: number; height: number }): { x: number; y: number } {
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

export function markBox(m: Mark): Box {
  return { x: m.left, y: m.top, width: m.width, height: m.height };
}

/** The band where an underline is drawn: lower part of the glyph box plus a few px below. */
export function underlineStrip(b: Box): Box {
  return { x: b.x, y: b.y + b.height * 0.55, width: b.width, height: b.height * 0.45 + 6 };
}

/**
 * Number of saturated-colour pixels inside `box` (viewport coordinates) in a
 * real screenshot. Text, borders and backgrounds in the fixture are all
 * grey, so >0 means an underline (any severity colour) was painted there.
 */
export async function coloredPixels(page: Page, box: Box): Promise<number> {
  const vp = page.viewportSize() ?? { width: 1280, height: 800 };
  const x = Math.max(0, Math.floor(box.x));
  const y = Math.max(0, Math.floor(box.y));
  const right = Math.min(vp.width, Math.ceil(box.x + box.width));
  const bottom = Math.min(vp.height, Math.ceil(box.y + box.height));
  if (right - x < 1 || bottom - y < 1) return 0;
  const png = await page.screenshot({ clip: { x, y, width: right - x, height: bottom - y }, caret: 'hide', animations: 'disabled' });
  return page.evaluate(async b64 => {
    const blob = await (await fetch(`data:image/png;base64,${b64}`)).blob();
    const bmp = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(bmp.width, bmp.height);
    const g = canvas.getContext('2d')!;
    g.drawImage(bmp, 0, 0);
    const d = g.getImageData(0, 0, bmp.width, bmp.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i]!;
      const gr = d[i + 1]!;
      const bl = d[i + 2]!;
      if (Math.max(r, gr, bl) - Math.min(r, gr, bl) > 60) n++;
    }
    return n;
  }, png.toString('base64'));
}

/**
 * Text of every range in every `cc-*` CSS Custom Highlight of the document
 * (page or frame). See the header comment for why the main world can read it.
 */
export async function highlightTexts(target: Page | Frame): Promise<Record<string, string[]>> {
  return target.evaluate(() => {
    const out: Record<string, string[]> = {};
    if (typeof CSS === 'undefined' || !('highlights' in CSS)) return out;
    CSS.highlights.forEach((hl, name) => {
      if (!name.startsWith('cc-')) return;
      const texts: string[] = [];
      hl.forEach(r => {
        if (r instanceof Range) texts.push(r.toString());
        else if (r.startContainer === r.endContainer) texts.push((r.startContainer.textContent ?? '').slice(r.startOffset, r.endOffset));
        else texts.push('[multi-node StaticRange]');
      });
      out[name] = texts;
    });
    return out;
  });
}

export function allHighlighted(h: Record<string, string[]>): string[] {
  return Object.values(h).flat();
}

/** Suggestion card (open shadow root; Playwright CSS locators pierce it). */
export function card(page: Page): Locator {
  return page.locator('[data-cc="popup"] .card');
}

export function replacementButtons(page: Page): Locator {
  return card(page).locator('button.repl');
}
