import { SEVERITY_COLORS, shiftMatches } from '../matches';
import type { DisplayMatch, Severity } from '../types';
import type { AdapterFactory, EditorAdapter } from './types';

/*
 * Adapter for <textarea> and single-line text <input>.
 *
 * Form fields cannot hold markup, so underlines are drawn on a "mirror": a
 * copy of the field's text with transparent glyphs, laid out with the same
 * box, font and wrapping, floating exactly over the field.
 *
 * Rules learnt the hard way:
 * - Never wrap, move or restyle the user's element. Wrapping it blurred the
 *   field mid-focus (first keystroke lost) and broke flex/grid layouts such as
 *   Google search. The mirror lives at the end of <body> (or inside the
 *   top-layer element holding the field: modal <dialog>, popover, fullscreen)
 *   with `position: fixed`, and is re-aligned to the field's client rect.
 * - The mirror is `pointer-events: none` all the way down, so clicks, caret
 *   placement and selection reach the field untouched. Clicks on underlined
 *   words are found by hit-testing the field's own `click` event against the
 *   mark rects.
 * - Copying ~40 computed properties is the costly part. It happens on attach,
 *   focus, resize and a slow poll; scroll frames only move/clip the mirror.
 * - With nothing to underline the mirror is `display: none` and scroll/resize
 *   frames are skipped entirely.
 * - Every style is set inline with !important: some sites strip injected
 *   stylesheets, others style `div`/`span` globally.
 */

/** Latency of onTextChange (contract: ≤ 80 ms). Usually beaten by the next frame. */
const TEXT_CHANGE_DELAY_MS = 40;
/** Safety-net poll: programmatic value changes (no `input` event), layout shifts. */
const POLL_MS = 500;
/** While underlines are shown, re-copy computed styles every N polls. */
const STYLE_POLL_EVERY = 2;
/** The wavy line sits below the glyph box; clicks this far below a mark still count. */
const CLICK_SLOP_BELOW_PX = 3;
/** offsetWidth/clientWidth are integers: ignore 1 px rounding noise. */
const MIN_SCROLLBAR_PX = 2;

const TEXT_INPUT_TYPES = new Set(['text', 'search']);

/** Inherited text-layout properties copied verbatim from the field. */
const TEXT_PROPS = [
  'direction',
  'unicode-bidi',
  'writing-mode',
  'text-orientation',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'font-stretch',
  'font-size-adjust',
  'font-kerning',
  'font-feature-settings',
  'font-variation-settings',
  'font-optical-sizing',
  'font-synthesis',
  'font-variant-caps',
  'font-variant-ligatures',
  'font-variant-numeric',
  'font-variant-east-asian',
  'font-variant-position',
  'font-variant-alternates',
  'line-height',
  'letter-spacing',
  'word-spacing',
  'tab-size',
  'text-transform',
  'text-indent',
  'text-align',
  'text-align-last',
  'text-justify',
  'text-rendering',
  '-webkit-font-smoothing',
  'word-break',
  'overflow-wrap',
  'line-break',
  'hyphens',
  'hyphenate-character',
  'text-wrap-style',
] as const;

/** Wrapping, textarea only (an <input> is always `white-space: pre`). */
const WRAP_PROPS = ['white-space', 'white-space-collapse', 'text-wrap-mode'] as const;

function css(decls: Record<string, string>): string {
  return Object.entries(decls)
    .map(([k, v]) => `${k}: ${v} !important`)
    .join('; ');
}

const MIRROR_BASE = {
  all: 'unset',
  position: 'fixed',
  top: '0',
  left: '0',
  margin: '0',
  'box-sizing': 'border-box',
  'border-style': 'solid',
  'border-color': 'transparent',
  overflow: 'hidden',
  contain: 'strict',
  'pointer-events': 'none',
  'user-select': 'none',
  color: 'transparent',
  '-webkit-text-fill-color': 'transparent',
  'text-shadow': 'none',
  background: 'transparent',
  // Windows high-contrast would otherwise paint the transparent text.
  'forced-color-adjust': 'none',
  'transform-origin': '0 0',
  visibility: 'hidden',
  display: 'none',
};

const MIRROR_CSS_TEXTAREA = css(MIRROR_BASE);
const MIRROR_CSS_INPUT = css({
  ...MIRROR_BASE,
  // An <input> centres its single line vertically in the content box.
  'align-items': 'center',
  // Small inputs leave no room below the text: let the wavy line run into the
  // padding/border (clip-path still clips at the border box; the clip wrapper
  // clips the text horizontally at the content box like the input does).
  overflow: 'visible',
  contain: 'size layout style',
});

const CONTENT_CSS_TEXTAREA = css({ all: 'unset', display: 'block' });
// An <input> clips its text at the content box (a textarea, at the padding
// box): clip horizontally only, so the wavy line below the glyphs survives.
const CLIP_CSS_INPUT = css({
  all: 'unset',
  display: 'block',
  flex: '1 1 auto',
  'min-width': '0',
  'overflow-x': 'clip',
  'overflow-y': 'visible',
});
const CONTENT_CSS_INPUT = css({
  all: 'unset',
  display: 'block',
  // As wide as the text, but at least the box so `text-align` still applies.
  width: 'max-content',
  'min-width': '100%',
  'white-space': 'pre',
});

const markCssCache = new Map<string, string>();
function markCss(severity: Severity): string {
  let value = markCssCache.get(severity);
  if (value === undefined) {
    value = css({
      all: 'unset',
      'text-decoration-line': 'underline',
      'text-decoration-style': 'wavy',
      'text-decoration-color': SEVERITY_COLORS[severity] ?? SEVERITY_COLORS.spelling,
      'text-decoration-skip-ink': 'none',
      'text-underline-offset': '2px',
    });
    markCssCache.set(severity, value);
  }
  return value;
}

type TextField = HTMLTextAreaElement | HTMLInputElement;

interface Run {
  match: DisplayMatch;
  start: number;
  end: number;
}

interface Mark {
  span: HTMLSpanElement;
  match: DisplayMatch;
}

interface Box {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

interface Clipper {
  el: Element;
  x: boolean;
  y: boolean;
}

interface BoxModel {
  borderTop: number;
  borderRight: number;
  borderBottom: number;
  borderLeft: number;
  paddingTop: number;
  paddingRight: number;
  paddingBottom: number;
  paddingLeft: number;
  rtl: boolean;
}

/** Inline-style writer that skips no-op writes (they still invalidate style). */
class StyleWriter {
  private readonly cache = new Map<string, string>();

  constructor(private readonly target: HTMLElement) {}

  set(prop: string, value: string): void {
    // '' means "unsupported here": removing the declaration would let the
    // page's cascade in, so keep whatever was there.
    if (value === '' || this.cache.get(prop) === value) return;
    this.cache.set(prop, value);
    this.target.style.setProperty(prop, value, 'important');
  }
}

class TextFieldAdapter implements EditorAdapter {
  readonly element: TextField;

  private readonly isTextarea: boolean;
  private readonly mirror: HTMLDivElement;
  private readonly content: HTMLDivElement;
  private readonly mirrorStyle: StyleWriter;
  private readonly contentStyle: StyleWriter;
  private readonly listeners = new AbortController();
  private readonly resizeObserver: ResizeObserver | null;
  private readonly pollId: ReturnType<typeof setInterval>;

  private readonly textChangeCbs = new Set<() => void>();
  private readonly clickCbs = new Set<(match: DisplayMatch, anchorRect: DOMRect) => void>();

  /** Matches as last given to setMatches, and the text their offsets refer to. */
  private matches: DisplayMatch[] = [];
  private matchesText = '';

  /** What the mirror currently shows. */
  private renderedText: string | null = null;
  private runs: Run[] = [];
  private marks: Mark[] = [];
  /** True while at least one underline is rendered. */
  private active = false;
  /** Visible part of the field (viewport coords) when the mirror is shown. */
  private visibleBox: Box | null = null;

  private lastValue: string;
  private box: BoxModel | null = null;
  private clippers: Clipper[] = [];
  private host: Element | null = null;
  /** Offset of the mirror's containing block when it is not the viewport. */
  private cbDx = 0;
  private cbDy = 0;
  private checkContainingBlock = true;

  private needRender = false;
  private needStyles = true;
  private textChangePending = false;
  private textChangeTimer: ReturnType<typeof setTimeout> | null = null;
  private frameId: number | null = null;
  private inFrame = false;
  private pollTicks = 0;
  private destroyed = false;

  constructor(el: TextField) {
    this.element = el;
    this.isTextarea = el instanceof HTMLTextAreaElement;
    this.lastValue = el.value;

    this.mirror = document.createElement('div');
    this.mirror.setAttribute('data-cc', 'mirror');
    this.mirror.setAttribute('aria-hidden', 'true');
    this.mirror.style.cssText = this.isTextarea ? MIRROR_CSS_TEXTAREA : MIRROR_CSS_INPUT;
    this.content = document.createElement('div');
    if (this.isTextarea) {
      this.content.style.cssText = CONTENT_CSS_TEXTAREA;
      this.mirror.appendChild(this.content);
    } else {
      this.content.style.cssText = CONTENT_CSS_INPUT;
      const clip = document.createElement('div');
      clip.style.cssText = CLIP_CSS_INPUT;
      clip.appendChild(this.content);
      this.mirror.appendChild(clip);
    }
    this.mirrorStyle = new StyleWriter(this.mirror);
    this.contentStyle = new StyleWriter(this.content);

    const { signal } = this.listeners;
    const passive: AddEventListenerOptions = { signal, passive: true };
    const capture: AddEventListenerOptions = { signal, passive: true, capture: true };
    el.addEventListener('input', this.onTextEvent, { signal });
    el.addEventListener('change', this.onTextEvent, { signal });
    el.addEventListener('focus', this.onRestyle, { signal });
    // (Typed through HTMLElement: overloads are lost on the element union.)
    (el as HTMLElement).addEventListener('click', this.onClick, { signal });
    // An <input> scrolls horizontally with the caret; keyup/pointerup catch
    // caret moves in case the engine does not fire `scroll` for it.
    el.addEventListener('scroll', this.onMove, passive);
    el.addEventListener('keyup', this.onMove, passive);
    el.addEventListener('pointerup', this.onMove, passive);
    // Any scroll anywhere may move the field on screen (capture sees them all).
    window.addEventListener('scroll', this.onMove, capture);
    window.addEventListener('resize', this.onRestyle, passive);
    window.addEventListener('transitionend', this.onMove, capture);
    window.addEventListener('animationend', this.onMove, capture);
    // `scroll` is not composed: listen on every shadow root above the field.
    let root = el.getRootNode();
    while (root instanceof ShadowRoot) {
      root.addEventListener('scroll', this.onMove, capture);
      root = root.host.getRootNode();
    }

    this.resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(this.onRestyle) : null;
    this.resizeObserver?.observe(el, { box: 'border-box' });
    this.pollId = setInterval(this.poll, POLL_MS);
  }

  // ---- EditorAdapter --------------------------------------------------------

  getText(): string {
    return this.element.value;
  }

  setMatches(matches: DisplayMatch[]): void {
    if (this.destroyed) return;
    this.matches = matches.slice();
    this.matchesText = this.element.value;
    this.needRender = true;
    this.schedule();
  }

  applyReplacement(offset: number, length: number, value: string): boolean {
    if (this.destroyed) return false;
    const el = this.element;
    if (el.readOnly || el.disabled) return false;
    const current = el.value;
    if (
      !Number.isInteger(offset) ||
      !Number.isInteger(length) ||
      offset < 0 ||
      length < 0 ||
      offset + length > current.length
    ) {
      return false;
    }
    const expected = current.slice(0, offset) + value + current.slice(offset + length);
    if (expected === current) return true;
    const caret = offset + value.length;

    try {
      el.focus({ preventScroll: true });
    } catch {
      // Ignore: focus() can throw on exotic hosts; the fallback still works.
    }

    // Preferred path: the browser's editing pipeline keeps React/Vue state in
    // sync and makes the change undoable with Ctrl+Z. Only when the field
    // really has focus, or insertText would type into some other element.
    let edited = false;
    if (this.hasFocus() && typeof document.execCommand === 'function') {
      try {
        el.setSelectionRange(offset, offset + length);
        edited =
          value === ''
            ? document.execCommand('delete', false)
            : document.execCommand('insertText', false, value);
      } catch {
        edited = false;
      }
    }

    if (!edited || el.value !== expected) {
      // Native setter: bypasses per-instance overrides (React's value
      // tracker) so the framework sees a real change on the next `input`.
      const proto = this.isTextarea ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, expected);
      else el.value = expected;
      el.dispatchEvent(
        typeof InputEvent === 'function'
          ? new InputEvent('input', {
              bubbles: true,
              composed: true,
              inputType: 'insertReplacementText',
              data: value,
            })
          : new Event('input', { bubbles: true, composed: true }),
      );
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }

    try {
      el.setSelectionRange(caret, caret);
    } catch {
      // Ignore: only fails on detached/unsupported fields.
    }
    return el.value === expected;
  }

  onTextChange(cb: () => void): () => void {
    this.textChangeCbs.add(cb);
    return () => {
      this.textChangeCbs.delete(cb);
    };
  }

  onMatchClick(cb: (match: DisplayMatch, anchorRect: DOMRect) => void): () => void {
    this.clickCbs.add(cb);
    return () => {
      this.clickCbs.delete(cb);
    };
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.listeners.abort();
    this.resizeObserver?.disconnect();
    clearInterval(this.pollId);
    if (this.frameId !== null) cancelAnimationFrame(this.frameId);
    if (this.textChangeTimer !== null) clearTimeout(this.textChangeTimer);
    this.frameId = null;
    this.textChangeTimer = null;
    this.mirror.remove();
    this.textChangeCbs.clear();
    this.clickCbs.clear();
    this.matches = [];
    this.runs = [];
    this.marks = [];
    this.clippers = [];
    this.host = null;
  }

  // ---- Events ---------------------------------------------------------------

  private readonly onTextEvent = (): void => {
    if (this.destroyed) return;
    this.lastValue = this.element.value;
    this.textChangePending = true;
    // Normally the next animation frame fires the callbacks (then renders);
    // the timer covers throttled frames (background tabs).
    if (this.textChangeTimer === null) {
      this.textChangeTimer = setTimeout(this.onTextChangeTimer, TEXT_CHANGE_DELAY_MS);
    }
    this.schedule();
  };

  private readonly onTextChangeTimer = (): void => {
    this.textChangeTimer = null;
    if (this.destroyed || !this.textChangePending) return;
    this.fireTextChange();
    this.schedule();
  };

  /** The field may have moved on screen: re-place (no style copy). */
  private readonly onMove = (): void => {
    if (this.active) this.schedule();
  };

  /** Size, focus or viewport changed: styles may have too. */
  private readonly onRestyle = (): void => {
    this.needStyles = true;
    if (this.active) this.schedule();
  };

  private readonly poll = (): void => {
    if (this.destroyed) return;
    // Chat boxes clear the field programmatically after sending; form.reset()
    // and framework-driven updates fire no `input` either.
    if (this.element.value !== this.lastValue) {
      this.onTextEvent();
      return;
    }
    if (!this.active) return;
    // Catches layout shifts (content inserted above) and class-driven font
    // changes that neither scroll nor resize the field.
    if (++this.pollTicks % STYLE_POLL_EVERY === 0) this.needStyles = true;
    this.schedule();
  };

  private readonly onClick = (ev: MouseEvent): void => {
    if (this.destroyed || this.clickCbs.size === 0) return;
    // Plain single primary click only: detail 0 = synthetic, ≥2 = word/line
    // selection; modifiers extend the selection.
    if (ev.button !== 0 || ev.detail !== 1 || ev.shiftKey || ev.altKey || ev.ctrlKey || ev.metaKey) return;
    const el = this.element;
    if (el.selectionStart !== el.selectionEnd) return; // end of a drag-select
    this.flush();
    const vis = this.visibleBox;
    if (!this.active || !vis) return;
    const x = ev.clientX;
    const y = ev.clientY;
    if (x < vis.left || x > vis.right || y < vis.top || y > vis.bottom) return;
    const hit = this.hitTest(x, y);
    if (!hit) return;
    for (const cb of [...this.clickCbs]) {
      if (this.destroyed) return;
      safeCall(() => cb(hit.match, hit.rect));
    }
  };

  // ---- Frame pipeline ---------------------------------------------------------

  private schedule(): void {
    if (this.destroyed || this.inFrame || this.frameId !== null) return;
    this.frameId = requestAnimationFrame(this.frame);
  }

  /** Run any pending frame work now (before hit-testing a click). */
  private flush(): void {
    if (this.frameId !== null) {
      cancelAnimationFrame(this.frameId);
      this.frameId = null;
    }
    this.frame();
  }

  private readonly frame = (): void => {
    this.frameId = null;
    if (this.destroyed) return;
    this.inFrame = true;
    try {
      // A programmatic change (no `input` event) not yet seen by the poll.
      if (this.element.value !== this.lastValue) {
        this.lastValue = this.element.value;
        this.textChangePending = true;
      }
      // Callbacks first: the caller answers a text change by re-sending
      // shifted matches synchronously, and those are what we must draw (and
      // hand to click callbacks, so offsets agree with the caller's text).
      if (this.textChangePending) this.fireTextChange();
      if (this.destroyed) return;
      const value = this.element.value;
      if (this.needRender || value !== this.renderedText) this.render(value);
      if (this.active) this.update();
    } finally {
      this.inFrame = false;
    }
  };

  private fireTextChange(): void {
    this.textChangePending = false;
    if (this.textChangeTimer !== null) {
      clearTimeout(this.textChangeTimer);
      this.textChangeTimer = null;
    }
    for (const cb of [...this.textChangeCbs]) {
      if (this.destroyed) return;
      safeCall(cb);
    }
  }

  // ---- Rendering --------------------------------------------------------------

  private render(value: string): void {
    this.needRender = false;
    const runs = this.effectiveRuns(value);

    if (value === this.renderedText && sameLayout(runs, this.runs)) {
      // Same underlines in the same places: keep the DOM, refresh the match
      // objects handed to click callbacks.
      this.runs = runs;
      runs.forEach((run, i) => {
        const mark = this.marks[i];
        if (mark) mark.match = run.match;
      });
      return;
    }

    this.renderedText = value;
    this.runs = runs;
    this.marks = [];

    if (runs.length === 0) {
      this.content.replaceChildren();
      this.active = false;
      this.visibleBox = null;
      this.mirrorStyle.set('display', 'none');
      return;
    }

    const frag = document.createDocumentFragment();
    let cursor = 0;
    for (const run of runs) {
      if (run.start > cursor) frag.append(value.slice(cursor, run.start));
      const span = document.createElement('span');
      span.style.cssText = markCss(run.match.severity);
      span.setAttribute('data-cc-id', run.match.id);
      span.setAttribute('data-severity', run.match.severity);
      span.textContent = value.slice(run.start, run.end);
      frag.append(span);
      this.marks.push({ span, match: run.match });
      cursor = run.end;
    }
    if (cursor < value.length) frag.append(value.slice(cursor));
    // A trailing "\n" opens an empty last line in a textarea but not in a div.
    if (this.isTextarea && value.endsWith('\n')) frag.append('\u200b');
    this.content.replaceChildren(frag);

    if (!this.active) {
      this.active = true;
      this.needStyles = true;
    }
    if (!this.mirror.isConnected) this.mountMirror();
  }

  /**
   * Matches to draw on `value`: re-anchored if the text changed since
   * setMatches (the caller re-sends shifted matches within a frame, this only
   * covers the gap), sorted, and without anything out of range or overlapping
   * (an overlap would duplicate text in the mirror and shift every underline
   * after it).
   */
  private effectiveRuns(value: string): Run[] {
    if (this.matches.length === 0) return [];
    let list =
      value === this.matchesText ? this.matches : shiftMatches(this.matchesText, value, this.matches);
    if (!isSortedByOffset(list)) list = [...list].sort((a, b) => a.offset - b.offset);
    const runs: Run[] = [];
    let cursor = 0;
    for (const match of list) {
      const start = match.offset;
      const end = start + match.length;
      if (!Number.isInteger(start) || !Number.isInteger(match.length)) continue;
      if (match.length <= 0 || start < cursor || end > value.length) continue;
      runs.push({ match, start, end });
      cursor = end;
    }
    return runs;
  }

  private mountMirror(): void {
    const doc = this.element.ownerDocument;
    const target = this.host ?? doc.body ?? doc.documentElement;
    if (this.mirror.parentNode !== target) target.appendChild(this.mirror);
  }

  // ---- Placement --------------------------------------------------------------

  private update(): void {
    const el = this.element;
    const s = this.mirrorStyle;
    if (!this.mirror.isConnected) this.needStyles = true;

    const rect = el.getBoundingClientRect();
    if (!this.isShown(rect)) {
      s.set('visibility', 'hidden');
      this.visibleBox = null;
      this.needStyles = true; // resync when it shows up again
      return;
    }
    if (this.needStyles || !this.box) this.syncStyles();
    const box = this.box;
    if (!box) return;

    // The field may sit under a CSS transform/zoom: lay the mirror out at the
    // field's untransformed size and scale it to the on-screen size.
    const ow = el.offsetWidth;
    const oh = el.offsetHeight;
    const scaled = Math.abs(rect.width - ow) > 1 || Math.abs(rect.height - oh) > 1;
    const width = scaled && ow > 0 ? ow : rect.width;
    const height = scaled && oh > 0 ? oh : rect.height;
    const sx = scaled && ow > 0 ? rect.width / ow : 1;
    const sy = scaled && oh > 0 ? rect.height / oh : 1;

    // A visible scrollbar narrows the text area without changing the box.
    // (An <input> never shows one; its clientWidth is not comparable.)
    const sbV = this.isTextarea
      ? scrollbarSize(ow - el.clientWidth - box.borderLeft - box.borderRight)
      : 0;
    const sbH = this.isTextarea
      ? scrollbarSize(oh - el.clientHeight - box.borderTop - box.borderBottom)
      : 0;
    const scrollLeft = el.scrollLeft;
    const scrollTop = this.isTextarea ? el.scrollTop : 0;
    const vis = this.visibleArea(rect);

    s.set('display', this.isTextarea ? 'block' : 'flex');
    s.set('left', px(rect.left - this.cbDx));
    s.set('top', px(rect.top - this.cbDy));
    s.set('width', px(width));
    s.set('height', px(height));
    s.set('transform', sx === 1 && sy === 1 ? 'none' : `scale(${sx}, ${sy})`);
    s.set('padding-left', px(box.paddingLeft + (box.rtl ? sbV : 0)));
    s.set('padding-right', px(box.paddingRight + (box.rtl ? 0 : sbV)));
    s.set('padding-bottom', px(box.paddingBottom + sbH));
    // Translate instead of scrolling the mirror: its own scroll range can be
    // shorter than the field's and would clamp.
    this.contentStyle.set(
      'transform',
      scrollLeft === 0 && scrollTop === 0 ? 'none' : `translate(${px(-scrollLeft)}, ${px(-scrollTop)})`,
    );

    if (!vis) {
      s.set('visibility', 'hidden');
      this.visibleBox = null;
      return;
    }
    s.set('clip-path', clipInset(rect, vis, sx, sy, !this.isTextarea));
    s.set('visibility', 'visible');
    this.visibleBox = vis;
    this.correctContainingBlock(rect);
  }

  private isShown(rect: DOMRect): boolean {
    const el = this.element;
    if (!el.isConnected || rect.width < 1 || rect.height < 1) return false;
    if (typeof el.checkVisibility === 'function') {
      return el.checkVisibility({
        opacityProperty: true,
        visibilityProperty: true,
        checkOpacity: true,
        checkVisibilityCSS: true,
      });
    }
    return true;
  }

  /** Field rect ∩ viewport ∩ padding box of every ancestor that clips it. */
  private visibleArea(rect: DOMRect): Box | null {
    let top = Math.max(rect.top, 0);
    let left = Math.max(rect.left, 0);
    let right = Math.min(rect.right, window.innerWidth);
    let bottom = Math.min(rect.bottom, window.innerHeight);
    for (const c of this.clippers) {
      if (!c.el.isConnected) continue;
      const r = c.el.getBoundingClientRect();
      if (c.x) {
        const l = r.left + c.el.clientLeft;
        left = Math.max(left, l);
        right = Math.min(right, l + c.el.clientWidth);
      }
      if (c.y) {
        const t = r.top + c.el.clientTop;
        top = Math.max(top, t);
        bottom = Math.min(bottom, t + c.el.clientHeight);
      }
    }
    return right - left >= 1 && bottom - top >= 1 ? { top, right, bottom, left } : null;
  }

  /**
   * `position: fixed` is relative to the viewport unless an ancestor of the
   * mirror (html/body or the top-layer host) has a transform, filter,
   * containment… Measure once per style sync; if the mirror lands off target,
   * keep correcting every frame (such a containing block may scroll).
   */
  private correctContainingBlock(rect: DOMRect): void {
    if (!this.checkContainingBlock && this.cbDx === 0 && this.cbDy === 0) return;
    this.checkContainingBlock = false;
    const m = this.mirror.getBoundingClientRect();
    const dx = m.left - rect.left;
    const dy = m.top - rect.top;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
    this.cbDx += dx;
    this.cbDy += dy;
    this.mirrorStyle.set('left', px(rect.left - this.cbDx));
    this.mirrorStyle.set('top', px(rect.top - this.cbDy));
  }

  // ---- Style sync -------------------------------------------------------------

  private syncStyles(): void {
    this.needStyles = false;
    this.checkContainingBlock = true;
    const el = this.element;
    const cs = getComputedStyle(el);
    const s = this.mirrorStyle;

    const box: BoxModel = {
      borderTop: num(cs.borderTopWidth),
      borderRight: num(cs.borderRightWidth),
      borderBottom: num(cs.borderBottomWidth),
      borderLeft: num(cs.borderLeftWidth),
      paddingTop: num(cs.paddingTop),
      paddingRight: num(cs.paddingRight),
      paddingBottom: num(cs.paddingBottom),
      paddingLeft: num(cs.paddingLeft),
      rtl: cs.direction === 'rtl',
    };
    this.box = box;

    for (const p of TEXT_PROPS) s.set(p, cs.getPropertyValue(p));
    if (this.isTextarea) for (const p of WRAP_PROPS) s.set(p, cs.getPropertyValue(p));
    // The mirror is always border-box: same border widths (transparent) and
    // paddings make its content box match the field's whatever its sizing.
    s.set('border-top-width', px(box.borderTop));
    s.set('border-right-width', px(box.borderRight));
    s.set('border-bottom-width', px(box.borderBottom));
    s.set('border-left-width', px(box.borderLeft));
    s.set('padding-top', px(box.paddingTop));

    // Hyphenation and some line-breaking rules depend on the language.
    const lang = el.closest('[lang]')?.getAttribute('lang') ?? '';
    if (this.mirror.lang !== lang) this.mirror.lang = lang;

    this.analyzeAncestors(cs);
  }

  /**
   * One walk up the composed tree to find:
   * - the clipping ancestors (overflow ≠ visible / paint containment) on the
   *   field's containing-block chain, whose rects are re-read every frame;
   * - the top-layer host (modal dialog, popover, fullscreen), if any: the
   *   mirror must live inside it or the top layer would paint over it;
   * - the z-index to paint at: that of the outermost stacking context holding
   *   the field. The mirror then sits under page overlays (fixed headers,
   *   menus, modals) that cover the field, instead of on top of everything.
   *   Clamped at 0. Unknown stacking-context triggers make the level too high
   *   (over-drawing), never too low; only a false positive in
   *   createsStackingContext could bury the mirror, so that list holds only
   *   triggers verified in Chromium.
   */
  private analyzeAncestors(own: CSSStyleDeclaration): void {
    const el = this.element;
    const doc = el.ownerDocument;
    const chain: Element[] = [];
    const styles: CSSStyleDeclaration[] = [];
    let host: Element | null = null;
    let n = composedParent(el);
    while (n && n !== doc.body && n !== doc.documentElement) {
      chain.push(n);
      styles.push(getComputedStyle(n));
      if (isTopLayer(n)) {
        host = n;
        break;
      }
      n = composedParent(n);
    }

    // Clipping: an absolutely positioned field escapes overflow:hidden on
    // static ancestors; a fixed one escapes everything but transformed ones.
    const clippers: Clipper[] = [];
    let position = own.position;
    for (let i = 0; i < chain.length; i++) {
      const node = chain[i];
      const cs = styles[i];
      if (!node || !cs) continue;
      const isContainingBlock =
        position === 'fixed'
          ? createsFixedContainingBlock(cs)
          : position === 'absolute'
            ? isPositioned(cs.position) || createsFixedContainingBlock(cs)
            : true;
      if (!isContainingBlock) continue;
      position = cs.position;
      const axes = clipAxes(cs);
      if (axes) clippers.push({ el: node, ...axes });
    }

    // Paint level: z-index of the outermost stacking context (the top-layer
    // host itself excluded: the mirror is drawn inside it).
    const zCount = host ? chain.length - 1 : chain.length;
    const zStyles = [own, ...styles.slice(0, zCount)];
    const outerParent = host ?? doc.body ?? doc.documentElement;
    let level = 0;
    for (let i = 0; i < zStyles.length; i++) {
      const cs = zStyles[i];
      if (!cs) continue;
      const parentDisplay = (zStyles[i + 1] ?? getComputedStyle(outerParent)).display;
      const z = Number.parseInt(cs.zIndex, 10);
      if (Number.isFinite(z) && (isPositioned(cs.position) || /flex|grid/.test(parentDisplay))) {
        level = z;
      } else if (createsStackingContext(cs)) {
        level = 0;
      }
    }

    this.clippers = clippers;
    this.mirrorStyle.set('z-index', String(Math.max(0, level)));
    if (this.host !== host) {
      this.host = host;
      this.cbDx = 0;
      this.cbDy = 0;
    }
    this.mountMirror();
  }

  // ---- Clicks -----------------------------------------------------------------

  private hitTest(x: number, y: number): { match: DisplayMatch; rect: DOMRect } | null {
    let near: { match: DisplayMatch; rect: DOMRect } | null = null;
    for (const mark of this.marks) {
      const rects = mark.span.getClientRects();
      for (let i = 0; i < rects.length; i++) {
        const r = rects[i];
        if (!r || x < r.left || x > r.right) continue;
        if (y >= r.top && y <= r.bottom) return { match: mark.match, rect: r };
        if (!near && y > r.bottom && y <= r.bottom + CLICK_SLOP_BELOW_PX) near = { match: mark.match, rect: r };
      }
    }
    return near;
  }

  private hasFocus(): boolean {
    // Document or ShadowRoot (duck-typed: works across realms).
    const root = this.element.getRootNode() as Node & Partial<DocumentOrShadowRoot>;
    return root.activeElement === this.element;
  }
}

// ---- Helpers ------------------------------------------------------------------

function num(v: string): number {
  const n = Number.parseFloat(v);
  return Number.isFinite(n) ? n : 0;
}

/** px string snapped to Blink's 1/64 px layout unit (stable for diffing). */
function px(v: number): string {
  return `${Math.round(v * 64) / 64}px`;
}

function scrollbarSize(raw: number): number {
  return raw >= MIN_SCROLLBAR_PX ? Math.round(raw) : 0;
}

/** clip-path for the visible area, in the mirror's own (unscaled) box. */
function clipInset(rect: DOMRect, vis: Box, sx: number, sy: number, always: boolean): string {
  const t = (vis.top - rect.top) / sy;
  const r = (rect.right - vis.right) / sx;
  const b = (rect.bottom - vis.bottom) / sy;
  const l = (vis.left - rect.left) / sx;
  if (!always && t < 0.5 && r < 0.5 && b < 0.5 && l < 0.5) return 'none';
  return `inset(${px(t)} ${px(r)} ${px(b)} ${px(l)})`;
}

function isSortedByOffset(list: readonly DisplayMatch[]): boolean {
  for (let i = 1; i < list.length; i++) {
    const prev = list[i - 1];
    const cur = list[i];
    if (prev && cur && cur.offset < prev.offset) return false;
  }
  return true;
}

function sameLayout(a: readonly Run[], b: readonly Run[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (!x || !y) return false;
    if (x.start !== y.start || x.end !== y.end) return false;
    if (x.match.id !== y.match.id || x.match.severity !== y.match.severity) return false;
  }
  return true;
}

function safeCall(fn: () => void): void {
  try {
    fn();
  } catch (err) {
    // Surface the caller's bug without breaking our frame or other callbacks.
    if (typeof reportError === 'function') reportError(err);
    else console.error(err);
  }
}

/** Parent in the flat (rendering) tree: slot, light-DOM parent or shadow host. */
function composedParent(n: Element): Element | null {
  if (n.assignedSlot) return n.assignedSlot;
  if (n.parentElement) return n.parentElement;
  const p = n.parentNode;
  return p instanceof ShadowRoot ? p.host : null;
}

function isTopLayer(n: Element): boolean {
  if (n === n.ownerDocument.fullscreenElement) return true;
  for (const selector of [':modal', ':popover-open']) {
    try {
      if (n.matches(selector)) return true;
    } catch {
      // Selector unsupported by this engine.
    }
  }
  return false;
}

function isSet(v: string | undefined): boolean {
  return v !== undefined && v !== '' && v !== 'none';
}

function hasAny(value: string | undefined, words: readonly string[]): boolean {
  return value !== undefined && words.some(w => value.includes(w));
}

function isPositioned(position: string): boolean {
  return position !== '' && position !== 'static';
}

/**
 * Properties that make an element the containing block of fixed descendants
 * (all of them also create a stacking context). Every trigger here was checked
 * in Chromium; keep the list conservative.
 */
function createsFixedContainingBlock(cs: CSSStyleDeclaration): boolean {
  return (
    isSet(cs.transform) ||
    isSet(cs.perspective) ||
    isSet(cs.filter) ||
    isSet(cs.backdropFilter) ||
    hasAny(cs.contain, ['paint', 'layout', 'strict', 'content']) ||
    hasAny(cs.willChange, ['transform', 'perspective', 'filter'])
    // Not `container-type`: verified in Chromium that it does not create a
    // stacking context. A false positive here would bury the mirror under an
    // inner z-indexed panel; a miss only over-draws.
  );
}

/** Stacking contexts that do not come from a z-index (they paint at level 0). */
function createsStackingContext(cs: CSSStyleDeclaration): boolean {
  return (
    cs.position === 'fixed' ||
    cs.position === 'sticky' ||
    (cs.opacity !== '' && num(cs.opacity) < 1) ||
    createsFixedContainingBlock(cs) ||
    isSet(cs.clipPath) ||
    isSet(cs.maskImage) ||
    cs.isolation === 'isolate' ||
    (cs.mixBlendMode !== '' && cs.mixBlendMode !== 'normal') ||
    hasAny(cs.willChange, ['opacity', 'clip-path', 'mask', 'isolation', 'mix-blend-mode'])
  );
}

function clipAxes(cs: CSSStyleDeclaration): { x: boolean; y: boolean } | null {
  if (cs.display === 'inline' || cs.display === 'contents') return null;
  const paint = hasAny(cs.contain, ['paint', 'strict', 'content']) || cs.contentVisibility === 'auto';
  const x = paint || (cs.overflowX !== '' && cs.overflowX !== 'visible');
  const y = paint || (cs.overflowY !== '' && cs.overflowY !== 'visible');
  return x || y ? { x, y } : null;
}

/**
 * Handles <textarea> and <input> of type text/search (or no/unknown type,
 * which the browser reports as "text"). Email, URL, password, tel, number…
 * are not prose and are rejected here. Other eligibility checks (readonly,
 * size, opt-outs) are the caller's.
 */
export const textareaAdapterFactory: AdapterFactory = el => {
  if (el instanceof HTMLTextAreaElement) return new TextFieldAdapter(el);
  if (el instanceof HTMLInputElement && TEXT_INPUT_TYPES.has(el.type)) return new TextFieldAdapter(el);
  return null;
};
