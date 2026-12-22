import { test, expect } from './harness';
import { coloredPixels, expectedTextBox, findWord, markTexts, mirrorMarks, underlineStrip, type Box } from './helpers';

/*
 * #ta-scroll sits in #scroller (overflow:auto) with its first line scrolled
 * above the scroller's visible area. Underlines must follow the textarea when
 * the container scrolls and must be clipped to what is actually visible —
 * never painted over the content above the scroller.
 */
const VALUE = 'aixo a la primera línia\nsegona línia\ntercera línia amb aixo';
const PX = 3;

test('scrolled container: underlines clipped to the visible part and follow container scroll', async ({ openFixture, server }) => {
  const page = await openFixture();
  const ta = page.locator('#ta-scroll');
  const scroller = page.locator('#scroller');

  await ta.evaluate((el, value) => {
    const t = el as HTMLTextAreaElement;
    t.focus({ preventScroll: true });
    t.value = value;
    t.setSelectionRange(value.length, value.length);
  }, VALUE);
  await page.keyboard.type(' bé');
  await scroller.evaluate(el => {
    el.scrollTop = 170; // first line of the textarea hidden above
  });
  const full = `${VALUE} bé`;
  await server.waitForCheck(r => (r.text ?? '').includes('tercera línia amb aixo bé'));
  await expect.poll(async () => (await markTexts(ta)).filter(t => t === 'aixo').length).toBe(2);

  const view = await scroller.evaluate(el => {
    const r = el.getBoundingClientRect();
    return { x: r.left + el.clientLeft, y: r.top + el.clientTop, width: el.clientWidth, height: el.clientHeight };
  });

  // Line 3 "aixo": visible, aligned, painted.
  const exp3 = await expectedTextBox(ta, findWord(full, 'aixo', 1), 4);
  expect(exp3.lineTop).toBeGreaterThanOrEqual(view.y);
  await expect
    .poll(async () => {
      const m = (await mirrorMarks(ta)).filter(x => x.text === 'aixo')[1];
      if (!m) return 'missing';
      const onLine = m.top >= exp3.lineTop - 2 && m.bottom <= exp3.lineTop + exp3.lineHeight + 2;
      return Math.abs(m.left - exp3.left) <= PX && onLine ? 'aligned' : `span ${m.left},${m.top} vs text ${exp3.left},${exp3.lineTop}`;
    })
    .toBe('aligned');
  const box3: Box = { x: exp3.left, y: exp3.lineTop, width: exp3.width, height: exp3.lineHeight };
  expect(await coloredPixels(page, underlineStrip(box3)), 'visible underline painted').toBeGreaterThan(0);

  // Line 1 "aixo": scrolled out above the container → nothing painted there.
  const exp1 = await expectedTextBox(ta, findWord(full, 'aixo', 0), 4);
  expect(exp1.lineTop + exp1.lineHeight, 'fixture: line 1 is above the visible area').toBeLessThanOrEqual(view.y + 1);
  // Strictly outside the scroller's padding box (its border included); the
  // last rows of a wavy underline may legitimately reach into the visible area.
  const box1: Box = { x: exp1.left - 2, y: exp1.lineTop - 4, width: exp1.width + 4, height: view.y - (exp1.lineTop - 4) };
  expect(await coloredPixels(page, box1), 'underline painted outside the scroll container').toBe(0);

  // Scroll the container so line 1 shows: its underline follows and paints.
  await scroller.evaluate(el => {
    el.scrollTop = 134;
  });
  await expect
    .poll(async () => {
      const exp = await expectedTextBox(ta, 0, 4);
      const m = (await mirrorMarks(ta)).filter(x => x.text === 'aixo')[0];
      if (!m) return 'missing';
      const onLine = m.top >= exp.lineTop - 2 && m.bottom <= exp.lineTop + exp.lineHeight + 2;
      return Math.abs(m.left - exp.left) <= PX && onLine ? 'aligned' : `span ${m.left},${m.top} vs text ${exp.left},${exp.lineTop}`;
    }, { message: 'line-1 underline follows container scroll' })
    .toBe('aligned');
  const exp1b = await expectedTextBox(ta, 0, 4);
  await expect
    .poll(() => coloredPixels(page, underlineStrip({ x: exp1b.left, y: exp1b.lineTop, width: exp1b.width, height: exp1b.lineHeight })))
    .toBeGreaterThan(0);
});
