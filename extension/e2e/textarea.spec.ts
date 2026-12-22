import { test, expect } from './harness';
import {
  card,
  center,
  coloredPixels,
  expectedTextBox,
  findWord,
  markBox,
  markTexts,
  mirrorMarks,
  replacementButtons,
  underlineStrip,
  type Mark,
} from './helpers';

const TEXT = 'aixo es una prova';
const PX = 3; // position tolerance (sub-pixel kerning, rounding)

test('textarea: underlines land on the words, card replaces, Ctrl/Cmd+Z undoes', async ({ openFixture, server }) => {
  const page = await openFixture();
  const ta = page.locator('#ta');

  await ta.click();
  await page.keyboard.type(TEXT);
  await server.waitForCheck(r => (r.text ?? '').includes(TEXT));

  await expect.poll(() => markTexts(ta), { message: 'mirror spans for "aixo" and "es"' }).toEqual(
    expect.arrayContaining(['aixo', 'es']),
  );
  const marks = await mirrorMarks(ta);
  const taBox = (await ta.boundingBox())!;

  for (const word of ['aixo', 'es']) {
    const m = marks.find(x => x.text === word) as Mark;
    const exp = await expectedTextBox(ta, findWord(TEXT, word), word.length);
    expect(m.visible, `"${word}" span visible`).toBe(true);
    // Inside the textarea and on its first line.
    expect(m.left).toBeGreaterThanOrEqual(taBox.x);
    expect(m.right).toBeLessThanOrEqual(taBox.x + taBox.width);
    expect(m.top).toBeGreaterThanOrEqual(exp.lineTop - 2);
    expect(m.bottom).toBeLessThanOrEqual(exp.lineTop + exp.lineHeight + 2);
    // Horizontally on the glyphs (border + padding + measured prefix).
    expect(Math.abs(m.left - exp.left), `"${word}" x: span ${m.left} vs text ${exp.left}`).toBeLessThanOrEqual(PX);
    expect(Math.abs(m.width - exp.width), `"${word}" width: span ${m.width} vs text ${exp.width}`).toBeLessThanOrEqual(PX);
    // Actually painted (a coloured underline under the word).
    expect(await coloredPixels(page, underlineStrip(markBox(m))), `"${word}" underline painted`).toBeGreaterThan(0);
  }

  const aixo = marks.find(x => x.text === 'aixo')!;
  const c = center(markBox(aixo));
  await page.mouse.click(c.x, c.y);
  await expect(card(page)).toBeVisible();
  await expect(replacementButtons(page).first()).toHaveText('això');
  await replacementButtons(page).first().click();
  await expect(ta).toHaveValue('això es una prova');
  await expect(card(page)).toBeHidden();

  // The replacement went through the editing pipeline: one undo step restores it.
  await ta.focus();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(ta).toHaveValue(TEXT);
});

test('textarea: underline follows the textarea when the page scrolls', async ({ openFixture, server }) => {
  const page = await openFixture();
  const ta = page.locator('#ta');
  await ta.click();
  await page.keyboard.type(TEXT);
  await server.waitForCheck(r => (r.text ?? '').includes(TEXT));
  await expect.poll(() => markTexts(ta)).toContain('aixo');

  // Make the page scrollable, scroll it, and check the span moved with the field.
  await page.evaluate(() => {
    document.body.style.paddingBottom = '1200px';
    window.scrollBy(0, 37);
  });
  await expect
    .poll(
      async () => {
        const m = (await mirrorMarks(ta)).find(x => x.text === 'aixo');
        const exp = await expectedTextBox(ta, 0, 4);
        if (!m) return 'no span';
        const onLine = m.top >= exp.lineTop - 2 && m.bottom <= exp.lineTop + exp.lineHeight + 2;
        return Math.abs(m.left - exp.left) <= PX && onLine ? 'aligned' : `span at ${m.left},${m.top}; text at ${exp.left},${exp.lineTop}`;
      },
      { message: '"aixo" span re-aligned after page scroll' },
    )
    .toBe('aligned');
});
