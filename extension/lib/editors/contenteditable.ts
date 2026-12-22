import { HIGHLIGHT_NAMES, SEVERITY_COLORS } from '../matches';
import type { DisplayMatch, Severity } from '../types';
import { flatten, offsetToPoint, offsetToRange, pointToOffset, resolveSpan, type Flat } from './flatten';
import type { AdapterFactory, EditorAdapter } from './types';

/**
 * Contenteditable adapter built on the CSS Custom Highlight API.
 *
 * - Underlines are Highlight ranges: the user's DOM is never mutated to draw
 *   them (span-wrapping breaks every framework editor).
 * - Text comes from `flatten()`, which inserts virtual "\n" between blocks and
 *   for <br>, so lines are never glued together ("Hola" + "com" ≠ "Holacom").
 * - Replacements go through `execCommand('insertText')` so Lexical, Slate,
 *   ProseMirror, Draft.js, Gmail, WhatsApp… see a native edit (and Ctrl+Z
 *   works); raw DOM mutation is only a last resort.
 *
 * Chromium ≥ 105. Without the Highlight API the factory returns null.
 */

const SEVERITIES: readonly Severity[] = ['spelling', 'grammar', 'style'];

/** Coalescing window for mutation bursts (one keystroke can fire many). */
const DEBOUNCE_MS = 80;

/** Extra px below a line box that still counts as a hit (the wavy line). */
const HIT_SLOP_BOTTOM_PX = 3;
const HIT_SLOP_X_PX = 1;

type RangesBySeverity = Record<Severity, Range[]>;

interface RenderedMatch {
  match: DisplayMatch;
  range: Range;
}

function emptyRanges(): RangesBySeverity {
  return { spelling: [], grammar: [], style: [] };
}

export function highlightApiAvailable(): boolean {
  return (
    typeof CSS !== 'undefined' &&
    CSS !== null &&
    typeof (CSS as { highlights?: unknown }).highlights === 'object' &&
    (CSS as { highlights?: unknown }).highlights !== null &&
    typeof Highlight === 'function'
  );
}

// ---------------------------------------------------------------------------
// Shared highlight registry
// ---------------------------------------------------------------------------
// CSS.highlights is one registry per document. If every adapter registered its
// own Highlight under a common name, the last one would silently evict the
// others' underlines. Instead all adapters feed three shared Highlight objects
// (one per severity) and we rebuild them from every live adapter on change.

const registry = new Map<ContentEditableAdapter, RangesBySeverity>();
let shared: Record<Severity, Highlight> | null = null;

const PRIORITY: Record<Severity, number> = { spelling: 3, grammar: 2, style: 1 };
const A11Y_TYPE: Record<Severity, HighlightType> = {
  spelling: 'spelling-error',
  grammar: 'grammar-error',
  style: 'highlight',
};

function makeHighlight(sev: Severity): Highlight {
  const h = new Highlight();
  h.priority = PRIORITY[sev];
  try {
    h.type = A11Y_TYPE[sev];
  } catch {
    /* older engines: type is informational only */
  }
  return h;
}

function ensureShared(): Record<Severity, Highlight> {
  shared ??= {
    spelling: makeHighlight('spelling'),
    grammar: makeHighlight('grammar'),
    style: makeHighlight('style'),
  };
  for (const sev of SEVERITIES) {
    const name = HIGHLIGHT_NAMES[sev];
    // Re-register if someone (an orphaned copy of this script after an
    // extension reload, the page…) replaced or removed our entry.
    if (CSS.highlights.get(name) !== shared[sev]) CSS.highlights.set(name, shared[sev]);
  }
  return shared;
}

function releaseShared(): void {
  if (!shared) return;
  if (highlightApiAvailable()) {
    for (const sev of SEVERITIES) {
      const name = HIGHLIGHT_NAMES[sev];
      if (CSS.highlights.get(name) === shared[sev]) CSS.highlights.delete(name);
    }
  }
  for (const sev of SEVERITIES) shared[sev].clear();
  shared = null;
}

/** Rebuild the shared highlights from every live adapter. */
function syncHighlights(): void {
  if (registry.size === 0 || !highlightApiAvailable()) {
    releaseShared();
    return;
  }
  const hl = ensureShared();
  for (const sev of SEVERITIES) {
    const h = hl[sev];
    h.clear();
    for (const ranges of registry.values()) {
      for (const r of ranges[sev]) h.add(r);
    }
  }
}

// ---------------------------------------------------------------------------
// ::highlight() stylesheet, injected per tree scope (document / ShadowRoot)
// ---------------------------------------------------------------------------
// Document stylesheets do not reach into shadow trees, so an editor inside a
// ShadowRoot needs its own copy or the underlines stay invisible.

type StyleScope = Document | ShadowRoot;

// nodeType checks instead of instanceof: robust across realms / isolated worlds.
function isDocument(n: Node): n is Document {
  return n.nodeType === 9;
}

function isShadowRoot(n: Node): n is ShadowRoot {
  return n.nodeType === 11 && (n as Partial<ShadowRoot>).host != null;
}

const injectedStyles = new Map<StyleScope, { el: HTMLStyleElement; refs: number }>();

function highlightCss(): string {
  return SEVERITIES.map(
    sev =>
      `::highlight(${HIGHLIGHT_NAMES[sev]}){text-decoration:underline wavy ${SEVERITY_COLORS[sev]};` +
      'text-decoration-skip-ink:none;text-underline-offset:2px;}',
  ).join('\n');
}

function styleScopesFor(el: HTMLElement): StyleScope[] {
  const scopes: StyleScope[] = [el.ownerDocument];
  const root = el.getRootNode();
  if (isShadowRoot(root)) scopes.push(root);
  return scopes;
}

function acquireStyles(scopes: readonly StyleScope[]): void {
  for (const scope of scopes) {
    const entry = injectedStyles.get(scope);
    if (entry && entry.el.isConnected) {
      entry.refs++;
      continue;
    }
    const doc = isDocument(scope) ? scope : scope.ownerDocument;
    const style = doc.createElement('style');
    style.setAttribute('data-cc', 'highlight');
    style.textContent = highlightCss();
    if (isDocument(scope)) (scope.head ?? scope.documentElement).appendChild(style);
    else scope.appendChild(style);
    injectedStyles.set(scope, { el: style, refs: (entry?.refs ?? 0) + 1 });
  }
}

function releaseStyles(scopes: readonly StyleScope[]): void {
  for (const scope of scopes) {
    const entry = injectedStyles.get(scope);
    if (!entry) continue;
    entry.refs--;
    if (entry.refs <= 0) {
      entry.el.remove();
      injectedStyles.delete(scope);
    }
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Selection object that can see (and set) ranges inside `el`'s tree. Chromium
 * exposes a non-standard ShadowRoot#getSelection for shadow trees.
 */
function selectionFor(el: HTMLElement): Selection | null {
  const root = el.getRootNode();
  if (isShadowRoot(root)) {
    const getSel = (root as ShadowRoot & { getSelection?: () => Selection | null }).getSelection;
    if (typeof getSel === 'function') {
      const sel = getSel.call(root);
      if (sel) return sel;
    }
  }
  return el.ownerDocument.defaultView?.getSelection() ?? null;
}

function selectRange(sel: Selection, range: Range): boolean {
  try {
    if (typeof sel.setBaseAndExtent === 'function') {
      sel.setBaseAndExtent(range.startContainer, range.startOffset, range.endContainer, range.endOffset);
    } else {
      sel.removeAllRanges();
      sel.addRange(range);
    }
    return true;
  } catch {
    return false;
  }
}

/** True if `node` lives inside one of our own `[data-cc]` nodes below `host`. */
function insideOwnNode(node: Node, host: HTMLElement): boolean {
  for (let el = node.nodeType === 1 ? (node as Element) : node.parentElement; el && el !== host; el = el.parentElement) {
    if (el.hasAttribute('data-cc')) return true;
  }
  return false;
}

/** True if `node` is inside a contenteditable="false" element below `host`. */
function insideReadOnlyIsland(node: Node, host: HTMLElement): boolean {
  for (let el = node.nodeType === 1 ? (node as Element) : node.parentElement; el && el !== host; el = el.parentElement) {
    const attr = el.getAttribute('contenteditable');
    if (attr !== null) return attr.toLowerCase() === 'false';
  }
  return false;
}

function isOwnRecord(r: MutationRecord, host: HTMLElement): boolean {
  if (insideOwnNode(r.target, host)) return true;
  if (r.type !== 'childList') return false;
  const changed = [...Array.from(r.addedNodes), ...Array.from(r.removedNodes)];
  return changed.length > 0 && changed.every(n => n.nodeType === 1 && (n as Element).hasAttribute('data-cc'));
}

function normalizeSpaces(s: string): string {
  return s.includes('\u00a0') ? s.replace(/\u00a0/g, ' ') : s;
}

function isEditable(el: HTMLElement): boolean {
  const attr = el.getAttribute('contenteditable');
  if (attr !== null) return attr.toLowerCase() !== 'false';
  return el.isContentEditable === true;
}

/**
 * Outermost editing host containing `target` (stays inside its tree scope and
 * stops at a contenteditable="false" island). Null if `target` isn't editable.
 * Exported for the content script; the factory itself trusts its argument.
 */
export function findEditingHost(target: Element): HTMLElement | null {
  let host: HTMLElement | null = null;
  for (let el: Element | null = target; el; el = el.parentElement) {
    const attr = el.getAttribute('contenteditable');
    if (attr === null) continue;
    if (attr.toLowerCase() === 'false') break;
    if ((el as Partial<HTMLElement>).isContentEditable !== undefined) host = el as HTMLElement;
  }
  return host;
}

type ExecOutcome = 'applied' | 'prevented' | 'unavailable';

/**
 * Fire a synthetic spellcheck-style `beforeinput` at `host` for replacing
 * `range` with `value`. True if the editor cancelled it (= took it over).
 */
function dispatchReplacementBeforeInput(host: HTMLElement, range: Range, value: string): boolean {
  if (typeof InputEvent !== 'function') return false;
  const init: InputEventInit & { targetRanges?: StaticRange[] } = {
    inputType: 'insertReplacementText',
    data: value,
    bubbles: true,
    cancelable: true,
    composed: true,
  };
  try {
    if (typeof StaticRange === 'function') init.targetRanges = [new StaticRange(range)];
  } catch {
    /* older engines: editors fall back to the current selection */
  }
  try {
    if (typeof DataTransfer === 'function') {
      const dt = new DataTransfer();
      dt.setData('text/plain', value);
      init.dataTransfer = dt;
    }
  } catch {
    /* optional */
  }
  let ev: InputEvent;
  try {
    ev = new InputEvent('beforeinput', init);
  } catch {
    return false;
  }
  const target = range.startContainer.parentElement && host.contains(range.startContainer.parentElement)
    ? range.startContainer.parentElement
    : host;
  target.dispatchEvent(ev);
  return ev.defaultPrevented;
}

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

class ContentEditableAdapter implements EditorAdapter {
  readonly element: HTMLElement;
  private matches: DisplayMatch[] = [];
  /** getText() at the time `matches` were set: their offsets refer to it. */
  private matchesText: string | null = null;
  private rendered: RenderedMatch[] = [];
  private flat: Flat | null = null;
  /** DOM changed since the ranges were last derived from offsets. */
  private rangesStale = false;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private renderSerial = 0;
  private destroyed = false;
  private readonly observer: MutationObserver;
  private readonly styleScopes: StyleScope[];
  private readonly textCallbacks = new Set<() => void>();
  private readonly clickCallbacks = new Set<(match: DisplayMatch, anchorRect: DOMRect) => void>();

  constructor(el: HTMLElement) {
    this.element = el;
    this.styleScopes = styleScopesFor(el);
    acquireStyles(this.styleScopes);
    this.observer = new MutationObserver(this.onMutations);
    this.observer.observe(el, { childList: true, characterData: true, subtree: true });
    el.addEventListener('input', this.onInput);
    el.addEventListener('click', this.onClick, true);
  }

  // ---- text -------------------------------------------------------------

  getText(): string {
    return this.getFlat().text;
  }

  /** Cached flatten; pending mutation records are drained first so the cache is never stale. */
  private getFlat(): Flat {
    if (this.destroyed) return flatten(this.element);
    this.drainMutations();
    this.flat ??= flatten(this.element);
    return this.flat;
  }

  private drainMutations(): void {
    if (this.destroyed) return;
    const records = this.observer.takeRecords();
    if (records.length > 0) this.onMutations(records);
  }

  // ---- rendering --------------------------------------------------------

  setMatches(matches: DisplayMatch[]): void {
    if (this.destroyed) return;
    this.matches = matches.slice();
    this.matchesText = this.getText();
    this.render();
  }

  private render(): void {
    this.renderSerial++;
    const flat = this.getFlat();
    this.rangesStale = false;
    const max = flat.text.length;
    const rendered: RenderedMatch[] = [];
    for (const m of this.matches) {
      if (!(m.length > 0) || m.offset < 0 || m.offset + m.length > max) continue;
      const range = offsetToRange(flat, m.offset, m.length);
      if (range) rendered.push({ match: m, range });
    }
    this.publish(rendered);
  }

  private publish(rendered: RenderedMatch[]): void {
    this.rendered = rendered;
    const bySeverity = emptyRanges();
    for (const { match, range } of rendered) (bySeverity[match.severity] ?? bySeverity.style).push(range);
    registry.set(this, bySeverity);
    syncHighlights();
  }

  /**
   * After a DOM change: if the text is unchanged (framework re-render), the
   * offsets are still valid, so re-derive the ranges from a fresh flatten.
   * Otherwise the offsets are stale until the content script calls
   * setMatches() again; meanwhile keep the live Ranges (they follow the edit)
   * and drop the ones that collapsed or lost their nodes.
   */
  private refreshRanges(): void {
    if (!this.rangesStale) return;
    if (this.getText() === this.matchesText) {
      this.render();
      return;
    }
    this.rangesStale = false;
    const kept = this.rendered.filter(
      ({ range }) => !range.collapsed && range.startContainer.isConnected && range.endContainer.isConnected,
    );
    if (kept.length !== this.rendered.length) this.publish(kept);
  }

  // ---- change notification ---------------------------------------------

  private readonly onMutations = (records: MutationRecord[]): void => {
    if (this.destroyed) return;
    if (records.every(r => isOwnRecord(r, this.element))) return;
    this.markDirty();
  };

  private readonly onInput = (): void => {
    if (!this.destroyed) this.markDirty();
  };

  private markDirty(): void {
    this.flat = null;
    this.rangesStale = true;
    // Not reset on every event: fires at most DEBOUNCE_MS after the first
    // change of a burst, even while the user keeps typing.
    this.flushTimer ??= setTimeout(this.flush, DEBOUNCE_MS);
  }

  private readonly flush = (): void => {
    this.flushTimer = null;
    if (this.destroyed) return;
    const serial = this.renderSerial;
    // Callbacks first: the content script normally shifts the matches and
    // calls setMatches() synchronously, which re-renders with fresh offsets.
    for (const cb of [...this.textCallbacks]) {
      try {
        cb();
      } catch (err) {
        console.error('[corrector-catala] onTextChange callback failed', err);
      }
    }
    if (this.destroyed || this.renderSerial !== serial) return;
    this.refreshRanges();
  };

  onTextChange(cb: () => void): () => void {
    this.textCallbacks.add(cb);
    return () => {
      this.textCallbacks.delete(cb);
    };
  }

  // ---- clicks -----------------------------------------------------------

  onMatchClick(cb: (match: DisplayMatch, anchorRect: DOMRect) => void): () => void {
    this.clickCallbacks.add(cb);
    return () => {
      this.clickCallbacks.delete(cb);
    };
  }

  /**
   * Hit-test the click point against the client rects of the drawn ranges
   * (works the same inside shadow DOM, unlike caretPositionFromPoint). Never
   * preventDefault: the caret must still move where the user clicked.
   */
  private readonly onClick = (e: MouseEvent): void => {
    if (this.destroyed || this.clickCallbacks.size === 0 || e.button !== 0) return;
    // A shift-click / drag selection is not a request for suggestions.
    const sel = selectionFor(this.element);
    if (sel && sel.rangeCount > 0 && !sel.isCollapsed) return;
    this.drainMutations();
    this.refreshRanges();
    if (this.rendered.length === 0) return;

    const x = e.clientX;
    const y = e.clientY;
    let best: RenderedMatch | null = null;
    let bestRect: DOMRect | null = null;
    for (const item of this.rendered) {
      const rects = item.range.getClientRects();
      for (let i = 0; i < rects.length; i++) {
        const r = rects[i];
        if (!r || r.width === 0) continue;
        if (
          x >= r.left - HIT_SLOP_X_PX &&
          x <= r.right + HIT_SLOP_X_PX &&
          y >= r.top &&
          y <= r.bottom + HIT_SLOP_BOTTOM_PX
        ) {
          if (!best || item.match.length < best.match.length) {
            best = item;
            bestRect = r;
          }
          break;
        }
      }
    }
    if (!best || !bestRect) return;
    for (const cb of [...this.clickCallbacks]) cb(best.match, bestRect);
  };

  // ---- replacement ------------------------------------------------------

  applyReplacement(offset: number, length: number, value: string): boolean {
    if (this.destroyed) return false;
    if (!Number.isInteger(offset) || !Number.isInteger(length) || offset < 0 || length < 0) return false;
    const before = this.getFlat();
    const oldText = before.text;
    if (offset + length > oldText.length) return false;
    const edit = this.editTarget(before, offset, length, value);
    if (!edit) return false;

    const outcome = this.execInsert(edit.range, edit.value);
    if (outcome === 'prevented') {
      // The editor cancelled the native edit and applies it itself (possibly
      // after a microtask / render). Raw-mutating now would double-apply.
      this.markDirty();
      return true;
    }
    if (outcome === 'applied') {
      const now = this.getText();
      const expected = oldText.slice(0, offset) + normalizeSpaces(value) + oldText.slice(offset + length);
      if (now === expected) {
        this.settleCaret(offset, normalizeSpaces(value));
        return true;
      }
      if (now !== oldText) {
        // Something changed. Accept it if our value landed at `offset` (the
        // editor may add a trailing <br> etc.); never apply a second time.
        const landed = now.startsWith(normalizeSpaces(value), offset);
        if (landed) this.settleCaret(offset, normalizeSpaces(value));
        return landed;
      }
      // Nothing changed: the editor ignored the command. Fall through.
    }
    return this.domReplace(offset, length, value);
  }

  /**
   * Editors that re-render after a native edit (Draft.js…) can restore their
   * own idea of the caret, which may land inside the replaced word. Once
   * they have settled, put a collapsed caret right after the inserted text,
   * unless the user (or the editor) has already moved it elsewhere on purpose.
   */
  private settleCaret(offset: number, value: string): void {
    const target = offset + value.length;
    const win = this.element.ownerDocument.defaultView;
    if (!win) return;
    win.requestAnimationFrame(() =>
      win.requestAnimationFrame(() => {
        if (this.destroyed) return;
        const sel = selectionFor(this.element);
        if (!sel || !sel.isCollapsed || !sel.anchorNode || !this.element.contains(sel.anchorNode)) return;
        const flat = this.getFlat();
        if (flat.text.slice(offset, target) !== value) return;
        const at = pointToOffset(flat, sel.anchorNode, sel.anchorOffset);
        // Only correct a caret left inside the replacement itself.
        if (at === null || at === target || at < offset || at > target) return;
        const p = offsetToPoint(flat, target, 'before');
        if (!p) return;
        try {
          sel.collapse(p.node, p.offset);
        } catch {
          /* cosmetic */
        }
      }),
    );
  }

  /**
   * DOM range + value for an edit of [offset, offset + length). Virtual chars
   * at the edges are trimmed (and must match the value's edges); virtual chars
   * strictly inside (a block boundary) make the edit unsafe → null.
   */
  private editTarget(flat: Flat, offset: number, length: number, value: string): { range: Range; value: string } | null {
    const doc = this.element.ownerDocument;
    if (length === 0) {
      const p = offsetToPoint(flat, offset, 'before');
      if (!p) return null;
      const range = doc.createRange();
      range.setStart(p.node, p.offset);
      range.collapse(true);
      return { range, value };
    }
    const span = resolveSpan(flat, offset, length);
    if (!span || !span.contiguous) return null;
    const lead = flat.text.slice(offset, span.start);
    const trail = flat.text.slice(span.end, offset + length);
    let v = value;
    if (lead || trail) {
      const nv = normalizeSpaces(v);
      if (!nv.startsWith(lead) || !nv.endsWith(trail) || nv.length < lead.length + trail.length) return null;
      v = v.slice(lead.length, v.length - trail.length);
    }
    const range = offsetToRange(flat, span.start, span.end - span.start);
    if (!range) return null;
    // Text inside a contenteditable="false" island (mention chips…) is read
    // for context but must not be edited.
    if (insideReadOnlyIsland(range.commonAncestorContainer, this.element)) return null;
    return { range, value: v };
  }

  /** Select `range` and run the native editing command. */
  private execInsert(range: Range, value: string): ExecOutcome {
    const doc = this.element.ownerDocument;
    if (typeof doc.execCommand !== 'function') return 'unavailable';
    const sel = selectionFor(this.element);
    if (!sel) return 'unavailable';
    try {
      this.element.focus({ preventScroll: true });
    } catch {
      /* focus can throw on exotic hosts; the selection is what matters */
    }
    if (!selectRange(sel, range)) return 'unavailable';

    // Model-driven editors (Slate, Lexical…) ignore DOM edits they did not
    // initiate and revert them on the next render. They all handle the event
    // the browser's own spellchecker sends: a cancelable `beforeinput` of type
    // insertReplacementText with the target range. If the editor cancels it,
    // it has applied the edit to its model itself. Plain contenteditables and
    // mutation-driven editors (ProseMirror, Quill, Gmail) ignore it and get
    // execCommand below.
    if (value !== '' && dispatchReplacementBeforeInput(this.element, range, value)) return 'prevented';
    if (!selectRange(sel, range)) return 'unavailable';

    // Capture what the editor does with the edit events execCommand fires.
    const seen: Event[] = [];
    const watch = (ev: Event): void => {
      seen.push(ev);
    };
    this.element.addEventListener('beforeinput', watch, true);
    this.element.addEventListener('textInput', watch, true);
    let ok = false;
    try {
      ok = value === '' ? doc.execCommand('delete', false) : doc.execCommand('insertText', false, value);
    } catch {
      ok = false;
    } finally {
      this.element.removeEventListener('beforeinput', watch, true);
      this.element.removeEventListener('textInput', watch, true);
    }
    if (seen.some(ev => ev.defaultPrevented)) return 'prevented';
    return ok ? 'applied' : 'unavailable';
  }

  /** Last resort: mutate the DOM directly, like the browser's own spellchecker. */
  private domReplace(offset: number, length: number, value: string): boolean {
    const flat = this.getFlat();
    const edit = this.editTarget(flat, offset, length, value);
    if (!edit) return false;
    const doc = this.element.ownerDocument;
    const { range } = edit;
    let caretNode: Node;
    let caretOffset: number;
    try {
      range.deleteContents();
      if (edit.value) {
        const text = doc.createTextNode(edit.value);
        range.insertNode(text);
        caretNode = text;
        caretOffset = text.length;
      } else {
        caretNode = range.startContainer;
        caretOffset = range.startOffset;
      }
    } catch {
      return false;
    }
    const sel = selectionFor(this.element);
    if (sel) {
      try {
        sel.collapse(caretNode, caretOffset);
      } catch {
        /* caret placement is cosmetic */
      }
    }
    this.markDirty();
    this.element.dispatchEvent(
      new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertReplacementText', data: value }),
    );
    return true;
  }

  // ---- teardown ---------------------------------------------------------

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.flushTimer !== null) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.observer.disconnect();
    this.element.removeEventListener('input', this.onInput);
    this.element.removeEventListener('click', this.onClick, true);
    this.textCallbacks.clear();
    this.clickCallbacks.clear();
    this.matches = [];
    this.rendered = [];
    this.flat = null;
    registry.delete(this);
    syncHighlights();
    releaseStyles(this.styleScopes);
  }
}

/**
 * Factory for contenteditable editing hosts. The caller passes the outermost
 * contenteditable element (see `findEditingHost`); nested hosts are its job.
 */
export const contentEditableAdapterFactory: AdapterFactory = el => {
  // nodeType / localName rather than instanceof: works for elements of other realms too.
  if (!el || el.nodeType !== 1 || typeof el.getAttribute !== 'function') return null;
  if (el.localName === 'textarea' || el.localName === 'input') return null;
  if (!isEditable(el)) return null;
  if (!highlightApiAvailable()) return null;
  return new ContentEditableAdapter(el);
};
