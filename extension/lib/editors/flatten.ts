/**
 * DOM → plain text flattening for contenteditable editors, plus the offset
 * mapping needed to turn LanguageTool offsets back into DOM Ranges.
 *
 * Pure DOM code: no chrome.* APIs, no layout (no getComputedStyle), so it is
 * cheap enough to run on every edit and testable under happy-dom.
 *
 * The flat text is what the user *sees* as lines, not the raw concatenation
 * of Text nodes: a virtual "\n" is emitted for every <br> and at block
 * boundaries, so `<div>Hola</div><div>com estàs</div>` reads "Hola\ncom estàs"
 * instead of "Holacom estàs". Virtual characters exist only in `text`; they
 * map to no DOM node. Real characters map 1:1 to characters of Text nodes.
 */

/** A run of `Flat.text` that comes verbatim from one Text node. */
export interface FlatSegment {
  /** Start offset in `Flat.text` (inclusive). */
  start: number;
  /** End offset in `Flat.text` (exclusive). Always > start. */
  end: number;
  node: Text;
  /** Offset inside `node.data` that corresponds to `start`. */
  nodeOffset: number;
}

export interface Flat {
  text: string;
  /** Sorted by `start`, non-overlapping. Gaps between them are virtual chars. */
  segments: FlatSegment[];
}

/** Elements that start a new line (no getComputedStyle: tag names only). */
const BLOCK_TAGS = new Set([
  'address', 'article', 'aside', 'blockquote', 'caption', 'center', 'dd', 'details',
  'dialog', 'dir', 'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer',
  'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr', 'legend',
  'li', 'listing', 'main', 'menu', 'nav', 'ol', 'p', 'pre', 'search', 'section',
  'summary', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul', 'xmp',
]);

/** Elements whose content is never user-visible prose. */
const SKIP_TAGS = new Set([
  'audio', 'canvas', 'iframe', 'input', 'math', 'noscript', 'object', 'script',
  'select', 'style', 'svg', 'template', 'textarea', 'video',
]);

/** Elements that preserve whitespace verbatim. */
const PRE_TAGS = new Set(['pre', 'listing', 'xmp', 'plaintext']);

/**
 * Invisible characters editors sprinkle into the DOM as caret anchors (Slate
 * puts U+FEFF in every empty line, others use ZWSP / word joiner). They are
 * dropped from the flat text (the Text node is split into several segments)
 * so LanguageTool never sees "\uFEFFHola" as a misspelt word.
 */
const ZERO_WIDTH = /[\u00ad\u200b\u2060\ufeff]/;
const ZERO_WIDTH_CODES = new Set([0x00ad, 0x200b, 0x2060, 0xfeff]);

/** Whitespace-only text containing a line break: HTML source indentation. */
const FORMATTING_WS = /^[ \t\r\n\f]*[\r\n][ \t\r\n\f]*$/;
const DISPLAY_NONE = /(?:^|;)\s*display\s*:\s*none\b/i;

/** Alt text of emoji images (WhatsApp, Gmail, Slack render emoji as <img>). */
const EMOJI_ALT = /^[\p{Extended_Pictographic}\p{Emoji_Component}\p{Emoji_Modifier}\u200d\ufe0e\ufe0f]{1,16}$/u;
const EMOJI_CORE = /[\p{Extended_Pictographic}\p{Regional_Indicator}]/u;

const NL = 10;
const TEXT_NODE = 3;
const ELEMENT_NODE = 1;

function isSpaceCode(c: number): boolean {
  return c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 0xa0;
}

/**
 * Quoted e-mail text and signatures inside compose boxes (Gmail, Thunderbird,
 * Apple Mail): not written by the user right now, and checking them only adds
 * noise (other people's language, names, legal footers).
 */
const QUOTE_CLASS = /(?:^|\s)(?:gmail_quote|gmail_signature|moz-cite-prefix|moz-signature)(?:\s|$)/;

function shouldSkip(el: Element): boolean {
  const name = el.localName;
  if (SKIP_TAGS.has(name)) return true;
  if (el.hasAttribute('data-cc')) return true;
  if (el.hasAttribute('hidden')) return true;
  if (el.getAttribute('aria-hidden') === 'true') return true;
  if (name === 'blockquote' && el.getAttribute('type') === 'cite') return true;
  const cls = el.getAttribute('class');
  if (cls !== null && (cls.includes('gmail_') || cls.includes('moz-')) && QUOTE_CLASS.test(cls)) return true;
  const style = el.getAttribute('style');
  return style !== null && style.includes('none') && DISPLAY_NONE.test(style);
}

/**
 * True for a sibling (or the lack of one) that already acts as a line edge,
 * so collapsible whitespace next to it is never rendered.
 */
function isLineEdge(sibling: Node | null, parent: Node | null, root: Node): boolean {
  if (sibling === null) {
    return parent === root || (parent !== null && parent.nodeType === ELEMENT_NODE && BLOCK_TAGS.has((parent as Element).localName));
  }
  if (sibling.nodeType !== ELEMENT_NODE) return false;
  const name = (sibling as Element).localName;
  return name === 'br' || BLOCK_TAGS.has(name);
}

/**
 * Flatten the text content of `root` (normally a contenteditable host).
 *
 * - Virtual "\n" for every <br>, and one at block boundaries: before a block
 *   starts and after it ends, never two in a row, none at the very start or
 *   end. Table cells are separated the same way.
 * - Skipped: script/style/template/form controls, `hidden`, inline
 *   `display:none`, `aria-hidden="true"` subtrees, our own `[data-cc]` nodes,
 *   and quoted e-mail / signatures (`.gmail_quote`, `blockquote[type=cite]`…).
 * - Text nodes are kept verbatim except: NBSP reads as a normal space (1:1, so
 *   offsets are unchanged), zero-width caret anchors are dropped, and
 *   whitespace-only nodes holding a line break that sit between blocks (HTML
 *   source indentation, never rendered) are ignored.
 * - Emoji <img> contribute their alt text (virtual); other images act as a
 *   word separator (a virtual space, only if neither side is already a space).
 */
export function flatten(root: Node): Flat {
  const parts: string[] = [];
  const segments: FlatSegment[] = [];
  let len = 0;
  let last = -1; // char code of the last emitted char, -1 when empty
  let pendingBreak = false;
  let pendingSpace = false;
  let preDepth = 0;

  const emitVirtual = (s: string): void => {
    parts.push(s);
    len += s.length;
    last = s.charCodeAt(s.length - 1);
  };

  const flushPending = (nextChar: number): void => {
    if (pendingBreak) {
      if (len > 0 && last !== NL) emitVirtual('\n');
    } else if (pendingSpace) {
      if (len > 0 && !isSpaceCode(last) && !isSpaceCode(nextChar)) emitVirtual(' ');
    }
    pendingBreak = false;
    pendingSpace = false;
  };

  const emitRun = (node: Text, nodeOffset: number, raw: string): void => {
    flushPending(raw.charCodeAt(0));
    const s = raw.includes('\u00a0') ? raw.replace(/\u00a0/g, ' ') : raw;
    segments.push({ start: len, end: len + s.length, node, nodeOffset });
    parts.push(s);
    len += s.length;
    last = s.charCodeAt(s.length - 1);
  };

  const visitText = (node: Text): void => {
    const data = node.data;
    if (data.length === 0) return;
    if (preDepth === 0 && FORMATTING_WS.test(data)) {
      if (isLineEdge(node.previousSibling, node.parentNode, root) && isLineEdge(node.nextSibling, node.parentNode, root)) {
        return;
      }
    }
    if (!ZERO_WIDTH.test(data)) {
      emitRun(node, 0, data);
      return;
    }
    let runStart = -1;
    for (let i = 0; i <= data.length; i++) {
      const boundary = i === data.length || ZERO_WIDTH_CODES.has(data.charCodeAt(i));
      if (boundary) {
        if (runStart >= 0) {
          emitRun(node, runStart, data.slice(runStart, i));
          runStart = -1;
        }
      } else if (runStart < 0) {
        runStart = i;
      }
    }
  };

  const visitImage = (el: Element): void => {
    const alt = el.getAttribute('alt');
    if (alt && EMOJI_ALT.test(alt) && EMOJI_CORE.test(alt)) {
      flushPending(alt.charCodeAt(0));
      emitVirtual(alt);
    } else if (!pendingBreak) {
      pendingSpace = true;
    }
  };

  const visitChildren = (parent: Node): void => {
    for (let child = parent.firstChild; child !== null; child = child.nextSibling) {
      const type = child.nodeType;
      if (type === TEXT_NODE) visitText(child as Text);
      else if (type === ELEMENT_NODE) visitElement(child as Element);
    }
  };

  const visitElement = (el: Element): void => {
    if (shouldSkip(el)) return;
    const name = el.localName;
    if (name === 'br') {
      flushPending(NL);
      emitVirtual('\n');
      return;
    }
    if (name === 'img') {
      visitImage(el);
      return;
    }
    const block = BLOCK_TAGS.has(name);
    const pre = PRE_TAGS.has(name);
    if (block) pendingBreak = true;
    if (pre) preDepth++;
    visitChildren(el);
    if (pre) preDepth--;
    if (block) pendingBreak = true;
  };

  if (root.nodeType === TEXT_NODE) visitText(root as Text);
  else visitChildren(root);

  return { text: parts.join(''), segments };
}

// ---------------------------------------------------------------------------
// Offset mapping (binary search, O(log n) per lookup)
// ---------------------------------------------------------------------------

/** Index of the first segment whose end > offset (contains it or starts after it). */
function firstEndingAfter(segs: readonly FlatSegment[], offset: number): number {
  let lo = 0;
  let hi = segs.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (segs[mid]!.end > offset) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** Index of the last segment whose start < offset, or -1. */
function lastStartingBefore(segs: readonly FlatSegment[], offset: number): number {
  let lo = 0;
  let hi = segs.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (segs[mid]!.start < offset) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

export interface ResolvedSpan {
  /** First real char covered (≥ requested offset). */
  start: number;
  /** End of the last real char covered (≤ requested offset + length). */
  end: number;
  startIndex: number;
  endIndex: number;
  /** False when virtual characters sit strictly inside [start, end). */
  contiguous: boolean;
}

/**
 * Clamp [offset, offset + length) to the real characters it covers: a start
 * on a virtual char moves to the next real char, an end on a virtual char
 * moves back to the end of the previous real char. Null if nothing real is
 * covered or the input is out of range.
 */
export function resolveSpan(flat: Flat, offset: number, length: number): ResolvedSpan | null {
  const segs = flat.segments;
  if (!Number.isFinite(offset) || !Number.isFinite(length) || length <= 0 || offset < 0) return null;
  const endOffset = offset + length;
  const startIndex = firstEndingAfter(segs, offset);
  const endIndex = lastStartingBefore(segs, endOffset);
  if (startIndex >= segs.length || endIndex < 0 || startIndex > endIndex) return null;
  const first = segs[startIndex]!;
  const lastSeg = segs[endIndex]!;
  const start = Math.max(offset, first.start);
  const end = Math.min(endOffset, lastSeg.end);
  if (start >= end) return null;
  let contiguous = true;
  for (let i = startIndex; i < endIndex; i++) {
    if (segs[i]!.end !== segs[i + 1]!.start) {
      contiguous = false;
      break;
    }
  }
  return { start, end, startIndex, endIndex, contiguous };
}

/** DOM Range covering the real characters of [offset, offset + length). */
export function offsetToRange(flat: Flat, offset: number, length: number): Range | null {
  const span = resolveSpan(flat, offset, length);
  if (!span) return null;
  const first = flat.segments[span.startIndex]!;
  const lastSeg = flat.segments[span.endIndex]!;
  try {
    const range = first.node.ownerDocument.createRange();
    range.setStart(first.node, first.nodeOffset + (span.start - first.start));
    range.setEnd(lastSeg.node, lastSeg.nodeOffset + (span.end - lastSeg.start));
    return range;
  } catch {
    // The node changed under us (stale Flat). Callers re-flatten on mutation.
    return null;
  }
}

/**
 * DOM position for a caret at `offset`. Inside a segment (or at its edges)
 * it is exact; inside a run of virtual chars `bias` picks the end of the
 * previous real char ('before') or the start of the next one ('after').
 */
export function offsetToPoint(
  flat: Flat,
  offset: number,
  bias: 'before' | 'after' = 'before',
): { node: Text; offset: number } | null {
  const segs = flat.segments;
  if (!Number.isFinite(offset) || offset < 0 || offset > flat.text.length || segs.length === 0) return null;
  // Last segment starting at or before offset.
  const i = lastStartingBefore(segs, offset + 1);
  const prev = i >= 0 ? segs[i]! : null;
  if (prev && offset <= prev.end && (bias === 'before' || offset < prev.end)) {
    return { node: prev.node, offset: prev.nodeOffset + (offset - prev.start) };
  }
  const next = segs[i + 1];
  if (bias === 'after' && next) return { node: next.node, offset: next.nodeOffset };
  if (prev) return { node: prev.node, offset: prev.nodeOffset + (prev.end - prev.start) };
  return next ? { node: next.node, offset: next.nodeOffset } : null;
}

/**
 * Flat offset of a DOM boundary point (e.g. a selection's focus). Points that
 * fall on skipped content or between blocks resolve to the next real char
 * (or the text length when nothing real follows). Null if the point cannot
 * be compared (different document / detached).
 */
export function pointToOffset(flat: Flat, node: Node, offset: number): number | null {
  const segs = flat.segments;
  if (segs.length === 0) return 0;
  const probe = segs[0]!.node.ownerDocument.createRange();
  try {
    probe.setStart(node, offset);
    probe.collapse(true);
  } catch {
    return null;
  }
  // comparePoint(n, o): -1 when (n, o) is before the probe point, 1 after.
  const cmp = (n: Node, o: number): number | null => {
    try {
      return probe.comparePoint(n, o);
    } catch {
      return null;
    }
  };
  // First segment whose end boundary is at or after the point.
  let lo = 0;
  let hi = segs.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const seg = segs[mid]!;
    const c = cmp(seg.node, seg.nodeOffset + (seg.end - seg.start));
    if (c === null) return null;
    if (c >= 0) hi = mid;
    else lo = mid + 1;
  }
  const seg = segs[lo];
  if (!seg) return flat.text.length;
  if (node === seg.node) {
    const rel = offset - seg.nodeOffset;
    return seg.start + Math.min(Math.max(rel, 0), seg.end - seg.start);
  }
  return seg.start;
}

/** Flat offsets of a DOM Range (start and length), or null. */
export function rangeToOffset(flat: Flat, range: AbstractRange): { offset: number; length: number } | null {
  const start = pointToOffset(flat, range.startContainer, range.startOffset);
  if (start === null) return null;
  if (range.collapsed) return { offset: start, length: 0 };
  const end = pointToOffset(flat, range.endContainer, range.endOffset);
  if (end === null) return null;
  return { offset: start, length: Math.max(0, end - start) };
}
