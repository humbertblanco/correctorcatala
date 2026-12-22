/**
 * Self-checks for the LanguageTool stub. No browser, no extension: these run
 * even when the extension does not build.
 */
import { test, expect } from '@playwright/test';
import { StubServer, computeMatches, type StubCheckResponse } from './stub-server';

let stub: StubServer;

test.beforeEach(async () => {
  stub = await StubServer.start();
});

test.afterEach(async () => {
  await stub.close();
});

function form(params: Record<string, string>): URLSearchParams {
  return new URLSearchParams(params);
}

async function check(params: Record<string, string>): Promise<{ status: number; headers: Headers; body: StubCheckResponse }> {
  const res = await fetch(`${stub.url}/v2/check`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form(params),
  });
  const raw = await res.text();
  return { status: res.status, headers: res.headers, body: (res.ok ? JSON.parse(raw) : raw) as StubCheckResponse };
}

function slices(text: string, body: StubCheckResponse): string[] {
  return body.matches.map(m => text.slice(m.offset, m.offset + m.length));
}

test('flags aixo / es una / molt molt with exact offsets', async () => {
  const text = 'aixo es una prova';
  const { status, body } = await check({ text, language: 'ca-ES' });
  expect(status).toBe(200);
  expect(body.matches.map(m => [m.offset, m.length, m.rule.id, m.rule.category.id])).toEqual([
    [0, 4, 'MORFOLOGIK_RULE_CA_ES', 'TYPOS'],
    [5, 2, 'ES', 'DIACRITICS'],
  ]);
  expect(body.matches[0]!.replacements[0]!.value).toBe('això');
  expect(body.matches[1]!.replacements[0]!.value).toBe('és');
  expect(body.matches[0]!.context).toEqual({ text, offset: 0, length: 4 });
  expect(body.software.name).toBe('LanguageTool');
  expect(body.language).toMatchObject({ code: 'ca-ES', name: 'Catalan', detectedLanguage: { code: 'ca-ES' } });
});

test('offsets are UTF-16 code units (accents, emoji, newlines)', async () => {
  const text = '😀 Què és? Ok,\naixo.\n\nÉs molt molt bo; Aixo es una cosa.';
  const { body } = await check({ text, language: 'ca-ES-valencia' });
  // "😀" is 2 code units; "è"/"É" are 1.
  expect(body.matches[0]!.offset).toBe(15);
  expect(slices(text, body)).toEqual(['aixo', 'molt molt', 'Aixo', 'es']);
  expect(body.matches.map(m => m.rule.category.id)).toEqual(['TYPOS', 'STYLE', 'TYPOS', 'DIACRITICS']);
  expect(body.matches[2]!.replacements[0]!.value).toBe('Això');
  expect(body.language).toMatchObject({ code: 'ca-ES-valencia', name: 'Catalan (Valencian)' });
});

test('word boundaries are Unicode-aware: no false positives', () => {
  expect(computeMatches('aixopluc això àaixo aixoà esclar una es unaltra és una ésmolt molt')).toEqual([]);
  expect(computeMatches('l’aixo').map(m => m.offset)).toEqual([2]);
});

test('auto language: echoes a Catalan preferred variant or ca-ES', async () => {
  let r = await check({ text: 'hola', language: 'auto' });
  expect(r.body.language.code).toBe('ca-ES');
  r = await check({ text: 'hola', language: 'auto', preferredVariants: 'es-ES,ca-ES-balear' });
  expect(r.body.language.code).toBe('ca-ES-balear');
});

test('records requests and counts "Holacom" as a regression', async () => {
  await check({ text: 'Holacom estàs', language: 'ca-ES', level: 'picky' });
  await check({ text: 'Hola\ncom estàs', language: 'es' });
  expect(stub.checks().map(r => [r.text, r.language, r.params.level])).toEqual([
    ['Holacom estàs', 'ca-ES', 'picky'],
    ['Hola\ncom estàs', 'es', undefined],
  ]);
  expect(stub.regressions.map(r => r.seq)).toEqual([1]);
});

test('missing language → 400 like LanguageTool', async () => {
  const r = await check({ text: 'aixo' });
  expect(r.status).toBe(400);
});

test('failNext: 429 with Retry-After and CORS headers, then recovers', async () => {
  stub.failNext(2);
  const a = await check({ text: 'aixo', language: 'ca-ES' });
  const b = await check({ text: 'aixo', language: 'ca-ES' });
  const c = await check({ text: 'aixo', language: 'ca-ES' });
  expect([a.status, b.status, c.status]).toEqual([429, 429, 200]);
  expect(a.headers.get('retry-after')).toBe('1');
  expect(a.headers.get('access-control-allow-origin')).toBe('*');
  expect(a.headers.get('access-control-expose-headers')).toContain('Retry-After');
  expect(stub.countStatus(429)).toBe(2);
  expect(stub.answeredChecks).toBe(1);

  stub.failNext(1, { retryAfter: null });
  const d = await check({ text: 'aixo', language: 'ca-ES' });
  expect(d.status).toBe(429);
  expect(d.headers.get('retry-after')).toBeNull();
});

test('setDelay and hold/release', async () => {
  stub.setDelay(300);
  const t0 = Date.now();
  await check({ text: 'aixo', language: 'ca-ES' });
  expect(Date.now() - t0).toBeGreaterThanOrEqual(290);
  stub.setDelay(0);

  stub.hold();
  let done = false;
  const p = check({ text: 'aixo', language: 'ca-ES' }).then(r => {
    done = true;
    return r;
  });
  await expect.poll(() => stub.heldCount).toBe(1);
  expect(done).toBe(false);
  stub.release();
  expect((await p).status).toBe(200);
});

test('waitForCheck resolves on past or future requests, respects since', async () => {
  await check({ text: 'primer', language: 'ca-ES' });
  await expect(stub.waitForCheck(r => r.text === 'primer')).resolves.toMatchObject({ seq: 1 });
  const mark = stub.mark();
  const later = stub.waitForCheck(r => r.text === 'primer', { since: mark, timeout: 2_000 });
  await check({ text: 'primer', language: 'ca-ES' });
  await expect(later).resolves.toMatchObject({ seq: 2 });
  await expect(stub.waitForCheck(r => r.text === 'mai', { timeout: 100 })).rejects.toThrow(/no matching/);
});

test('annotated `data` parameter: offsets in original (markup) coordinates', async () => {
  const data = JSON.stringify({ annotation: [{ markup: '<p>' }, { text: 'Bon dia, aixo' }, { markup: '</p>', interpretAs: '\n\n' }] });
  const { body } = await check({ data, language: 'ca-ES' });
  expect(body.matches.map(m => [m.offset, m.length])).toEqual([[12, 4]]);
  expect(stub.checks()[0]!.text).toBe('Bon dia, aixo\n\n');
});

test('GET /v2/languages, fixtures, path traversal, CORS preflight', async () => {
  const langs = (await (await fetch(`${stub.url}/v2/languages`)).json()) as { longCode: string }[];
  expect(langs.map(l => l.longCode)).toEqual(expect.arrayContaining(['ca-ES', 'ca-ES-valencia', 'ca-ES-balear', 'es', 'en-US']));

  const page = await fetch(stub.fixtureUrl('editors.html'));
  expect(page.status).toBe(200);
  expect(page.headers.get('content-type')).toContain('text/html');
  expect(await page.text()).toContain('id="ta"');

  expect((await fetch(`${stub.url}/fixtures/..%2Fstub-server.ts`)).status).toBe(404);

  const pre = await fetch(`${stub.url}/v2/check`, {
    method: 'OPTIONS',
    headers: { Origin: 'chrome-extension://abc', 'Access-Control-Request-Method': 'POST' },
  });
  expect(pre.status).toBe(204);
  expect(pre.headers.get('access-control-allow-origin')).toBe('*');
});
