import { test, expect } from './harness';
import { markTexts } from './helpers';

/*
 * lib/checker.ts splits the text into lines ("units"), caches each one and
 * only sends the units that changed. If the implementation is ever changed
 * to always send the whole text, mark this test.fixme and decide.
 */
const P1 = 'Primer paràgraf: el corrector ha de revisar aquest text sense trobar-hi cap error.';
const P2 = 'Segon paràgraf: aquí tampoc no hi ha res a corregir, tot és correcte.';
const P3 = 'Tercer paràgraf amb aixo';

test('editing only the last paragraph sends only that paragraph', async ({ openFixture, server }) => {
  const page = await openFixture();
  const ta = page.locator('#ta');

  await ta.fill(`${P1}\n\n${P2}\n\n${P3}`);
  // First pass: everything is new, all three paragraphs get checked.
  await expect.poll(() => server.checkTexts().join('\n')).toContain(P1);
  await expect.poll(() => server.checkTexts().join('\n')).toContain(P2);
  await expect.poll(() => markTexts(ta)).toContain('aixo');

  const mark = server.mark();
  await ta.evaluate(el => {
    const t = el as HTMLTextAreaElement;
    t.focus();
    t.setSelectionRange(t.value.length, t.value.length);
  });
  await page.keyboard.type(' i més');

  const req = await server.waitForCheck(r => (r.text ?? '').includes('amb aixo i més'), { since: mark });
  expect(req.text).not.toContain('Primer paràgraf');
  expect(req.text).not.toContain('Segon paràgraf');
  for (const t of server.checkTexts(mark)) {
    expect(t, 'no request after the edit re-sends an unchanged paragraph').not.toMatch(/Primer paràgraf|Segon paràgraf/);
  }
  // The re-based underline still lands on "aixo" in the full text.
  await expect.poll(() => markTexts(ta)).toContain('aixo');
});
