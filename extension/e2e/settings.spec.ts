import { test, expect } from './harness';

/*
 * Settings that change what is sent to the server, plus the options page's
 * "test server" round-trip (GET /v2/languages through the background).
 */

test.describe('pinned variant + picky', () => {
  test.use({ settings: { variant: 'ca-ES-valencia', picky: true } });

  test('request uses the pinned variant and level=picky', async ({ openFixture, server }) => {
    const page = await openFixture();
    await page.locator('#ta').click();
    await page.keyboard.type('Bon dia, aixo es una prova valenciana.');
    const req = await server.waitForCheck(r => (r.text ?? '').includes('prova valenciana'));
    expect(req.language).toBe('ca-ES-valencia');
    expect(req.params.level).toBe('picky');
  });
});

test('options page "test server" round-trip hits GET /v2/languages on the configured server', async ({ context, extensionId, server }) => {
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  const result = await options.evaluate(
    url => chrome.runtime.sendMessage({ type: 'test:server', serverUrl: url }),
    server.url,
  );
  expect(server.requests.some(r => r.kind === 'languages' && r.method === 'GET')).toBe(true);
  expect(result).toMatchObject({ type: 'test:server:result', ok: true });
  expect((result as { languages?: string[] }).languages).toEqual(expect.arrayContaining(['ca-ES', 'ca-ES-valencia']));
});
