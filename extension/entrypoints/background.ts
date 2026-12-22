import { defineBackground } from 'wxt/utils/define-background';
import { fetchLanguages } from '../lib/api';
import { filterMatches } from '../lib/checker';
import { CheckFailure, CheckService } from '../lib/check-service';
import { t } from '../lib/i18n';
import { onMessage } from '../lib/messaging';
import { getSettings, onSettingsChanged, setSettings } from '../lib/settings';
import type { Message, Settings } from '../lib/types';

const MENU_ID = 'cc-open-web';
const WEB_TEXT_LIMIT = 4000;

export default defineBackground({
  type: 'module',
  main() {
    const service = new CheckService();

    // Settings are read on every check; keep a warm copy instead of hitting
    // chrome.storage for each keystroke pause.
    let settingsPromise: Promise<Settings> = getSettings();
    onSettingsChanged(s => {
      settingsPromise = Promise.resolve(s);
    });

    chrome.runtime.onInstalled.addListener(() => {
      chrome.contextMenus.removeAll(() => {
        chrome.contextMenus.create({
          id: MENU_ID,
          title: t('menu_open_web'),
          contexts: ['selection'],
        });
      });
    });

    chrome.contextMenus.onClicked.addListener(async info => {
      if (info.menuItemId !== MENU_ID) return;
      const settings = await settingsPromise;
      const text = (info.selectionText ?? '').slice(0, WEB_TEXT_LIMIT);
      const base = settings.serverUrl.replace(/\/+$/, '');
      await chrome.tabs.create({ url: text ? `${base}/#text=${encodeURIComponent(text)}` : `${base}/` });
    });

    onMessage(async (msg): Promise<Message | undefined> => {
      switch (msg.type) {
        case 'check':
          return handleCheck(msg);

        case 'settings:get':
          return { type: 'settings:get:result', settings: await settingsPromise };

        case 'settings:set':
          await setSettings(msg.patch);
          return { type: 'settings:saved' };

        case 'dict:add': {
          const settings = await getSettings();
          const w = msg.word.trim();
          if (w && !settings.customDict.some(e => e.toLowerCase() === w.toLowerCase())) {
            await setSettings({ customDict: [...settings.customDict, w] });
          }
          return { type: 'dict:added' };
        }

        case 'rule:disable': {
          const settings = await getSettings();
          if (msg.ruleId && !settings.disabledRules.includes(msg.ruleId)) {
            await setSettings({ disabledRules: [...settings.disabledRules, msg.ruleId] });
          }
          return { type: 'rule:disabled' };
        }

        case 'test:server':
          return handleTest(msg.serverUrl);

        case 'stats:get':
          return { type: 'stats:result', stats: { ...service.stats } };

        default:
          return undefined;
      }
    });

    async function handleCheck(msg: Extract<Message, { type: 'check' }>): Promise<Message> {
      const settings = await settingsPromise;
      if (!settings.enabled) return { type: 'check:result', matches: [], language: msg.language };
      try {
        const req: Parameters<CheckService['run']>[0] = {
          serverUrl: settings.serverUrl,
          text: msg.text,
          language: msg.language,
          picky: settings.picky,
        };
        if (msg.language === 'auto') req.preferredVariants = msg.preferredVariants ?? 'ca-ES,en-US';
        const out = await service.run(req);
        return {
          type: 'check:result',
          matches: filterMatches(out.matches, msg.text, settings.customDict, settings.disabledRules),
          language: out.language,
        };
      } catch (err) {
        const f = err instanceof CheckFailure ? err : new CheckFailure('unknown');
        const res: Message = { type: 'check:error', reason: f.reason };
        if (f.status !== undefined) res.status = f.status;
        if (f.retryAfterMs !== undefined) res.retryAfterMs = f.retryAfterMs;
        return res;
      }
    }

    async function handleTest(serverUrl: string): Promise<Message> {
      const t0 = Date.now();
      try {
        const languages = await fetchLanguages(serverUrl);
        return { type: 'test:server:result', ok: true, languages, latencyMs: Date.now() - t0 };
      } catch (err) {
        return { type: 'test:server:result', ok: false, error: (err as Error).message };
      }
    }
  },
});
