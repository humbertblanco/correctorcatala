import { test, expect } from './harness';
import {
  card,
  center,
  coloredPixels,
  highlightTexts,
  replacementButtons,
  underlineStrip,
  wordBox,
} from './helpers';

/**
 * #ce is `<div>Hola</div><div>com estàs, aixo es una prova</div>`. The text
 * sent must keep the line break between the two blocks.
 *
 * The literal "Hola\ncom estàs" from the original brief is relaxed to
 * /Hola\n+com estàs/: lib/checker.ts sends each line as its own unit and
 * joins units with "\n\n". What must never happen is gluing ("Holacom" —
 * also enforced for every test by the harness).
 */
test('contenteditable with <div> lines: line break kept, underline, card replaces in place', async ({ openFixture, server }) => {
  const page = await openFixture();
  const ce = page.locator('#ce');

  // Only focus (no typing): typing would rewrite the very structure under test.
  const prova = await wordBox(ce, 'prova');
  await page.mouse.click(prova.x + prova.width + 2, prova.y + prova.height / 2);
  const req = await server.waitForCheck(r => (r.text ?? '').includes('com estàs'));

  const texts = server.checkTexts();
  expect(texts.filter(t => t.includes('Holacom')), 'lines glued together').toEqual([]);
  expect(req.text, '"com estàs" starts a line in the request').toMatch(/(^|\n)com estàs, aixo es una prova/);
  for (const t of texts.filter(t => t.includes('Hola'))) {
    expect(t, '"Hola" is followed by a line break').toMatch(/Hola(\n|$)/);
  }
  expect(texts.some(t => /Hola\n+com estàs/.test(t)), 'both lines sent, separated by line break(s)').toBe(true);

  // Underline: registered in the spelling highlight and actually painted.
  await expect.poll(async () => (await highlightTexts(page))['cc-spelling'] ?? []).toContain('aixo');
  expect((await highlightTexts(page))['cc-grammar'] ?? [], 'diacritic "es" in cc-grammar').toContain('es');
  const aixo = await wordBox(ce, 'aixo');
  await expect.poll(() => coloredPixels(page, underlineStrip(aixo)), { message: '"aixo" underline painted' }).toBeGreaterThan(0);

  const c = center(aixo);
  await page.mouse.click(c.x, c.y);
  await expect(card(page)).toBeVisible();
  await expect(replacementButtons(page).first()).toHaveText('això');
  await replacementButtons(page).first().click();

  await expect(ce.locator(':scope > div')).toHaveText(['Hola', 'com estàs, això es una prova']);
  // Same two block children, nothing inserted between or around them.
  expect(await ce.evaluate(el => Array.from(el.childNodes).map(n => n.nodeName))).toEqual(['DIV', 'DIV']);

  await ce.focus();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(ce.locator(':scope > div')).toHaveText(['Hola', 'com estàs, aixo es una prova']);
});
