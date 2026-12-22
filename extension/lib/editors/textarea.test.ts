// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DisplayMatch, Severity } from '../types';
import type { EditorAdapter } from './types';
import { textareaAdapterFactory } from './textarea';

// happy-dom has no layout (every rect is 0×0), so the mirror is never placed
// on screen here: these tests cover what it renders, the text plumbing and
// cleanup. Alignment has to be checked in a real browser.

let seq = 0;
function match(offset: number, length: number, severity: Severity = 'spelling'): DisplayMatch {
  return {
    id: `t${++seq}`,
    severity,
    message: 'msg',
    replacements: [],
    offset,
    length,
    context: { text: '', offset: 0, length: 0 },
    sentence: '',
    rule: { id: 'RULE', category: { id: 'TYPOS', name: 'Typos' } },
  };
}

const adapters: EditorAdapter[] = [];

function field<K extends 'textarea' | 'input'>(tag: K, value: string, type?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (type !== undefined) el.setAttribute('type', type);
  el.value = value;
  document.body.append(el);
  return el;
}

function attach(el: HTMLElement): EditorAdapter {
  const adapter = textareaAdapterFactory(el);
  if (!adapter) throw new Error('adapter expected');
  adapters.push(adapter);
  return adapter;
}

const nextFrame = (): Promise<void> => new Promise(resolve => requestAnimationFrame(() => resolve()));
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

function mirror(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-cc="mirror"]');
}

function marks(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[data-cc="mirror"] [data-cc-id]')];
}

afterEach(() => {
  for (const a of adapters.splice(0)) a.destroy();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('textareaAdapterFactory', () => {
  it('accepts textareas and text-like inputs', () => {
    expect(textareaAdapterFactory(field('textarea', ''))).not.toBeNull();
    expect(textareaAdapterFactory(field('input', ''))).not.toBeNull();
    expect(textareaAdapterFactory(field('input', '', 'text'))).not.toBeNull();
    expect(textareaAdapterFactory(field('input', '', 'search'))).not.toBeNull();
  });

  it('rejects non-prose inputs and other elements', () => {
    for (const type of ['email', 'url', 'password', 'tel', 'number', 'checkbox']) {
      expect(textareaAdapterFactory(field('input', '', type)), type).toBeNull();
    }
    expect(textareaAdapterFactory(document.createElement('div'))).toBeNull();
  });
});

describe('rendering', () => {
  it('draws one mark per match, identified by match id, without touching the field', async () => {
    const ta = field('textarea', 'Hola mon, aixo es una prova');
    const a = attach(ta);
    const m1 = match(5, 3, 'spelling');
    const m2 = match(10, 4, 'grammar');
    a.setMatches([m1, m2]);
    await nextFrame();

    const root = mirror();
    expect(root).not.toBeNull();
    expect(root?.getAttribute('aria-hidden')).toBe('true');
    expect(root?.textContent).toBe(ta.value);
    const spans = marks();
    expect(spans.map(s => s.getAttribute('data-cc-id'))).toEqual([m1.id, m2.id]);
    expect(spans.map(s => s.textContent)).toEqual(['mon', 'aixo']);
    expect(spans.map(s => s.getAttribute('data-severity'))).toEqual(['spelling', 'grammar']);
    expect(spans[0]?.style.getPropertyValue('text-decoration-style')).toBe('wavy');
    expect(ta.value).toBe('Hola mon, aixo es una prova');
    expect(ta.childNodes.length).toBe(0);
    expect(ta.parentElement).toBe(document.body);
  });

  it('skips out-of-range, empty and overlapping matches', async () => {
    const ta = field('textarea', 'abcdefghij');
    const a = attach(ta);
    const ok1 = match(0, 4);
    const overlap = match(2, 4);
    const ok2 = match(6, 2);
    const empty = match(8, 0);
    const outOfRange = match(8, 5);
    const negative = match(-1, 2);
    a.setMatches([negative, ok1, overlap, ok2, empty, outOfRange]);
    await nextFrame();

    expect(marks().map(s => s.getAttribute('data-cc-id'))).toEqual([ok1.id, ok2.id]);
    // No duplicated text: the mirror shows the value exactly once.
    expect(mirror()?.textContent).toBe('abcdefghij');
  });

  it('sorts unsorted matches instead of dropping them', async () => {
    const ta = field('textarea', 'one two three');
    const a = attach(ta);
    const late = match(8, 5);
    const early = match(0, 3);
    a.setMatches([late, early]);
    await nextFrame();
    expect(marks().map(s => s.textContent)).toEqual(['one', 'three']);
  });

  it('keeps a trailing newline as an extra line', async () => {
    const ta = field('textarea', 'mal escrit\n');
    const a = attach(ta);
    a.setMatches([match(0, 3)]);
    await nextFrame();
    expect(mirror()?.textContent).toBe('mal escrit\n\u200b');
  });

  it('does not add the newline filler to inputs', async () => {
    const input = field('input', 'mal escrit');
    const a = attach(input);
    a.setMatches([match(0, 3)]);
    await nextFrame();
    expect(mirror()?.textContent).toBe('mal escrit');
  });

  it('follows the text when it changes before the caller re-sends matches', async () => {
    const ta = field('textarea', 'Hola mon bonic');
    const a = attach(ta);
    const m = match(5, 3);
    a.setMatches([m]);
    await nextFrame();

    ta.value = 'Ei, Hola mon bonic';
    ta.dispatchEvent(new Event('input'));
    await nextFrame();

    expect(mirror()?.textContent).toBe('Ei, Hola mon bonic');
    const spans = marks();
    expect(spans.map(s => s.textContent)).toEqual(['mon']);
    expect(spans[0]?.getAttribute('data-cc-id')).toBe(m.id);
  });

  it('drops a match whose word was edited', async () => {
    const ta = field('textarea', 'Hola mon bonic');
    const a = attach(ta);
    a.setMatches([match(5, 3)]);
    await nextFrame();

    ta.value = 'Hola mons bonic';
    ta.dispatchEvent(new Event('input'));
    await nextFrame();

    expect(marks()).toHaveLength(0);
  });

  it('does not rebuild the DOM when the same matches are re-sent', async () => {
    const ta = field('textarea', 'Hola mon');
    const a = attach(ta);
    const m = match(5, 3);
    a.setMatches([m]);
    await nextFrame();
    const before = marks()[0];

    a.setMatches([{ ...m }]);
    await nextFrame();
    expect(marks()[0]).toBe(before);
  });

  it('clears the marks when matches are emptied', async () => {
    const ta = field('textarea', 'Hola mon');
    const a = attach(ta);
    a.setMatches([match(5, 3)]);
    await nextFrame();
    a.setMatches([]);
    await nextFrame();
    expect(marks()).toHaveLength(0);
    expect(mirror()?.style.getPropertyValue('display')).toBe('none');
  });
});

describe('onTextChange', () => {
  it('coalesces a burst of input events into one call', async () => {
    const ta = field('textarea', '');
    const a = attach(ta);
    const cb = vi.fn();
    a.onTextChange(cb);
    for (const v of ['a', 'ab', 'abc']) {
      ta.value = v;
      ta.dispatchEvent(new Event('input'));
    }
    await sleep(80);
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('unsubscribes', async () => {
    const ta = field('textarea', '');
    const a = attach(ta);
    const cb = vi.fn();
    const off = a.onTextChange(cb);
    off();
    ta.value = 'x';
    ta.dispatchEvent(new Event('input'));
    await sleep(80);
    expect(cb).not.toHaveBeenCalled();
  });

  it('notices programmatic value changes that fire no event', async () => {
    const ta = field('textarea', 'text');
    const a = attach(ta);
    const cb = vi.fn();
    a.onTextChange(cb);
    ta.value = '';
    await sleep(650);
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('keeps calling the other callbacks if one throws', async () => {
    const ta = field('textarea', '');
    const a = attach(ta);
    const reported = vi.fn();
    vi.stubGlobal('reportError', reported);
    const good = vi.fn();
    a.onTextChange(() => {
      throw new Error('boom');
    });
    a.onTextChange(good);
    ta.value = 'x';
    ta.dispatchEvent(new Event('input'));
    await sleep(80);
    expect(good).toHaveBeenCalledTimes(1);
    expect(reported).toHaveBeenCalledTimes(1);
  });
});

describe('applyReplacement', () => {
  type Exec = (command: string, showUi?: boolean, value?: string) => boolean;
  function stubExecCommand(impl: Exec): ReturnType<typeof vi.fn> {
    const fn = vi.fn(impl);
    Object.defineProperty(document, 'execCommand', { value: fn, configurable: true, writable: true });
    return fn;
  }
  afterEach(() => {
    Reflect.deleteProperty(document, 'execCommand');
  });

  function eventsOf(el: HTMLElement): string[] {
    const seen: string[] = [];
    el.addEventListener('input', () => seen.push('input'));
    el.addEventListener('change', () => seen.push('change'));
    return seen;
  }

  it('goes through execCommand insertText when it works', () => {
    const ta = field('textarea', 'Hola mon bonic');
    const a = attach(ta);
    const exec = stubExecCommand((command, _ui, value) => {
      if (command !== 'insertText' || value === undefined) return false;
      ta.setRangeText(value, ta.selectionStart ?? 0, ta.selectionEnd ?? 0, 'end');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    });
    const seen = eventsOf(ta);

    expect(a.applyReplacement(5, 3, 'món')).toBe(true);
    expect(exec).toHaveBeenCalledWith('insertText', false, 'món');
    expect(ta.value).toBe('Hola món bonic');
    expect(seen).toEqual(['input']);
    expect([ta.selectionStart, ta.selectionEnd]).toEqual([8, 8]);
  });

  it('deletes with execCommand delete for an empty replacement', () => {
    const ta = field('textarea', 'Hola  mon');
    const a = attach(ta);
    const exec = stubExecCommand(command => {
      if (command !== 'delete') return false;
      ta.setRangeText('', ta.selectionStart ?? 0, ta.selectionEnd ?? 0, 'end');
      return true;
    });
    expect(a.applyReplacement(4, 1, '')).toBe(true);
    expect(exec).toHaveBeenCalledWith('delete', false);
    expect(ta.value).toBe('Hola mon');
  });

  it('falls back to the native setter when execCommand fails', () => {
    const ta = field('textarea', 'Hola mon bonic');
    const a = attach(ta);
    stubExecCommand(() => false);
    const seen = eventsOf(ta);

    expect(a.applyReplacement(5, 3, 'món')).toBe(true);
    expect(ta.value).toBe('Hola món bonic');
    expect(seen).toEqual(['input', 'change']);
    expect([ta.selectionStart, ta.selectionEnd]).toEqual([8, 8]);
  });

  it('falls back when execCommand claims success but changes nothing', () => {
    const input = field('input', 'Hola mon');
    const a = attach(input);
    stubExecCommand(() => true);
    expect(a.applyReplacement(5, 3, 'món')).toBe(true);
    expect(input.value).toBe('Hola món');
  });

  it('works without execCommand at all', () => {
    const ta = field('textarea', 'Hola mon');
    const a = attach(ta);
    expect(a.applyReplacement(0, 4, 'Adeu')).toBe(true);
    expect(ta.value).toBe('Adeu mon');
  });

  it('refuses out-of-range edits and read-only fields', () => {
    const ta = field('textarea', 'Hola');
    const a = attach(ta);
    expect(a.applyReplacement(3, 5, 'x')).toBe(false);
    expect(a.applyReplacement(-1, 1, 'x')).toBe(false);
    expect(ta.value).toBe('Hola');

    ta.readOnly = true;
    expect(a.applyReplacement(0, 1, 'h')).toBe(false);
    expect(ta.value).toBe('Hola');
  });
});

describe('destroy', () => {
  it('removes the mirror and stops callbacks; is idempotent', async () => {
    const ta = field('textarea', 'Hola mon');
    const a = attach(ta);
    const cb = vi.fn();
    a.onTextChange(cb);
    a.setMatches([match(5, 3)]);
    await nextFrame();
    expect(mirror()).not.toBeNull();

    a.destroy();
    a.destroy();
    expect(mirror()).toBeNull();

    ta.value = 'Hola';
    ta.dispatchEvent(new Event('input'));
    a.setMatches([match(0, 1)]);
    await sleep(80);
    expect(cb).not.toHaveBeenCalled();
    expect(mirror()).toBeNull();
    expect(a.applyReplacement(0, 1, 'h')).toBe(false);
  });
});
