import { describe, expect, it } from 'vitest';
import { deoverlap, ignoreKey, severityOf, shiftMatches, toDisplayMatches } from './matches';
import type { DisplayMatch, LtMatch } from './types';

function lt(offset: number, length: number, ruleId = 'R', cat = 'TYPOS'): LtMatch {
  return {
    message: 'm',
    replacements: [],
    offset,
    length,
    context: { text: '', offset: 0, length: 0 },
    sentence: '',
    rule: { id: ruleId, category: { id: cat, name: cat } },
  };
}

function dm(offset: number, length: number, cat = 'TYPOS'): DisplayMatch {
  return toDisplayMatches([lt(offset, length, 'R', cat)])[0]!;
}

describe('severityOf', () => {
  it('classifies spelling, grammar and style', () => {
    expect(severityOf(lt(0, 1, 'MORFOLOGIK_RULE_CA_ES', 'TYPOS'))).toBe('spelling');
    expect(severityOf(lt(0, 1, 'ES', 'DIACRITICS'))).toBe('grammar');
    expect(severityOf(lt(0, 1, 'X', 'STYLE'))).toBe('style');
    expect(severityOf(lt(0, 1, 'X', 'TYPOGRAPHY'))).toBe('style');
  });
});

describe('deoverlap', () => {
  it('sorts and drops overlapping matches', () => {
    const out = deoverlap([dm(10, 4), dm(0, 5), dm(3, 4), dm(20, 2)]);
    expect(out.map(m => m.offset)).toEqual([0, 10, 20]);
  });
  it('prefers spelling on the same offset', () => {
    const out = deoverlap([dm(0, 8, 'STYLE'), dm(0, 4, 'TYPOS')]);
    expect(out).toHaveLength(1);
    expect(out[0]!.severity).toBe('spelling');
  });
  it('drops zero-length matches', () => {
    expect(deoverlap([dm(0, 0)])).toEqual([]);
  });
});

describe('shiftMatches', () => {
  const old = 'Aixo es una prova';
  //           0123456789
  const aixo = dm(0, 4);
  const es = dm(5, 2);
  const prova = dm(12, 5);

  it('returns the same list if nothing changed', () => {
    const ms = [aixo, es];
    expect(shiftMatches(old, old, ms)).toBe(ms);
  });

  it('shifts matches after an insertion before them', () => {
    const next = 'Hola. Aixo es una prova';
    const out = shiftMatches(old, next, [aixo, es, prova]);
    expect(out.map(m => next.slice(m.offset, m.offset + m.length))).toEqual(['Aixo', 'es', 'prova']);
  });

  it('keeps ids stable when shifting', () => {
    const next = 'Hola. ' + old;
    const out = shiftMatches(old, next, [prova]);
    expect(out[0]!.id).toBe(prova.id);
  });

  it('drops the match being edited', () => {
    const next = 'Això es una prova';
    const out = shiftMatches(old, next, [aixo, es, prova]);
    expect(out.map(m => next.slice(m.offset, m.offset + m.length))).toEqual(['es', 'prova']);
  });

  it('drops a match when the user keeps typing at its end', () => {
    const next = 'Aixo es una provaa';
    const out = shiftMatches(old, next, [aixo, prova]);
    expect(out.map(m => next.slice(m.offset, m.offset + m.length))).toEqual(['Aixo']);
  });

  it('keeps a match when a space is typed right after it', () => {
    const next = 'Aixo es una prova ';
    const out = shiftMatches(old, next, [prova]);
    expect(out).toHaveLength(1);
  });

  it('handles deletions', () => {
    const next = 'Aixo una prova';
    const out = shiftMatches(old, next, [aixo, es, prova]);
    expect(out.map(m => next.slice(m.offset, m.offset + m.length))).toEqual(['Aixo', 'prova']);
  });
});

describe('ignoreKey', () => {
  it('uses rule id and the matched text, not the offset', () => {
    const a = lt(0, 4, 'R1');
    const b = lt(7, 4, 'R1');
    expect(ignoreKey(a, 'Aixo · Aixo')).toBe('R1|Aixo');
    expect(ignoreKey(b, 'Aixo · Aixo')).toBe('R1|Aixo');
  });
});
