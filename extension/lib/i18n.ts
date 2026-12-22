import type messages from '../public/_locales/ca/messages.json';

/** Every key of the Catalan locale file; typos become type errors. */
export type MessageKey = keyof typeof messages;

export function t(key: MessageKey, ...substitutions: string[]): string {
  try {
    const result = chrome.i18n.getMessage(key, substitutions);
    return result || key;
  } catch {
    // Orphaned content script after an extension reload.
    return key;
  }
}

export function variantLabel(variant: 'ca-ES' | 'ca-ES-valencia' | 'ca-ES-balear' | 'es'): string {
  switch (variant) {
    case 'es':
      return t('variant_castella');
    case 'ca-ES-valencia':
      return t('variant_valencia');
    case 'ca-ES-balear':
      return t('variant_balear');
    default:
      return t('variant_central');
  }
}
