/**
 * Playwright fixtures for the extension tests.
 *
 * Every test gets its own stub server AND its own browser profile: the
 * background keeps a per-text result cache and rate-limit state in memory,
 * so sharing a browser between tests would turn "same text" into silent
 * cache hits.
 *
 *   test.use({ settings: { disabledDomains: ['127.0.0.1'] } })
 *
 * merges extra chrome.storage.sync keys on top of `serverUrl = stub`.
 *
 * Env:
 *   E2E_HEADED=1   run headed (headless uses the full Chromium build via
 *                  channel 'chromium', which can load unpacked extensions)
 *   E2E_TRACE=1    record a Playwright trace for every test (otherwise only
 *                  on retries, matching `trace: 'on-first-retry'`)
 */
import { test as base, expect, chromium, type BrowserContext, type Page, type Worker } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { StubServer } from './stub-server';
import { EXTENSION_DIR } from './paths';

export { expect };

export type StorageSettings = Record<string, unknown>;

export interface OpenOptions {
  /** Fixture file under e2e/fixtures. */
  file?: string;
  /** Hostname to load it from (same socket). Default 127.0.0.1. */
  host?: string;
  /**
   * Wait until the content script demonstrably reacts (canary textarea →
   * request) before handing the page over. Default true. Turn off when the
   * extension is expected to stay silent on the page.
   */
  gate?: boolean;
}

interface Fixtures {
  /** Extra chrome.storage.sync keys applied before any page loads. */
  settings: StorageSettings;
  server: StubServer;
  context: BrowserContext;
  sw: Worker;
  extensionId: string;
  /** Re-apply storage (serverUrl + `settings` + patch) in the service worker. */
  applySettings: (patch?: StorageSettings) => Promise<void>;
  openFixture: (opts?: OpenOptions) => Promise<Page>;
}

/**
 * Hostnames of the production service. Resolved to NXDOMAIN inside the test
 * browser so a regression (onboarding tab, warm-up fetch, a default
 * serverUrl racing our override…) can never reach production.
 */
const PRODUCTION_HOSTS = ['corrector.damosenelblanco.com', '*.damosenelblanco.com', 'corrector.cat', '*.corrector.cat'];

let canarySeq = 0;

export const test = base.extend<Fixtures>({
  settings: [{}, { option: true }],

  server: async ({}, use, testInfo) => {
    const server = await StubServer.start();
    await use(server);
    if (testInfo.status !== testInfo.expectedStatus) {
      const file = testInfo.outputPath('stub-requests.json');
      await writeFile(file, server.dump());
      await testInfo.attach('stub-requests.json', { path: file, contentType: 'application/json' });
    }
    const regressions = server.regressions.map(r => `#${r.seq} ${JSON.stringify(r.text)}`);
    await server.close();
    // Lines glued together ("<div>Hola</div><div>com…" → "Holacom") must never be sent, in any test.
    expect(regressions, 'request text glued two lines together ("Holacom")').toEqual([]);
  },

  context: async ({ server: _server }, use, testInfo) => {
    const context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      headless: process.env.E2E_HEADED !== '1',
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 1,
      locale: 'ca-ES',
      args: [
        `--disable-extensions-except=${EXTENSION_DIR}`,
        `--load-extension=${EXTENSION_DIR}`,
        // Grayscale text antialiasing: the pixel checks look for saturated colour.
        '--disable-lcd-text',
        `--host-resolver-rules=${PRODUCTION_HOSTS.map(h => `MAP ${h} ~NOTFOUND`).join(', ')}`,
      ],
    });
    const tracing = testInfo.retry > 0 || process.env.E2E_TRACE === '1';
    if (tracing) await context.tracing.start({ screenshots: true, snapshots: true });
    await use(context);
    const failed = testInfo.status !== testInfo.expectedStatus;
    for (const [i, page] of context.pages().entries()) {
      if (!failed || page.isClosed() || page.url() === 'about:blank') continue;
      try {
        const file = testInfo.outputPath(`page-${i}.png`);
        await page.screenshot({ path: file, timeout: 3_000 });
        await testInfo.attach(`page-${i}.png`, { path: file, contentType: 'image/png' });
      } catch {
        /* page may be wedged; the trace/request log still helps */
      }
    }
    if (tracing) await context.tracing.stop({ path: testInfo.outputPath('trace.zip') });
    await context.close();
  },

  sw: async ({ context }, use) => {
    const isOurs = (w: Worker) => w.url().startsWith('chrome-extension://');
    let sw = context.serviceWorkers().find(isOurs);
    if (!sw) {
      sw = await context
        .waitForEvent('serviceworker', { predicate: isOurs, timeout: 15_000 })
        .catch(() => {
          throw new Error(
            `The extension's service worker never started. Is ${EXTENSION_DIR} a valid MV3 build? ` +
              '(build with `pnpm -F corrector-catala-extension build`, or unset E2E_SKIP_BUILD)',
          );
        });
    }
    await use(sw);
  },

  extensionId: async ({ sw }, use) => {
    await use(new URL(sw.url()).host);
  },

  applySettings: async ({ sw, server, settings }, use) => {
    const apply = async (patch: StorageSettings = {}) => {
      const values: StorageSettings = { serverUrl: server.url, ...settings, ...patch };
      const stored = await sw.evaluate(async v => {
        await chrome.storage.sync.set(v);
        return chrome.storage.sync.get(Object.keys(v));
      }, values);
      expect(stored, 'chrome.storage.sync did not keep the test settings').toMatchObject(values);
    };
    await apply();
    await use(apply);
  },

  openFixture: async ({ context, server, applySettings }, use) => {
    await use(async (opts: OpenOptions = {}) => {
      // Re-assert right before navigation: an onInstalled handler writing
      // defaults after the first apply would otherwise point us at production.
      await applySettings();
      const page = await context.newPage();
      await page.goto(server.fixtureUrl(opts.file ?? 'editors.html', opts.host));
      if (opts.gate !== false) await waitForContentScript(page, server);
      return page;
    });
  },
});

/**
 * Readiness barrier. The content script attaches lazily on focusin, after an
 * async settings read, so typing right after goto() can race it. Type a
 * unique Catalan sentence in #canary (re-focusing each attempt) until the
 * stub receives it.
 *
 * Also usable as a *sentinel*: anything typed before it that should have
 * produced a request would have produced it by the time the canary's
 * request arrives (same debounce, same background queue).
 */
export async function waitForContentScript(page: Page, server: StubServer, timeout = 15_000): Promise<void> {
  const canary = page.locator('#canary');
  await expect(async () => {
    const n = ++canarySeq;
    const token = `canari número ${n}`;
    await canary.evaluate(el => (el as HTMLTextAreaElement).blur());
    await canary.fill('');
    await canary.focus();
    await page.keyboard.type(`Aquest és el ${token} de la prova.`);
    await server.waitForCheck(r => (r.text ?? '').includes(token), { timeout: 3_000 });
  }, 'content script never sent the canary text: is it injected and pointed at the stub?').toPass({
    timeout,
    intervals: [100, 250, 500],
  });
  await canary.evaluate(el => (el as HTMLTextAreaElement).blur());
}
