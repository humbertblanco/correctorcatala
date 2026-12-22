import { test, expect } from './harness';
import { expectedTextBox, findWord, markTexts, mirrorMarks } from './helpers';

const TEXT = 'Bé, aixo es una prova';
const PX = 3;

/*
 * Words are typed into "Bé,| aixo …" (caret after the comma), so every
 * intermediate state keeps a space between the new text and "aixo". Typing
 * directly against the word ("A|aixo" → "Aaixo") would legitimately drop the
 * underline: for a moment the flagged word really is a different word, and
 * whether that moment is observed depends on keystroke batching.
 */
test('underlines follow their words while typing, before the next response arrives', async ({ openFixture, server }) => {
  const page = await openFixture();
  const ta = page.locator('#ta');
  await ta.click();
  await page.keyboard.type(TEXT);
  await expect.poll(() => markTexts(ta)).toEqual(expect.arrayContaining(['aixo', 'es']));

  // From now on every check response stays pending until release().
  server.hold();
  const answered = server.answeredChecks;

  await ta.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(3, 3));
  await page.keyboard.type(' doncs');
  const value = 'Bé, doncs aixo es una prova';
  await expect(ta).toHaveValue(value);

  for (const word of ['aixo', 'es']) {
    const exp = await expectedTextBox(ta, findWord(value, word), word.length);
    await expect
      .poll(
        async () => {
          const m = (await mirrorMarks(ta)).find(x => x.text === word);
          if (!m) return `no span with text "${word}" (spans: ${JSON.stringify(await markTexts(ta))})`;
          return Math.abs(m.left - exp.left) <= PX ? 'on word' : `span x ${m.left}, word x ${exp.left}`;
        },
        { timeout: 2_000, message: `"${word}" underline shifted with the text` },
      )
      .toBe('on word');
  }
  expect(server.answeredChecks, 'shift happened client-side, not from a new response').toBe(answered);

  // Once the held response lands, the fresh result keeps both underlines.
  server.release();
  await expect.poll(() => markTexts(ta)).toEqual(expect.arrayContaining(['aixo', 'es']));
});
