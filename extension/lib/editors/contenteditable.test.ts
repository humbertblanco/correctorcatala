// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DisplayMatch, Severity } from '../types';
import type { EditorAdapter } from './types';

vi.mock('./flatten', async importOriginal => {
  const mod = await importOriginal<typeof import('./flatten')>();
  return { ...mod, flatten: vi.fn(mod.flatten) };
});

import { flatten } from './flatten';
import { contentEditableAdapterFactory, findEditingHost } from './contenteditable';

// ---- Highlight API stub (happy-dom has none) --------------------------------

class FakeHighlight extends Set<AbstractRange> {
  priority = 0;
  type = 'highlight';
  constructor(...ranges: AbstractRange[]) {
    super(ranges);
  }
}

let highlights: Map<string, FakeHighlight>;
// happy-dom's global CSS is a getter returning a fresh object: replace it whole.
const originalCss = Object.getOwnPropertyDescriptor(globalThis, 'CSS');

function installHighlightApi(): void {
  highlights = new Map();
  Object.defineProperty(globalThis, 'Highlight', { value: FakeHighlight, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'CSS', { value: { highlights }, configurable: true, writable: true });
}

function removeHighlightApi(): void {
  delete (globalThis as { Highlight?: unknown }).Highlight;
  if (originalCss) Object.defineProperty(globalThis, 'CSS', originalCss);
}

// ---- helpers ----------------------------------------------------------------

const live: EditorAdapter[] = [];

function host(html: string, parent: Node = document.body): HTMLElement {
  const el = document.createElement('div');
  el.setAttribute('contenteditable', 'true');
  el.innerHTML = html;
  parent.appendChild(el);
  return el;
}

function adapterFor(el: HTMLElement): EditorAdapter {
  const a = contentEditableAdapterFactory(el);
  if (!a) throw new Error('factory returned null');
  live.push(a);
  return a;
}

function dm(offset: number, length: number, severity: Severity = 'spelling'): DisplayMatch {
  return {
    id: `m${offset}-${length}`,
    severity,
    offset,
    length,
    message: 'msg',
    replacements: [],
    context: { text: '', offset: 0, length: 0 },
    sentence: '',
    rule: { id: 'RULE', category: { id: 'TYPOS', name: 'Typos' } },
  };
}

const rangeTexts = (name: string): string[] => [...(highlights.get(name) ?? [])].map(r => String(r));

const ownStyles = (root: ParentNode = document.head): number => root.querySelectorAll('style[data-cc="highlight"]').length;

beforeEach(() => {
  installHighlightApi();
  vi.mocked(flatten).mockClear();
});

afterEach(() => {
  for (const a of live.splice(0)) a.destroy();
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (document as { execCommand?: unknown }).execCommand;
  document.body.innerHTML = '';
  removeHighlightApi();
});

// ---- tests --------------------------------------------------------------------

describe('factory', () => {
  it('returns null without the Highlight API', () => {
    removeHighlightApi();
    expect(contentEditableAdapterFactory(host('x'))).toBeNull();
  });

  it('only accepts editable elements', () => {
    const plain = document.createElement('div');
    document.body.appendChild(plain);
    expect(contentEditableAdapterFactory(plain)).toBeNull();
    const off = host('x');
    off.setAttribute('contenteditable', 'false');
    expect(contentEditableAdapterFactory(off)).toBeNull();
    expect(contentEditableAdapterFactory(document.createElement('textarea'))).toBeNull();
  });

  it('findEditingHost returns the outermost host and respects read-only islands', () => {
    const outer = host('<div contenteditable="true"><p><b id="t">x</b></p></div><span contenteditable="false"><i id="ro">y</i></span>');
    expect(findEditingHost(outer.querySelector('#t')!)).toBe(outer);
    expect(findEditingHost(outer.querySelector('#ro')!)).toBeNull();
    expect(findEditingHost(document.body)).toBeNull();
  });
});

describe('text', () => {
  it('does not glue lines together', () => {
    const a = adapterFor(host('<div>Hola</div><div>com estàs</div>'));
    expect(a.getText()).toBe('Hola\ncom estàs');
  });

  it('caches the flatten result until the DOM changes', () => {
    const el = host('<p>Bon dia</p>');
    const a = adapterFor(el);
    a.getText();
    a.getText();
    a.getText();
    expect(flatten).toHaveBeenCalledTimes(1);
    el.querySelector('p')!.firstChild!.textContent = 'Bona nit';
    // Pending mutation records are drained synchronously: no stale text.
    expect(a.getText()).toBe('Bona nit');
    expect(flatten).toHaveBeenCalledTimes(2);
  });
});

describe('shared highlight registry', () => {
  it('keeps the underlines of several adapters and buckets them by severity', () => {
    const a = adapterFor(host('Holaa món'));
    const b = adapterFor(host('<p>Bon dia</p><p>adeu siaa</p>'));
    a.setMatches([dm(0, 5), dm(6, 3, 'style')]);
    b.setMatches([dm(13, 4, 'spelling'), dm(0, 3, 'grammar')]);

    expect(rangeTexts('cc-spelling').sort()).toEqual(['Holaa', 'siaa']);
    expect(rangeTexts('cc-grammar')).toEqual(['Bon']);
    expect(rangeTexts('cc-style')).toEqual(['món']);
    expect(highlights.get('cc-spelling')!.priority).toBeGreaterThan(highlights.get('cc-style')!.priority);

    // Updating one adapter must not wipe the other one's ranges.
    a.setMatches([]);
    expect(rangeTexts('cc-spelling')).toEqual(['siaa']);

    b.destroy();
    expect(rangeTexts('cc-spelling')).toEqual([]);
    a.destroy();
    expect(highlights.has('cc-spelling')).toBe(false);
    expect(highlights.has('cc-grammar')).toBe(false);
  });

  it('ignores out-of-range matches silently', () => {
    const a = adapterFor(host('curt'));
    a.setMatches([dm(2, 10), dm(-1, 2), dm(0, 0), dm(0, 4)]);
    expect(rangeTexts('cc-spelling')).toEqual(['curt']);
  });

  it('re-registers its highlights if someone else replaced them', () => {
    const a = adapterFor(host('Holaa'));
    a.setMatches([dm(0, 5)]);
    highlights.set('cc-spelling', new FakeHighlight());
    a.setMatches([dm(0, 4)]);
    expect(rangeTexts('cc-spelling')).toEqual(['Hola']);
  });

  it('does not delete a highlight registered by another copy of the script', () => {
    const a = adapterFor(host('Holaa'));
    a.setMatches([dm(0, 5)]);
    const foreign = new FakeHighlight();
    highlights.set('cc-spelling', foreign);
    a.destroy();
    expect(highlights.get('cc-spelling')).toBe(foreign);
  });
});

describe('styles', () => {
  it('injects one stylesheet in <head> and removes it with the last adapter', () => {
    const a = adapterFor(host('a'));
    const b = adapterFor(host('b'));
    expect(ownStyles()).toBe(1);
    const css = document.head.querySelector('style[data-cc="highlight"]')!.textContent ?? '';
    expect(css).toContain('::highlight(cc-spelling)');
    expect(css).toContain('wavy');
    a.destroy();
    expect(ownStyles()).toBe(1);
    b.destroy();
    expect(ownStyles()).toBe(0);
  });

  it('also injects into the ShadowRoot of an editor living in shadow DOM', () => {
    const shadowHost = document.createElement('div');
    document.body.appendChild(shadowHost);
    const root = shadowHost.attachShadow({ mode: 'open' });
    const el = host('Holaa', root);
    const a = adapterFor(el);
    expect(ownStyles(root)).toBe(1);
    expect(ownStyles()).toBe(1);
    // The style sits next to the editor, never inside it.
    expect(el.querySelector('style')).toBeNull();
    a.destroy();
    expect(ownStyles(root)).toBe(0);
  });
});

describe('change notification', () => {
  it('fires onTextChange once per burst, within 80 ms', async () => {
    vi.useFakeTimers();
    const el = host('<p>Hola</p>');
    const a = adapterFor(el);
    const cb = vi.fn();
    a.onTextChange(cb);
    const text = el.querySelector('p')!.firstChild as Text;
    text.data = 'Hola ';
    text.data = 'Hola m';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    text.data = 'Hola mó';
    await vi.advanceTimersByTimeAsync(79);
    expect(cb).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(cb).toHaveBeenCalledTimes(1);
    expect(a.getText()).toBe('Hola mó');
  });

  it('ignores mutations of our own [data-cc] nodes', async () => {
    vi.useFakeTimers();
    const el = host('<p>Hola</p>');
    const a = adapterFor(el);
    const cb = vi.fn();
    a.onTextChange(cb);
    const mine = document.createElement('span');
    mine.setAttribute('data-cc', 'probe');
    el.appendChild(mine);
    mine.textContent = 'x';
    await vi.advanceTimersByTimeAsync(200);
    expect(cb).not.toHaveBeenCalled();
    expect(a.getText()).toBe('Hola');
  });

  it('re-derives ranges after a re-render that keeps the text', async () => {
    vi.useFakeTimers();
    const el = host('<p>Holaa món</p>');
    const a = adapterFor(el);
    a.setMatches([dm(0, 5)]);
    // A framework replaces every node with an identical copy.
    el.innerHTML = '<p>Holaa món</p>';
    await vi.advanceTimersByTimeAsync(100);
    const [range] = [...highlights.get('cc-spelling')!] as Range[];
    expect(range!.startContainer.isConnected).toBe(true);
    expect(String(range)).toBe('Holaa');
  });

  it('keeps live ranges instead of applying stale offsets to changed text', async () => {
    vi.useFakeTimers();
    const el = host('<p>Holaa</p><p>món</p>');
    const a = adapterFor(el);
    a.setMatches([dm(6, 3)]);
    (el.querySelector('p')!.firstChild as Text).data = 'XXHolaa';
    await vi.advanceTimersByTimeAsync(100);
    expect(rangeTexts('cc-spelling')).toEqual(['món']);
    // When the content script supplies shifted offsets, they are used.
    a.setMatches([dm(8, 3)]);
    expect(rangeTexts('cc-spelling')).toEqual(['món']);
  });

  it('destroy() stops notifications and is idempotent', async () => {
    vi.useFakeTimers();
    const el = host('<p>Hola</p>');
    const a = adapterFor(el);
    const cb = vi.fn();
    a.onTextChange(cb);
    a.destroy();
    a.destroy();
    el.querySelector('p')!.textContent = 'Adéu';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(200);
    expect(cb).not.toHaveBeenCalled();
  });
});

describe('click hit-testing', () => {
  function stubRects(map: Record<string, DOMRect[]>): void {
    vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function (this: Range) {
      return (map[this.toString()] ?? []) as unknown as DOMRectList;
    });
  }

  it('reports the clicked match with the rect under the pointer', () => {
    const el = host('Holaa <b>bonn</b> dia');
    const a = adapterFor(el);
    const first = dm(0, 5);
    const second = dm(6, 4, 'grammar');
    a.setMatches([first, second]);
    const lineTwo = new DOMRect(0, 20, 30, 18);
    stubRects({ Holaa: [new DOMRect(0, 0, 50, 18)], bonn: [new DOMRect(60, 0, 40, 18), lineTwo] });
    const cb = vi.fn();
    a.onMatchClick(cb);

    el.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 10, clientY: 25 }));
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb.mock.calls[0]![0]).toBe(second);
    expect(cb.mock.calls[0]![1]).toBe(lineTwo);

    el.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 10, clientY: 5 }));
    expect(cb.mock.calls[1]![0]).toBe(first);

    // Outside every rect: nothing.
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 300, clientY: 5 }));
    expect(cb).toHaveBeenCalledTimes(2);
  });

  it('does not prevent the default caret placement', () => {
    const el = host('Holaa');
    const a = adapterFor(el);
    a.setMatches([dm(0, 5)]);
    stubRects({ Holaa: [new DOMRect(0, 0, 50, 18)] });
    a.onMatchClick(() => {});
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 10, clientY: 5 });
    el.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
  });
});

describe('applyReplacement', () => {
  function stubExecCommand(impl: (cmd: string, value: string) => boolean): ReturnType<typeof vi.fn> {
    const fn = vi.fn((cmd: string, _ui?: boolean, value?: string) => impl(cmd, value ?? ''));
    Object.defineProperty(document, 'execCommand', { value: fn, configurable: true, writable: true });
    return fn;
  }

  /** Minimal native insertText: replace the current selection. */
  function nativeInsert(value: string): boolean {
    const sel = window.getSelection()!;
    const r = sel.getRangeAt(0);
    r.deleteContents();
    if (value) r.insertNode(document.createTextNode(value));
    return true;
  }

  it('falls back to a DOM edit + input event when execCommand is missing', () => {
    const el = host('Holaa <b>món</b>');
    const a = adapterFor(el);
    const onInput = vi.fn((e: Event) => (e as InputEvent).inputType);
    el.addEventListener('input', onInput);
    expect(a.applyReplacement(0, 5, 'Hola')).toBe(true);
    expect(a.getText()).toBe('Hola món');
    expect(onInput).toHaveBeenCalledTimes(1);
    expect(onInput.mock.results[0]!.value).toBe('insertReplacementText');
  });

  it('uses execCommand("insertText") on the exact range and does not double-apply', () => {
    const el = host('<p>Ho<b>laa</b> món</p>');
    const a = adapterFor(el);
    const exec = stubExecCommand((cmd, value) => cmd === 'insertText' && nativeInsert(value));
    expect(a.applyReplacement(0, 5, 'Hola')).toBe(true);
    expect(exec).toHaveBeenCalledWith('insertText', false, 'Hola');
    expect(a.getText()).toBe('Hola món');
  });

  it('uses the delete command for empty replacements', () => {
    const el = host('<p>el el gat</p>');
    const a = adapterFor(el);
    const exec = stubExecCommand(cmd => cmd === 'delete' && nativeInsert(''));
    expect(a.applyReplacement(0, 3, '')).toBe(true);
    expect(exec).toHaveBeenCalledWith('delete', false);
    expect(a.getText()).toBe('el gat');
  });

  it('falls back once when execCommand reports success but changes nothing', () => {
    const el = host('<p>Holaa món</p>');
    const a = adapterFor(el);
    stubExecCommand(() => true);
    expect(a.applyReplacement(0, 5, 'Hola')).toBe(true);
    expect(a.getText()).toBe('Hola món');
  });

  it('leaves the edit to the editor when it cancels beforeinput', () => {
    const el = host('<p>Holaa món</p>');
    const a = adapterFor(el);
    el.addEventListener('beforeinput', e => e.preventDefault());
    stubExecCommand(() => {
      el.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText' }));
      return true;
    });
    expect(a.applyReplacement(0, 5, 'Hola')).toBe(true);
    // The framework owns the edit now: we must not have mutated the DOM.
    expect(a.getText()).toBe('Holaa món');
  });

  it('trims virtual newlines at the edges and refuses edits across blocks', () => {
    const el = host('<div>Hola</div><div>com estàs</div>');
    const a = adapterFor(el);
    expect(a.applyReplacement(4, 4, '\nCom')).toBe(true);
    expect(a.getText()).toBe('Hola\nCom estàs');
    expect(a.applyReplacement(0, 8, 'Hola Com')).toBe(false);
    expect(a.applyReplacement(50, 1, 'x')).toBe(false);
    expect(a.getText()).toBe('Hola\nCom estàs');
  });

  it('refuses to edit inside a contenteditable="false" island', () => {
    const el = host('Hola <span contenteditable="false">@Joann</span> bon dia');
    const a = adapterFor(el);
    expect(a.getText()).toBe('Hola @Joann bon dia');
    expect(a.applyReplacement(5, 6, '@Joan')).toBe(false);
    expect(a.applyReplacement(12, 3, 'Bon')).toBe(true);
    expect(a.getText()).toBe('Hola @Joann Bon dia');
  });
});
