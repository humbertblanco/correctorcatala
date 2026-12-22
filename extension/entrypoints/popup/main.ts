import { t, type MessageKey } from '../../lib/i18n';
import { sendToBackground } from '../../lib/messaging';
import { getSettings, isDomainDisabled, normalizeDomain, onSettingsChanged, setSettings } from '../../lib/settings';
import type { Settings, Stats, Variant } from '../../lib/types';

const WEB_TEXT_LIMIT = 4000;

function applyI18n(): void {
  for (const el of document.querySelectorAll<HTMLElement>('[data-i18n]')) {
    const key = el.dataset.i18n as MessageKey | undefined;
    if (key) el.textContent = t(key);
  }
}

function $<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

async function activeTab(): Promise<chrome.tabs.Tab | undefined> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

function hostOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.hostname;
  } catch {
    return null;
  }
}

async function init(): Promise<void> {
  applyI18n();
  $('version').textContent = `v${chrome.runtime.getManifest().version}`;

  const enabledInput = $<HTMLInputElement>('enabled');
  const variantSelect = $<HTMLSelectElement>('variant');
  const pickyInput = $<HTMLInputElement>('picky');
  const otherInput = $<HTMLInputElement>('other-languages');
  const domainBtn = $<HTMLButtonElement>('toggle-domain');
  const siteHost = $<HTMLSpanElement>('site-host');
  const status = $<HTMLParagraphElement>('status');

  const tab = await activeTab();
  const host = hostOf(tab?.url);

  function render(s: Settings): void {
    enabledInput.checked = s.enabled;
    document.body.dataset.enabled = String(s.enabled);
    variantSelect.value = s.variant;
    pickyInput.checked = s.picky;
    otherInput.checked = s.otherLanguages;
    if (!host) {
      siteHost.textContent = t('popup_domain_unavailable');
      siteHost.classList.add('note');
      domainBtn.hidden = true;
      return;
    }
    siteHost.textContent = host.replace(/^www\./, '');
    const disabled = isDomainDisabled(s, host);
    domainBtn.textContent = t(disabled ? 'popup_enable_domain' : 'popup_toggle_domain');
    domainBtn.dataset.state = disabled ? 'off' : 'on';
  }

  render(await getSettings());
  onSettingsChanged(render);

  enabledInput.addEventListener('change', () => void setSettings({ enabled: enabledInput.checked }));
  variantSelect.addEventListener('change', () => void setSettings({ variant: variantSelect.value as Variant }));
  pickyInput.addEventListener('change', () => void setSettings({ picky: pickyInput.checked }));
  otherInput.addEventListener('change', () => void setSettings({ otherLanguages: otherInput.checked }));

  domainBtn.addEventListener('click', async () => {
    if (!host) return;
    const s = await getSettings();
    const domain = normalizeDomain(host);
    if (isDomainDisabled(s, host)) {
      // Remove every entry that covers this host (the domain or a parent).
      const h = host.replace(/^www\./, '');
      await setSettings({ disabledDomains: s.disabledDomains.filter(d => !(h === d || h.endsWith('.' + d))) });
    } else {
      await setSettings({ disabledDomains: [...s.disabledDomains, domain] });
    }
  });

  $<HTMLButtonElement>('open-web').addEventListener('click', async () => {
    let selected = '';
    if (tab?.id && host) {
      try {
        const results = await chrome.scripting.executeScript({
          target: { tabId: tab.id, allFrames: true },
          func: () => window.getSelection()?.toString() ?? '',
        });
        selected = results.map(r => (typeof r.result === 'string' ? r.result : '')).find(Boolean) ?? '';
      } catch {
        // Restricted page (chrome://, Web Store…): open the site empty.
      }
    }
    const { serverUrl } = await getSettings();
    const base = serverUrl.replace(/\/+$/, '');
    const text = selected.slice(0, WEB_TEXT_LIMIT);
    await chrome.tabs.create({ url: text ? `${base}/#text=${encodeURIComponent(text)}` : `${base}/` });
    window.close();
  });

  $<HTMLAnchorElement>('open-options').addEventListener('click', e => {
    e.preventDefault();
    void chrome.runtime.openOptionsPage();
  });

  // Live connection status from the background worker.
  async function refreshStatus(): Promise<void> {
    let stats: Stats | undefined;
    try {
      const resp = await sendToBackground({ type: 'stats:get' });
      if (resp?.type === 'stats:result') stats = resp.stats;
    } catch {
      return;
    }
    if (!stats) return;
    status.dataset.kind = '';
    const pausedFor = stats.rateLimitedUntil ? Math.ceil((stats.rateLimitedUntil - Date.now()) / 1000) : 0;
    if (pausedFor > 0) {
      status.textContent = t('popup_status_paused', String(pausedFor));
      status.dataset.kind = 'warn';
    } else if (stats.lastError) {
      status.textContent = t('popup_status_error', stats.lastError);
      status.dataset.kind = 'error';
    } else if (stats.lastLatencyMs !== undefined) {
      status.textContent = `${t('popup_status_ok', String(stats.lastLatencyMs))} · ${t(
        'popup_stats',
        String(stats.requests),
        String(stats.cacheHits),
      )}`;
      status.dataset.kind = 'ok';
    } else {
      status.textContent = t('popup_status_idle');
    }
  }
  await refreshStatus();
  window.setInterval(() => void refreshStatus(), 1_000);
}

void init();
