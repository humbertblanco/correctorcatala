import { describe, expect, it } from 'vitest';
import { decideLanguage, isWantedLanguage } from './language';
import { DEFAULT_SETTINGS } from './settings';
import type { Settings } from './types';

const s = (patch: Partial<Settings> = {}): Settings => ({ ...DEFAULT_SETTINGS, ...patch });
const ORIGIN = 'https://example.com';

const CA = 'Aquesta és una prova llarga de text en català, però amb algunes coses que cal revisar.';
const VA = 'Hui anirem a la platja amb este xicot i la meua germana, després menjarem una paella.';
const ES = 'Esto es una prueba en español. Espero que el corrector encuentre todos los errores.';
const EN = "Hi John, thanks for your message. I'm afraid I can't make it to the meeting today.";

describe('decideLanguage', () => {
  it('uses the detected Catalan variant on auto', () => {
    expect(decideLanguage(CA, s(), ORIGIN).language).toBe('ca-ES');
    expect(decideLanguage(VA, s(), ORIGIN).language).toBe('ca-ES-valencia');
  });

  it('uses the pinned Catalan variant for Catalan text', () => {
    expect(decideLanguage(CA, s({ variant: 'ca-ES-balear' }), ORIGIN).language).toBe('ca-ES-balear');
  });

  it('per-origin override beats the global setting', () => {
    const settings = s({ variant: 'ca-ES', perOriginVariant: { [ORIGIN]: 'ca-ES-valencia' } });
    expect(decideLanguage(CA, settings, ORIGIN).language).toBe('ca-ES-valencia');
  });

  it('checks Spanish as Spanish even with a Catalan variant pinned', () => {
    expect(decideLanguage(ES, s({ variant: 'ca-ES-valencia' }), ORIGIN).language).toBe('es');
  });

  it('pinned Spanish always wins', () => {
    expect(decideLanguage(CA, s({ variant: 'es' }), ORIGIN).language).toBe('es');
  });

  it('checks English as English, or skips it when other languages are off', () => {
    expect(decideLanguage(EN, s(), ORIGIN).language).toBe('en-US');
    expect(decideLanguage(EN, s({ otherLanguages: false }), ORIGIN).language).toBeNull();
  });

  it('short unclear text defaults to Catalan', () => {
    expect(decideLanguage('Bon dia', s(), ORIGIN).language).toBe('ca-ES');
    expect(decideLanguage('Bon dia', s({ variant: 'ca-ES-valencia' }), ORIGIN).language).toBe('ca-ES-valencia');
  });

  it('long unclear text goes to the server detector with the Catalan variant preferred', () => {
    const text = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed eiusmod tempor incididunt';
    const d = decideLanguage(text, s({ variant: 'ca-ES-valencia' }), ORIGIN);
    expect(d.language).toBe('auto');
    expect(d.preferredVariants).toBe('ca-ES-valencia,en-US');
  });
});

describe('isWantedLanguage', () => {
  it('filters other languages only when disabled', () => {
    expect(isWantedLanguage('en-US', s())).toBe(true);
    expect(isWantedLanguage('en-US', s({ otherLanguages: false }))).toBe(false);
    expect(isWantedLanguage('ca-ES', s({ otherLanguages: false }))).toBe(true);
  });
});
