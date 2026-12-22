import { test, expect, waitForContentScript } from './harness';
import { mirrorMarks } from './helpers';

test.use({ settings: { disabledDomains: ['127.0.0.1'] } });

test('disabled domain: no request and no underline', async ({ openFixture, server, context }) => {
  const page = await openFixture({ gate: false });
  await page.locator('#ta').click();
  await page.keyboard.type('aixo es una prova marcadesactivat');
  await page.locator('#ce').click();
  await page.keyboard.type(' aixo marcadesactivat2');

  // Sentinel on another origin served by the same stub (*.localhost resolves
  // to loopback): when its text arrives, anything from the disabled page
  // would have arrived too.
  const other = await context.newPage();
  await other.goto(server.fixtureUrl('editors.html', 'sentinel.localhost'));
  await waitForContentScript(other, server);

  expect(server.checkTexts().filter(t => t.includes('marcadesactivat')), 'disabled domain sent text').toEqual([]);
  expect(await mirrorMarks(page.locator('#ta'))).toEqual([]);
  expect(await page.locator('[data-cc]').count(), 'extension UI injected on a disabled domain').toBe(0);
});
