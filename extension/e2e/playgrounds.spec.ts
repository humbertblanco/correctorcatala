import { test, expect } from './harness';
import { card, center, highlightTexts, replacementButtons, wordBox } from './helpers';

/**
 * Real rich-text editors on their public demo pages (no login). Opt-in, since
 * it needs the internet and third-party pages change without notice:
 *
 *   E2E_PLAYGROUNDS=1 E2E_SKIP_BUILD=1 pnpm e2e --project=extension playgrounds
 *
 * Checks, per editor: the text reaches the (stub) server, the underline is
 * registered, applying a suggestion changes the editor's own model, undo
 * restores it, and the extension does not loop re-checking afterwards.
 */
const PLAYGROUNDS = [
  { name: 'Lexical', url: 'https://playground.lexical.dev/', editor: '.ContentEditable__root' },
  { name: 'ProseMirror', url: 'https://prosemirror.net/examples/basic/', editor: '.ProseMirror' },
  { name: 'Slate', url: 'https://www.slatejs.org/examples/richtext', editor: '[data-slate-editor="true"]' },
  { name: 'Draft.js', url: 'https://draftjs.org/', editor: '.public-DraftEditor-content' },
];

const TEXT = 'Bon dia, aixo es una prova de correccio';

test.describe('real editors', () => {
  test.skip(process.env.E2E_PLAYGROUNDS !== '1', 'opt-in: set E2E_PLAYGROUNDS=1');
  test.setTimeout(60_000);

  for (const pg of PLAYGROUNDS) {
    test(`${pg.name}: underline, apply, undo, no re-check loop`, async ({ context, server, applySettings }) => {
      await applySettings();
      const page = await context.newPage();
      await page.goto(pg.url, { waitUntil: 'domcontentloaded' });
      const editor = page.locator(pg.editor).first();
      await editor.waitFor({ state: 'visible', timeout: 20_000 });

      await editor.click();
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.press('Backspace');
      await page.keyboard.type(TEXT);

      await server.waitForCheck(r => (r.text ?? '').includes('aixo es una prova'), { timeout: 10_000 });
      await expect
        .poll(async () => (await highlightTexts(page))['cc-spelling'] ?? [], { timeout: 10_000 })
        .toContain('aixo');

      const box = await wordBox(editor, 'aixo');
      const c = center(box);
      await page.mouse.click(c.x, c.y);
      await expect(card(page)).toBeVisible();
      await expect(replacementButtons(page).first()).toHaveText('això');
      await replacementButtons(page).first().click();
      await expect(editor).toContainText('això es una prova');

      // The caret is left right after the replacement.
      await page.waitForTimeout(150);
      await page.keyboard.type('!');
      await expect(editor).toContainText('això! es una prova');
      await page.keyboard.press('Backspace');
      await expect(editor).toContainText('això es una prova');

      // The editor must have accepted the edit into its own model: typing
      // after it must keep it (a framework that re-renders from a stale model
      // would revert "això" here).
      // End of line (on macOS `End` scrolls instead of moving the caret).
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End');
      // Slate syncs its model selection from `selectionchange`, throttled to
      // ~100 ms; robot-speed typing right after a caret move races it.
      await page.waitForTimeout(250);
      await page.keyboard.type(' bona');
      await expect(editor).toContainText('això es una prova');
      await expect(editor).toContainText('correccio bona');

      // Settle, then make sure nothing keeps firing requests on its own.
      await page.waitForTimeout(1_500);
      const before = server.checks().length;
      await page.waitForTimeout(3_000);
      expect(server.checks().length - before, 'requests while idle (re-check loop?)').toBeLessThanOrEqual(1);

      // Undo: the editor's own history (or the browser's) must bring back
      // "aixo" after undoing " bona" and the replacement.
      await editor.focus();
      for (let i = 0; i < 12; i++) {
        if ((await editor.innerText()).includes('aixo es una prova')) break;
        await page.keyboard.press('ControlOrMeta+z');
        await page.waitForTimeout(100);
      }
      await expect(editor, 'undo restores the original word').toContainText('aixo es una prova');
    });
  }
});
