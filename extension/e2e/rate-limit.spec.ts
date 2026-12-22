import { test, expect } from './harness';
import { markTexts } from './helpers';

const TEXT = 'aixo es una prova';

/*
 * Two 429s with Retry-After: 1 → underlines within ~5 s, no typing.
 * lib/check-service.ts honours Retry-After when present and only falls back
 * to exponential backoff without it (see the next test).
 */
test('429 with Retry-After: 1 (twice) → client retries by itself, underlines appear', async ({ openFixture, server }) => {
  const page = await openFixture();
  const ta = page.locator('#ta');
  server.failNext(2, { status: 429, retryAfter: '1' });

  await ta.click();
  await page.keyboard.type(TEXT);
  const typedAt = Date.now();

  // No further input from here on: the retry must come from the extension.
  await expect
    .poll(() => markTexts(ta), { timeout: 6_000, message: 'underlines after two 429s (≤ ~5 s)' })
    .toEqual(expect.arrayContaining(['aixo', 'es']));
  const elapsed = Date.now() - typedAt;

  expect(server.countStatus(429), 'both armed 429s were consumed').toBe(2);
  const attempts = server.checks().filter(r => (r.text ?? '').includes(TEXT));
  expect(attempts.length, 'at least 2 rejected + 1 successful attempt').toBeGreaterThanOrEqual(3);
  // Retry-After was honoured: the retries were not fired back-to-back.
  for (let i = 1; i < attempts.length; i++) {
    if (attempts[i - 1]!.status === 429) {
      expect(attempts[i]!.time - attempts[i - 1]!.time, 'gap after a 429 ≥ Retry-After').toBeGreaterThanOrEqual(900);
    }
  }
  test.info().annotations.push({ type: 'timing', description: `underlines ${elapsed} ms after typing` });
});

test('429 without Retry-After (e.g. LanguageTool itself or an older proxy) → client still recovers', async ({ openFixture, server }) => {
  test.setTimeout(45_000);
  const page = await openFixture();
  const ta = page.locator('#ta');
  server.failNext(1, { status: 429, retryAfter: null });

  await ta.click();
  await page.keyboard.type(TEXT);

  await expect
    .poll(() => markTexts(ta), { timeout: 20_000, message: 'underlines after a bare 429 (default backoff)' })
    .toEqual(expect.arrayContaining(['aixo', 'es']));
  expect(server.countStatus(429)).toBe(1);
});
