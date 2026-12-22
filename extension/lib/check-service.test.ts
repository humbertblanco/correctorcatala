import { describe, expect, it, vi } from 'vitest';
import { HttpError, type CheckParams } from './api';
import { CheckFailure, CheckService } from './check-service';
import type { LtMatch, LtResponse } from './types';

/** Fake LT: flags every "aixo" in the posted text. */
function fakeLt(calls: CheckParams[]) {
  return vi.fn(async (p: CheckParams): Promise<LtResponse> => {
    calls.push(p);
    const matches: LtMatch[] = [];
    let i = p.text.indexOf('aixo');
    while (i >= 0) {
      matches.push({
        message: 'Això',
        replacements: [{ value: 'això' }],
        offset: i,
        length: 4,
        context: { text: '', offset: 0, length: 0 },
        sentence: '',
        rule: { id: 'MORFOLOGIK_RULE_CA_ES', category: { id: 'TYPOS', name: '' } },
      });
      i = p.text.indexOf('aixo', i + 1);
    }
    return {
      language: { name: 'x', code: p.language === 'auto' ? 'ca-ES' : p.language },
      matches,
      software: { name: 'LT', version: '6.7' },
    };
  });
}

const base = { serverUrl: 'https://x.test', language: 'ca-ES' as const, picky: false };

describe('CheckService', () => {
  it('maps matches back to the full text', async () => {
    const calls: CheckParams[] = [];
    const svc = new CheckService(fakeLt(calls));
    const text = 'Hola aixo\nRes\nI aixo també';
    const out = await svc.run({ ...base, text });
    expect(out.matches.map(m => text.slice(m.offset, m.offset + m.length))).toEqual(['aixo', 'aixo']);
    expect(calls).toHaveLength(1);
  });

  it('only sends changed paragraphs on the next check', async () => {
    const calls: CheckParams[] = [];
    const svc = new CheckService(fakeLt(calls));
    await svc.run({ ...base, text: 'Primer paràgraf llarg\nSegon paràgraf amb aixo' });
    const text2 = 'Primer paràgraf llarg\nSegon paràgraf amb aixo\nUn tercer aixo';
    const out = await svc.run({ ...base, text: text2 });
    expect(calls).toHaveLength(2);
    expect(calls[1]!.text).toBe('Un tercer aixo');
    expect(out.matches.map(m => text2.slice(m.offset, m.offset + m.length))).toEqual(['aixo', 'aixo']);
    expect(svc.stats.cacheHits).toBe(2);
  });

  it('shares in-flight requests for the same paragraph', async () => {
    const calls: CheckParams[] = [];
    const svc = new CheckService(fakeLt(calls));
    const [a, b] = await Promise.all([svc.run({ ...base, text: 'aixo' }), svc.run({ ...base, text: 'aixo' })]);
    expect(calls).toHaveLength(1);
    expect(a.matches).toHaveLength(1);
    expect(b.matches).toHaveLength(1);
  });

  it('keys the cache by language and level', async () => {
    const calls: CheckParams[] = [];
    const svc = new CheckService(fakeLt(calls));
    await svc.run({ ...base, text: 'aixo' });
    await svc.run({ ...base, text: 'aixo', language: 'ca-ES-valencia' });
    await svc.run({ ...base, text: 'aixo', picky: true });
    expect(calls).toHaveLength(3);
    expect(calls[2]!.picky).toBe(true);
  });

  it('sends the whole text for auto and reports the detected language', async () => {
    const calls: CheckParams[] = [];
    const svc = new CheckService(fakeLt(calls));
    const out = await svc.run({ ...base, language: 'auto', preferredVariants: 'ca-ES,en-US', text: 'a\nb aixo' });
    expect(calls[0]!.text).toBe('a\nb aixo');
    expect(calls[0]!.preferredVariants).toBe('ca-ES,en-US');
    expect(out.language).toBe('ca-ES');
    const again = await svc.run({ ...base, language: 'auto', preferredVariants: 'ca-ES,en-US', text: 'a\nb aixo' });
    expect(calls).toHaveLength(1);
    expect(again.language).toBe('ca-ES');
  });

  it('backs off globally on 503 + Retry-After (overloaded server)', async () => {
    let now = 1_000;
    const fail = vi.fn(async () => {
      throw new HttpError(503, 30_000);
    });
    const svc = new CheckService(fail, () => now);
    await expect(svc.run({ ...base, text: 'aixo' })).rejects.toMatchObject({ reason: 'server', retryAfterMs: 30_000 });
    now += 10_000;
    await expect(svc.run({ ...base, text: 'altre' })).rejects.toBeInstanceOf(CheckFailure);
    expect(fail).toHaveBeenCalledTimes(1);
  });

  it('cools down after a 429 and honours Retry-After', async () => {
    let now = 1_000;
    const fail = vi.fn(async () => {
      throw new HttpError(429, 7_000);
    });
    const svc = new CheckService(fail, () => now);
    await expect(svc.run({ ...base, text: 'aixo' })).rejects.toMatchObject({ reason: 'rate-limit', retryAfterMs: 7_000 });
    // During the cool-down no request is attempted.
    now += 3_000;
    await expect(svc.run({ ...base, text: 'altre' })).rejects.toBeInstanceOf(CheckFailure);
    expect(fail).toHaveBeenCalledTimes(1);
    expect(svc.stats.rateLimitedUntil).toBe(8_000);
  });

  it('does not cache failures', async () => {
    let shouldFail = true;
    const calls: CheckParams[] = [];
    const ok = fakeLt(calls);
    const svc = new CheckService(async p => {
      if (shouldFail) throw new HttpError(503);
      return ok(p);
    });
    await expect(svc.run({ ...base, text: 'aixo' })).rejects.toMatchObject({ reason: 'server' });
    shouldFail = false;
    const out = await svc.run({ ...base, text: 'aixo' });
    expect(out.matches).toHaveLength(1);
  });
});
