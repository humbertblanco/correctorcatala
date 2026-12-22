import type { Page } from '@playwright/test';
import { test, expect } from './harness';
import type { StubServer } from './stub-server';
import { allHighlighted, coloredPixels, highlightTexts, underlineStrip, wordBox } from './helpers';

/*
 * TinyMCE-style editor: an iframe whose srcdoc document has
 * <body contenteditable>. The frame has its own document (and its own
 * CSS.highlights registry); the content script must reach it either by
 * running in all frames (match_about_blank / match_origin_as_fallback) or by
 * hooking same-origin frame documents from the top frame.
 */

let n = 0;

/** Retry focus + type until the frame's text reaches the stub (frame scripts attach on their own schedule). */
async function typeInFrame(page: Page, server: StubServer): Promise<string> {
  const body = page.frameLocator('#ifr').locator('body');
  let text = '';
  await expect(async () => {
    text = `aixo es una prova ${++n}`;
    await body.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type(text);
    await server.waitForCheck(r => (r.text ?? '').includes(text), { timeout: 3_000 });
  }, 'iframe (srcdoc) editor text never reached the stub').toPass({ timeout: 15_000, intervals: [250] });
  return text;
}

test('iframe srcdoc contenteditable: typing sends a request', async ({ openFixture, server }) => {
  const page = await openFixture();
  await typeInFrame(page, server);
});

test('iframe srcdoc contenteditable: underline is painted inside the frame', async ({ openFixture, server }) => {
  const page = await openFixture();
  await typeInFrame(page, server);

  const frame = page.frames().find(f => f !== page.mainFrame() && f.parentFrame() === page.mainFrame());
  expect(frame, 'iframe present').toBeTruthy();
  await expect.poll(async () => allHighlighted(await highlightTexts(frame!)), { message: '"aixo" in the frame registry' }).toContain('aixo');
  const box = await wordBox(page.frameLocator('#ifr').locator('body'), 'aixo', 0, page.locator('#ifr'));
  await expect.poll(() => coloredPixels(page, underlineStrip(box)), { message: '"aixo" underline painted in frame' }).toBeGreaterThan(0);
});
