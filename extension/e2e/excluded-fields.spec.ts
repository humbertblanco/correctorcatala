import { test, expect, waitForContentScript } from './harness';
import { mirrorMarks } from './helpers';

/**
 * Fields that must never be read: credentials, one-time codes, card numbers,
 * e-mail/url/tel/number inputs and anything opting out with
 * spellcheck="false" or data-gramm="false".
 */
const EXCLUDED: [selector: string, why: string][] = [
  ['#email', 'type=email'],
  ['#pwd', 'type=password'],
  ['#url', 'type=url'],
  ['#tel', 'type=tel'],
  ['#num', 'type=number'],
  ['#otp', 'autocomplete=one-time-code'],
  ['#ccnum', 'autocomplete=cc-number'],
  ['#user', 'autocomplete=username'],
  ['#curpwd', 'autocomplete=current-password'],
  ['#newpwd', 'autocomplete=new-password'],
  ['#nospell', 'spellcheck=false'],
  ['#nogramm', 'data-gramm=false'],
];

test('excluded fields never send their text', async ({ openFixture, server }) => {
  const page = await openFixture();
  const markers: string[] = [];

  for (const [sel] of EXCLUDED) {
    const marker = `marca${sel.slice(1)}`;
    markers.push(marker);
    await page.locator(sel).click();
    await page.keyboard.type(`aixo es una prova ${marker} 123`);
  }

  // Sentinel: by the time text typed afterwards reaches the stub, anything
  // typed above would have been sent too (same debounce, same queue).
  await waitForContentScript(page, server);

  const leaked = server.checkTexts().filter(t => markers.some(m => t.includes(m)));
  expect(leaked, 'text from an excluded field was sent').toEqual([]);

  for (const [sel, why] of EXCLUDED) {
    expect(await mirrorMarks(page.locator(sel)), `underlines drawn on ${why}`).toEqual([]);
  }
});
