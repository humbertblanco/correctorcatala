// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { isStillEligible, resolveEditable } from './index';

function input(attrs: Record<string, string>): HTMLInputElement {
  const el = document.createElement('input');
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  document.body.append(el);
  return el;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('resolveEditable / isStillEligible', () => {
  it('accepts plain text inputs and textareas', () => {
    expect(resolveEditable(input({ type: 'text', name: 'comentari' }))).not.toBeNull();
    const ta = document.createElement('textarea');
    document.body.append(ta);
    expect(resolveEditable(ta)).toBe(ta);
  });

  it('never accepts a password field, even after "show password" flips it to text', () => {
    const pw = input({ type: 'password', name: 'x1' });
    expect(resolveEditable(pw)).toBeNull();
    pw.setAttribute('type', 'text');
    expect(resolveEditable(pw)).toBeNull();
    expect(isStillEligible(pw)).toBe(false);
  });

  it('drops a field that becomes a password field after attaching', () => {
    const el = input({ type: 'text', name: 'x2' });
    expect(resolveEditable(el)).toBe(el);
    el.setAttribute('type', 'password');
    expect(isStillEligible(el)).toBe(false);
  });

  it.each(['contrasenya', 'contraseña', 'clau', 'pin', 'codi', 'usuari', 'correu', 'telefon', 'mobil'])(
    'excludes inputs named like credentials or identifiers: %s',
    name => {
      expect(resolveEditable(input({ type: 'text', name }))).toBeNull();
    },
  );

  it('drops a field that gains spellcheck=false or is disconnected', () => {
    const el = input({ type: 'text', name: 'x3' });
    expect(isStillEligible(el)).toBe(true);
    el.setAttribute('spellcheck', 'false');
    expect(isStillEligible(el)).toBe(false);
    el.removeAttribute('spellcheck');
    el.remove();
    expect(isStillEligible(el)).toBe(false);
  });
});
