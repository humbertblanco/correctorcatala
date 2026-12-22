import { test, expect } from './harness';
import { markTexts } from './helpers';

/**
 * Chat boxes often go read-only while a message is being sent and come back
 * without a new focus event. The extension detaches from an ineligible field;
 * it must attach again as soon as the user types into it.
 */
test('field made read-only and re-enabled without refocus is checked again', async ({ openFixture, server }) => {
  const page = await openFixture();
  const ta = page.locator('#ta');
  await ta.click();
  await page.keyboard.type('Primer missatge de prova');
  await server.waitForCheck(r => (r.text ?? '').includes('Primer missatge'));

  // "Send": read-only, cleared by script, then editable again. Focus stays.
  await ta.evaluate(el => {
    const t = el as HTMLTextAreaElement;
    t.readOnly = true;
    t.value = '';
    t.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForTimeout(700); // poll + frame: the adapter notices and detaches
  await ta.evaluate(el => {
    (el as HTMLTextAreaElement).readOnly = false;
  });

  await page.keyboard.type('segon missatge, aixo es una prova');
  await server.waitForCheck(r => (r.text ?? '').includes('segon missatge, aixo es una prova'));
  await expect.poll(() => markTexts(ta)).toEqual(expect.arrayContaining(['aixo']));
});
