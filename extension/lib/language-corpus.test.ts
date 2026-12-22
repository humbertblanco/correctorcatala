import { describe, expect, it } from 'vitest';
import { decideLanguage } from './language';
import { DEFAULT_SETTINGS } from './settings';
import type { Settings } from './types';

/**
 * Regression corpus for the language decision. Catalan must never be sent as
 * another language (that underlines every word, or silently checks nothing
 * when "other languages" is off). Other languages may be decided locally or
 * left to the server (`auto`), but must not be checked as Catalan when long.
 */
const S: Settings = { ...DEFAULT_SETTINGS, otherLanguages: true };
const decide = (t: string) => decideLanguage(t, S, 'https://exemple.cat').language;

const CATALAN = [
  'Que et sembla si quedem les dues a la porta de la biblioteca?',
  'Les persones que viuen a la ciutat diuen que el transport públic no funciona',
  'La setmana que ve tenim una reunió amb el client per tancar el pressupost.',
  'Et passo les dades del compte perquè puguis fer la transferència',
  'Hola a tots, us recordo que dijous no hi ha classe',
  "Les vacances d'estiu comencen el dia vint-i-dos de juny",
  "Si us plau, envia'm la factura quan puguis. Moltes gràcies!",
  "Els resultats de l'enquesta mostren que la majoria de la gent està contenta",
  'Tu creus que ens donaran la subvenció que vam demanar?',
  'Bon dia, us escric per demanar informació sobre el curs de català',
  'La pel·lícula que vam veure dissabte era molt avorrida',
  'Que tinguis un bon dia i ens veiem dilluns a la feina',
  "No sé si m'explico, però crec que el problema és la configuració",
  'Les claus són a la taula de la cuina, al costat de la fruitera',
  'Qui vingui a la reunió que porti les dades del trimestre passat',
  'Crec que les coses que diu la gent que coneixes són importants per tu',
  // Unaccented chat style.
  'que et sembla si quedem dema a les set a la placa',
  'tu creus que vindran tots a la festa de dissabte o no',
  'les noies diuen que la pelicula era una passada',
  'qui porta les begudes i qui porta el menjar per al sopar',
  'pots passar-me les fotos de la sortida quan tinguis un moment',
  'ens veiem a la porta del cine a les vuit, no facis tard',
];

const SPANISH = [
  'Hola, ¿qué tal estás? Hace mucho tiempo que no hablamos',
  'Creo que el problema está en la configuración del servidor',
  'Mañana tenemos una reunión con el cliente para cerrar el presupuesto',
  'No sé si vendrán todos a la fiesta del sábado, pero espero que sí',
];

const OTHER: [string, string][] = [
  ['fr', "Bonjour à tous, je vous écris pour vous demander si c'est possible de venir demain avec nous"],
  ['fr', 'Nous sommes très contents de vous voir, mais il faut que vous arriviez avant midi'],
  ['en', 'Hi everyone, I just wanted to let you know that the meeting has been moved to Thursday'],
  ['it', 'Ciao a tutti, questo è il documento che abbiamo preparato per la riunione di domani'],
  ['pt', 'Olá, tudo bem? Não sei se você já viu, mas a reunião foi adiada para amanhã'],
  ['de', 'Hallo zusammen, ich wollte euch nur sagen, dass das Treffen morgen nicht stattfindet'],
];

describe('language corpus', () => {
  for (const t of CATALAN) {
    it(`ca: ${t}`, () => {
      expect(decide(t)).toMatch(/^ca-ES/);
    });
  }
  for (const t of SPANISH) {
    it(`es: ${t}`, () => {
      expect(decide(t)).toBe('es');
    });
  }
  for (const [lang, t] of OTHER) {
    it(`${lang}: ${t}`, () => {
      const d = decide(t);
      expect(d === 'auto' || (d !== null && !d.startsWith('ca-ES') && d !== 'es')).toBe(true);
    });
  }
});
