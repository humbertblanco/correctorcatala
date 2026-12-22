import { describe, expect, it } from 'vitest';
import { buildBatches, distribute, filterMatches, mergeUnits, splitUnits, UNIT_SEPARATOR } from './checker';
import type { LtMatch } from './types';

function m(offset: number, length: number, ruleId = 'R'): LtMatch {
  return {
    message: '',
    replacements: [],
    offset,
    length,
    context: { text: '', offset: 0, length: 0 },
    sentence: '',
    rule: { id: ruleId, category: { id: 'TYPOS', name: '' } },
  };
}

describe('splitUnits', () => {
  it('splits lines and keeps offsets, skipping blank lines', () => {
    const text = 'Hola\n\n  \ncom estàs\nfi';
    const units = splitUnits(text);
    expect(units).toEqual([
      { start: 0, text: 'Hola' },
      { start: 9, text: 'com estàs' },
      { start: 19, text: 'fi' },
    ]);
    for (const u of units) expect(text.slice(u.start, u.start + u.text.length)).toBe(u.text);
  });
  it('handles a single line without newline', () => {
    expect(splitUnits('una línia')).toEqual([{ start: 0, text: 'una línia' }]);
  });
  it('returns nothing for whitespace', () => {
    expect(splitUnits('  \n\t\n')).toEqual([]);
  });
});

describe('buildBatches / distribute / mergeUnits', () => {
  const text = 'aixo es\nuna prova\naltre aixo';
  const units = splitUnits(text);

  it('packs units with a paragraph separator', () => {
    const [b] = buildBatches(units);
    expect(b!.text).toBe(['aixo es', 'una prova', 'altre aixo'].join(UNIT_SEPARATOR));
    expect(b!.starts).toEqual([0, 9, 20]);
  });

  it('splits into several batches over the size limit', () => {
    const batches = buildBatches(units, 12);
    expect(batches.map(b => b.units.length)).toEqual([1, 1, 1]);
  });

  it('round-trips match offsets to the original text', () => {
    const [b] = buildBatches(units);
    // "aixo" in unit 0 and unit 2 inside the batch text
    const first = b!.text.indexOf('aixo');
    const last = b!.text.lastIndexOf('aixo');
    const per = distribute(b!, [m(first, 4), m(last, 4)]);
    expect(per.map(p => p.length)).toEqual([1, 0, 1]);
    const merged = mergeUnits(units, per);
    expect(merged.map(x => text.slice(x.offset, x.offset + x.length))).toEqual(['aixo', 'aixo']);
  });

  it('drops matches that straddle a separator', () => {
    const [b] = buildBatches(units);
    const per = distribute(b!, [m(5, 6)]);
    expect(per.flat()).toEqual([]);
  });
});

describe('filterMatches', () => {
  const text = 'Damos en el Blanco aixo';
  it('removes dictionary words case-insensitively and disabled rules', () => {
    const out = filterMatches([m(0, 5), m(19, 4, 'OFF'), m(12, 6)], text, ['damos'], ['OFF']);
    expect(out.map(x => text.slice(x.offset, x.offset + x.length))).toEqual(['Blanco']);
  });
});
