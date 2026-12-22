import { detectLanguage, type DetectedLang } from './dialect-detect';
import { pinnedVariant } from './settings';
import type { CheckLanguage, Settings } from './types';

/** Texts at least this long are sent as `auto` when the local guess is unsure. */
export const AUTO_MIN_LEN = 40;

const OTHER_TO_LT: Partial<Record<DetectedLang, CheckLanguage>> = {
  en: 'en-US',
  fr: 'fr',
  it: 'it',
  pt: 'pt-PT',
  de: 'de-DE',
};

export interface LanguageDecision {
  /** null = don't check this text at all. */
  language: CheckLanguage | null;
  preferredVariants?: string;
}

/**
 * Decide which LanguageTool language to use for a text.
 *
 * - A pinned Spanish variant always wins.
 * - Spanish text is checked as Spanish even if a Catalan variant is pinned
 *   (people switch languages; a pinned "Valencià" means "my Catalan").
 * - English/French/Italian/Portuguese/German are checked in that language
 *   when "other languages" is on, and skipped otherwise — never as Catalan.
 * - Catalan uses the pinned variant, or the detected one on auto.
 * - Unclear long texts go to the server's fastText detector (`auto`);
 *   unclear short ones default to Catalan.
 */
export function decideLanguage(text: string, settings: Settings, origin: string): LanguageDecision {
  const pinned = pinnedVariant(settings, origin);
  if (pinned === 'es') return { language: 'es' };

  const guess = detectLanguage(text);
  const caVariant = pinned ?? guess.caVariant;

  if (guess.lang === 'es') return { language: 'es' };
  const other = OTHER_TO_LT[guess.lang];
  if (other) return { language: settings.otherLanguages ? other : null };
  if (guess.lang === 'ca') return { language: caVariant };

  if (text.trim().length >= AUTO_MIN_LEN) {
    return { language: 'auto', preferredVariants: `${caVariant},en-US` };
  }
  return { language: caVariant };
}

/** Whether a language code returned by the server should be shown to the user. */
export function isWantedLanguage(code: string, settings: Settings): boolean {
  if (settings.otherLanguages) return true;
  return code.startsWith('ca') || code.startsWith('es');
}
