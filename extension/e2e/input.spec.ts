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
} from './helpers';

const TEXT = 'aixo es una prova';
const PX = 3;

test('input[type=text]: single-line underlines inside the field, card replaces, undo', async ({ openFixture, server }) => {
  const page = await openFixture();
  const inp = page.locator('#inp');

  await inp.click();
  await page.keyboard.type(TEXT);
  await server.waitForCheck(r => (r.text ?? '').includes(TEXT));
  await expect.poll(() => markTexts(inp)).toEqual(expect.arrayContaining(['aixo', 'es']));

  const marks = await mirrorMarks(inp);
  const box = (await inp.boundingBox())!;
  for (const word of ['aixo', 'es']) {
    const m = marks.find(x => x.text === word)!;
    const exp = await expectedTextBox(inp, findWord(TEXT, word), word.length);
    expect(m.visible).toBe(true);
    // Vertically inside the input, centred on its single line.
    expect(m.top).toBeGreaterThanOrEqual(box.y);
    expect(m.bottom).toBeLessThanOrEqual(box.y + box.height);
    expect(Math.abs((m.top + m.bottom) / 2 - exp.contentCenterY), `"${word}" vertical centre`).toBeLessThanOrEqual(4);
    expect(Math.abs(m.left - exp.left), `"${word}" x: span ${m.left} vs text ${exp.left}`).toBeLessThanOrEqual(PX);
    expect(Math.abs(m.width - exp.width)).toBeLessThanOrEqual(PX);
    expect(await coloredPixels(page, underlineStrip(markBox(m))), `"${word}" underline painted`).toBeGreaterThan(0);
  }

  const c = center(markBox(marks.find(x => x.text === 'aixo')!));
  await page.mouse.click(c.x, c.y);
  await expect(card(page)).toBeVisible();
  await replacementButtons(page).first().click();
  await expect(inp).toHaveValue('això es una prova');

  await inp.focus();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(inp).toHaveValue(TEXT);
});
