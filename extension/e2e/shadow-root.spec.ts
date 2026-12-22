import { test, expect } from './harness';
import { allHighlighted, coloredPixels, highlightTexts, underlineStrip, wordBox } from './helpers';

const TEXT = 'aixo es una prova';

/*
 * <cc-shadow-editor> hosts `<div class="ed" contenteditable>` in an OPEN
 * shadow root. focusin is retargeted to the host at document level, so the
 * content script must look at composedPath(). And a ::highlight() rule in the
 * document does not reach a shadow tree: painting needs a rule inside it.
 */

test('shadow-root contenteditable: typing sends a request', async ({ openFixture, server }) => {
  const page = await openFixture();
  await page.locator('cc-shadow-editor .ed').click();
  await page.keyboard.type(TEXT);
  await server.waitForCheck(r => (r.text ?? '').includes(TEXT));
});

test('shadow-root contenteditable: underline is registered and painted inside the shadow tree', async ({ openFixture, server }) => {
  const page = await openFixture();
  const ed = page.locator('cc-shadow-editor .ed');
  await ed.click();
  await page.keyboard.type(TEXT);
  await server.waitForCheck(r => (r.text ?? '').includes(TEXT));

  await expect.poll(async () => allHighlighted(await highlightTexts(page)), { message: '"aixo" in a cc-* highlight' }).toContain('aixo');
  const aixo = await wordBox(ed, 'aixo');
  await expect.poll(() => coloredPixels(page, underlineStrip(aixo)), { message: '"aixo" underline painted in shadow tree' }).toBeGreaterThan(0);
});
