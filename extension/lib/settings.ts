import type { ResolvedVariant, Settings, Variant } from './types';

export const DEFAULT_SERVER_URL = 'https://corrector.damosenelblanco.com';

export const DEFAULT_SETTINGS: Settings = {
  enabled: true,
  variant: 'auto',
  serverUrl: DEFAULT_SERVER_URL,
  customDict: [],
  disabledDomains: [],
  perOriginVariant: {},
  dismissedToasts: [],
  disabledRules: [],
  picky: false,
  otherLanguages: true,
};

const KEYS = Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[];
const VARIANTS: readonly Variant[] = ['auto', 'ca-ES', 'ca-ES-valencia', 'ca-ES-balear', 'es'];

export async function getSettings(): Promise<Settings> {
  const raw = (await chrome.storage.sync.get(KEYS)) as Partial<Settings>;
  return sanitize({ ...DEFAULT_SETTINGS, ...raw });
}

export async function setSettings(patch: Partial<Settings>): Promise<void> {
  await chrome.storage.sync.set(patch);
}

export function onSettingsChanged(handler: (s: Settings) => void): () => void {
  const listener = (changes: { [k: string]: chrome.storage.StorageChange }, area: string): void => {
    if (area !== 'sync') return;
    if (Object.keys(changes).some(k => (KEYS as string[]).includes(k))) {
      void getSettings().then(handler);
    }
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

function cleanList(v: unknown, lower = false): string[] {
  if (!Array.isArray(v)) return [];
  const out = new Set<string>();
  for (const item of v) {
    if (typeof item !== 'string') continue;
    const t = lower ? item.trim().toLowerCase() : item.trim();
    if (t) out.add(t);
  }
  return [...out];
}

/** Normalise a server URL; falls back to the default when invalid or not http(s). */
export function normalizeServerUrl(v: unknown): string {
  if (typeof v !== 'string') return DEFAULT_SERVER_URL;
  const t = v.trim().replace(/\/+$/, '');
  try {
    const u = new URL(t);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return DEFAULT_SERVER_URL;
    return t;
  } catch {
    return DEFAULT_SERVER_URL;
  }
}

/** Accepts "https://www.Example.com/path", "*.example.com" or "example.com" and returns "example.com". */
export function normalizeDomain(v: string): string {
  let d = v.trim().toLowerCase();
  if (!d) return '';
  d = d.replace(/^[a-z]+:\/\//, '').replace(/^\*\./, '').split(/[/?#:]/)[0] ?? '';
  return d.replace(/^www\./, '').replace(/\.$/, '');
}

export function sanitize(s: Settings): Settings {
  return {
    enabled: s.enabled !== false,
    variant: VARIANTS.includes(s.variant) ? s.variant : 'auto',
    serverUrl: normalizeServerUrl(s.serverUrl),
    customDict: cleanList(s.customDict),
    disabledDomains: cleanList(s.disabledDomains, true).map(normalizeDomain).filter(Boolean),
    perOriginVariant:
      typeof s.perOriginVariant === 'object' && s.perOriginVariant !== null ? s.perOriginVariant : {},
    dismissedToasts: cleanList(s.dismissedToasts, true),
    disabledRules: cleanList(s.disabledRules),
    picky: s.picky === true,
    otherLanguages: s.otherLanguages !== false,
  };
}

export function isDomainDisabled(s: Settings, hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^www\./, '');
  return s.disabledDomains.some(d => host === d || host.endsWith('.' + d));
}

/** Variant pinned for this origin or globally, or null when on auto. */
export function pinnedVariant(s: Settings, origin: string): ResolvedVariant | null {
  const override = s.perOriginVariant[origin];
  if (override) return override;
  return s.variant === 'auto' ? null : s.variant;
}
