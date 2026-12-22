import { t, type MessageKey } from '../../lib/i18n';
import { sendToBackground } from '../../lib/messaging';
import { DEFAULT_SERVER_URL, getSettings, normalizeDomain, setSettings } from '../../lib/settings';
import type { Message, Settings } from '../../lib/types';

function applyI18n(): void {
  for (const el of document.querySelectorAll<HTMLElement>('[data-i18n]')) {
    const key = el.dataset.i18n as MessageKey | undefined;
    if (key) el.textContent = t(key);
  }
}

function $<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

function lines(v: string, map: (s: string) => string = s => s.trim()): string[] {
  return [...new Set(v.split('\n').map(map).filter(Boolean))];
}

function validUrl(v: string): boolean {
  try {
    const u = new URL(v);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

async function init(): Promise<void> {
  applyI18n();
  $('version').textContent = `v${chrome.runtime.getManifest().version}`;

  const serverInput = $<HTMLInputElement>('server-url');
  const dictArea = $<HTMLTextAreaElement>('dict');
  const rulesArea = $<HTMLTextAreaElement>('rules');
  const domainsArea = $<HTMLTextAreaElement>('domains');
  const pickyInput = $<HTMLInputElement>('picky');
  const otherInput = $<HTMLInputElement>('other-languages');
  const testResult = $<HTMLSpanElement>('test-result');
  const savedFlash = $<HTMLSpanElement>('saved-flash');

  function fill(s: Settings): void {
    serverInput.value = s.serverUrl;
    dictArea.value = s.customDict.join('\n');
    rulesArea.value = s.disabledRules.join('\n');
    domainsArea.value = s.disabledDomains.join('\n');
    pickyInput.checked = s.picky;
    otherInput.checked = s.otherLanguages;
  }
  fill(await getSettings());

  // Toggles apply immediately, like in the popup.
  pickyInput.addEventListener('change', () => void setSettings({ picky: pickyInput.checked }));
  otherInput.addEventListener('change', () => void setSettings({ otherLanguages: otherInput.checked }));

  function setResult(text: string, kind: '' | 'ok' | 'fail'): void {
    testResult.textContent = text;
    testResult.dataset.kind = kind;
  }

  $<HTMLButtonElement>('test-server').addEventListener('click', async () => {
    const url = serverInput.value.trim();
    if (!validUrl(url)) {
      setResult(t('options_server_invalid'), 'fail');
      return;
    }
    if (new URL(url).origin !== new URL(DEFAULT_SERVER_URL).origin) {
      const granted = await chrome.permissions
        .request({ origins: [`${new URL(url).origin}/*`] })
        .catch(() => false);
      if (!granted) {
        setResult(t('options_server_permission'), 'fail');
        return;
      }
    }
    setResult('…', '');
    let resp: Message | undefined;
    try {
      resp = await sendToBackground({ type: 'test:server', serverUrl: url });
    } catch (err) {
      setResult(t('options_server_fail', (err as Error).message), 'fail');
      return;
    }
    if (resp?.type === 'test:server:result' && resp.ok) {
      const catalan = (resp.languages ?? []).filter(c => c.startsWith('ca-ES'));
      const ms = resp.latencyMs !== undefined ? ` · ${resp.latencyMs} ms` : '';
      setResult(t('options_server_ok', catalan.join(', ') || '—') + ms, 'ok');
    } else if (resp?.type === 'test:server:result') {
      setResult(t('options_server_fail', resp.error ?? ''), 'fail');
    } else {
      setResult(t('options_server_fail', 'no response'), 'fail');
    }
  });

  $<HTMLButtonElement>('reset-server').addEventListener('click', () => {
    serverInput.value = DEFAULT_SERVER_URL;
    setResult('', '');
  });

  $<HTMLButtonElement>('save').addEventListener('click', async () => {
    const url = serverInput.value.trim().replace(/\/+$/, '');
    if (!validUrl(url)) {
      setResult(t('options_server_invalid'), 'fail');
      serverInput.focus();
      return;
    }
    // Self-hosted server: ask for permission to reach it from the service
    // worker (must happen inside this click handler).
    const origin = `${new URL(url).origin}/*`;
    if (new URL(url).origin !== new URL(DEFAULT_SERVER_URL).origin) {
      const granted = await chrome.permissions.request({ origins: [origin] }).catch(() => false);
      if (!granted) {
        setResult(t('options_server_permission'), 'fail');
        return;
      }
    }
    await setSettings({
      serverUrl: url,
      customDict: lines(dictArea.value),
      disabledRules: lines(rulesArea.value),
      disabledDomains: lines(domainsArea.value, normalizeDomain),
    });
    fill(await getSettings());
    savedFlash.hidden = false;
    window.setTimeout(() => {
      savedFlash.hidden = true;
    }, 1500);
  });
}

void init();
