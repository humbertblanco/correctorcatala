import type { ResolvedVariant } from './types';

// Local, dependency-free language guesser tuned for what Catalan speakers type
// in a browser: Catalan (central / Valencian / Balearic), Spanish, and the
// usual "other" languages (English, French, Italian, Portuguese, German).
//
// Stage 1 — language: weighted marker hits for Catalan vs Spanish (the hard
//           pair) plus distinctive stop-words for the other languages.
// Stage 2 — if Catalan, narrow to standard / Valencian / Balearic.
//
// IMPORTANT: never use `\b` here. In JS `\b` is ASCII-only, so `\bés\b`,
// `\bperò\b` or `\bestà\b` silently never match (accented letters count as
// non-word characters). Every pattern goes through `word()` instead, which
// uses Unicode-aware look-arounds.

interface Marker {
  re: RegExp;
  w: number;
}

const L = '\\p{L}\\p{M}';
/** Whole-word, case-insensitive, Unicode-aware pattern. */
function word(body: string, w: number): Marker {
  return { re: new RegExp(`(?<![${L}'’·-])(?:${body})(?![${L}'’·-])`, 'giu'), w };
}
function raw(body: string, w: number, flags = 'giu'): Marker {
  return { re: new RegExp(body, flags), w };
}

// ---------------------------------------------------------------------------
// Spanish markers — chosen so they don't appear in Catalan text.
// ---------------------------------------------------------------------------
const SPANISH: Marker[] = [
  raw('ñ', 3),
  raw('á', 2), // Catalan only has à
  word('todo|todos|toda|todas|nada|nadie|algo|alguien|mucho|mucha|muchos|muchas|sábado|domingo|lunes|martes|miércoles|jueves|viernes', 2),
  raw(`[${L}]+ción(?![${L}])`, 2), // Catalan: -ció
  raw(`[${L}]{3,}mente(?![${L}])`, 1), // Catalan: -ment
  raw('[¿¡]', 2),
  word('nosotros|nosotras|vosotros|vosotras|ellos|ellas|usted|ustedes', 3),
  word('unos|unas|los|esto|eso|aquello|estos|esos', 2),
  word('muy|hay|pero|y|lo que|lo', 1),
  word('qué|cómo|cuándo|dónde|cuál|quién|porqué', 2),
  word('más|también|después|antes|porque|todavía|así|aquí|allí|sólo|solo|ahora|entonces', 2),
  word('está|están|estás|estoy|estamos|estuvo|estaba|estaban', 2),
  word('haber|tener|hacer|dijo|hizo|tuvo|hubo|sido|hecho|tengo|tiene|tienen|puedo|puede|pueden|quiero|quiere', 2),
  word('será|sería|serán|sean|hayan|fue|fueron|soy|eres', 1),
  word('cliente|clientes|cuenta|cuentas|pedido|pedidos|prueba|pruebas|errores|gracias|bueno|nuevo|nueva|mismo|misma', 2),
  word('día|días|año|años|mañana|noche|hoy|semana', 1),
  word('con|sin|hacia|hasta|desde|durante|según|para', 1),
  word('aunque|pues|mientras|siempre|nunca|jamás|cuando|donde|como', 1),
];

// ---------------------------------------------------------------------------
// Catalan-distinctive markers (vs Spanish and other Romance languages).
// ---------------------------------------------------------------------------
const CATALAN: Marker[] = [
  raw('[àèò]', 2), // grave accents: Catalan (or Italian, handled below)
  raw('l·l', 3),
  raw(`(?<![${L}])(?:l|d|s|m|t|n)['’][${L}]`, 1), // l'home, d'aquí, s'ha…
  word('amb|però|perquè|només|també|molt|molts|molta|moltes|gaire|gaires', 3),
  word('més|doncs|encara|aleshores|llavors|ara|avui|ahir|demà|sempre|mai|res|ningú|cap', 2),
  word("hi ha|n'hi ha|no hi ha|hi havia", 3),
  word('els|les|uns|unes|nostre|nostra|nostres|vostre|vostra|vostres|seu|seva|seus|seves', 1),
  word('jo|nosaltres|vosaltres|ells|elles', 2),
  word('aquest|aquesta|aquests|aquestes|aquell|aquella|aquells|aquelles|això|allò|aquí|allà', 2),
  word('és|sóc|som|sou|estem|esteu|estan|està|estàs|estic|eren|serà', 2),
  word('fer|fet|feia|faig|fem|feu|tenir|tinc|tens|té|tenim|teniu|tenen|anar|vaig|anem|aneu', 2),
  word('què|qui|quan|on|com|quin|quina|quins|quines', 1),
  word('dels|als|pel|pels|per|sense|fins|cap a', 1),
  word('bon dia|bona tarda|bona nit|moltes gràcies|gràcies|si us plau|adéu', 3),
  word('són|ens|ho|vostè|vostès|tots|totes|dema|demà|dilluns|dimarts|dimecres|dijous|divendres|dissabte|diumenge', 2),
  word('noi|noia|nois|noies|gent|feina|setmana|vuit|nou|deu|onze|dotze', 1),
  word('puguis|tinguis|facis|vulguis|diguis|siguis|vinguis|vingui|porti|sigui|pugui|tingui|faci', 2),
];

// ---------------------------------------------------------------------------
// Other languages — short, highly distinctive function words only.
// ---------------------------------------------------------------------------
const OTHER: Record<'en' | 'fr' | 'it' | 'pt' | 'de', Marker[]> = {
  en: [
    word('the|and|is|are|was|were|be|been|of|to|in|that|this|with|for|you|it|have|not|but|what|which|would|could|should|there|their|they|will|just|about|from|your|my|we', 1),
    word("i'm|don't|it's|can't|won't|isn't|didn't|i'll|you're", 3),
  ],
  fr: [
    // Never words shared with Catalan (les, des, et, que, qui, tu, pas, on,
    // elles…): ordinary Catalan was being classified as French.
    word("le|du|est|sont|une|dans|pour|avec|sur|nous|vous|ils|mais|ou|où|être|avoir|très|cette|ces|aussi|je|il|ne|au|aux|ça|bonjour|merci|c'est|n'est|j'ai|qu'il|aujourd'hui", 1),
    raw('[êâîûôœç]', 1),
  ],
  it: [
    word('il|gli|della|delle|degli|che|non|sono|è|uno|questo|questa|perché|anche|molto|ciao|grazie|essere|fare|dove|quando|come|io|lui|lei|noi|voi|loro', 1),
  ],
  pt: [
    word('não|são|uma|isso|isto|muito|também|você|vocês|obrigado|obrigada|está|estão|pelo|pela|nós|ele|ela|eles|elas|então|já|mais', 1),
    raw('[ãõ]', 3),
  ],
  de: [
    word('der|die|das|und|ist|nicht|ich|du|sie|wir|ihr|mit|auf|für|von|zu|ein|eine|einen|dem|den|auch|aber|oder|wenn|sehr|danke|bitte|heute', 1),
    raw('[äöüß]', 2),
  ],
};

// ---------------------------------------------------------------------------
// Catalan sub-dialect markers (only consulted if the text is Catalan).
// ---------------------------------------------------------------------------
const VALENCIAN: Marker[] = [
  word('hui', 2),
  word('este|esta|estos|estes|açò', 1),
  word('eixe|eixa|eixos|eixes', 2),
  word('xiquet|xiqueta|xiquets|xiquetes|xicot|xicota|xicots|xicotes|xicotet|xicoteta', 2),
  word('meua|teua|seua|meues|teues|seues', 2),
  word('vore|eixir|eixim|ix|iscam|agarrar|arreplegar|espill|melic|corfa|creïlla|dacsa|bresquilla', 1),
  word('siga|sigues|siguen|puga|pugues|puguen|tinga|tingues|tinguen|faça|faces|facen|haja|hages|hagen|estiga|estigues|estiguen|vinga|vingues|vinguen|isca', 2),
  word('sancer|sancera|matalaf|matalafs|huit|dènou|devuit|deneu|setze', 1),
  word('mosatros|nosatres|vosatres', 3),
];

const BALEARIC: Marker[] = [
  word('noltros|voltros|vatros', 3),
  word('atlot|atlota|atlots|atlotes|al·lot|al·lota|al·lots|al·lotes|nin|nina|nins|nines', 3),
  word('qualcú|qualcun|qualcuna|qualque|qualques|idò|endemés|devers|davers|xerrar|xerram|xerrau|cercar', 2),
  word('estam|anam|feim|deim|veim|pensam|parlam|tornam|cercam|sabem', 2),
  word('estau|anau|feis|deis|veis|pensau|parlau|tornau|cercau|xerrau|venis', 2),
  raw(`(?<![${L}])[${L}]+àrem(?![${L}])`, 2), // anàrem, parlàrem
  // Salat articles. Only `ses`/`sa` + lowercase noun and contracted `des`/`as`.
  // `es`/`s'` are left out on purpose: they are the everyday reflexive pronoun
  // in central Catalan ("es diu", "s'ha fet") and used to flip central texts
  // to Balearic. `es` + noun is counted below, excluding common verbs.
  word('ses', 2),
  raw(`(?<![${L}])sa\\s+(?=[a-zàèéíòóúïüç])`, 1),
  raw(`(?<![${L}])(?:des|as|amb es|per es|a es|de es|tots es|totes ses)\\s+(?=[a-zàèéíòóúïüç])`, 1),
  {
    re: new RegExp(
      `(?<![${L}'’])es\\s+(?!(?:va|van|vas|vam|pot|poden|fa|fan|diu|diuen|troba|troben|tracta|considera|refereix|veu|veuen|sent|queda|queden|posa|posen|deu|deuen|havia|havien|vol|volen|sol|solen|converteix|presenta|mostra|utilitza|usa|pugui|puguin|faci|facin|digui|diguin|vegi|vegin|trobi|trobin|quedi|quedin|produeix|produeixen|coneix|anomena|anomenen|dona|donen|dedica|basa|basen|celebra|celebren|manté|mantenen|obre|tanca|desenvolupa|necessita|espera|esperen|creu|nota|nota|sap|saben|feia|feien|podia|podien|tractava|trobava|trobaven|deia|deien|veia|veien|dirà|farà|faran|podrà|podran|tindrà|hauria|podria|haurien|podrien|és|una|un|el|la|els|les|en|de|que|a|i|o|ha|han)(?![${L}]))[a-zàèéíòóúïüç]`,
      'giu',
    ),
    w: 1,
  },
];

const NEUTRAL_THRESHOLD = 3;
const RATIO_THRESHOLD = 1.8;
const ES_FLOOR = 3;
const ES_DOMINANCE = 1.5;
const OTHER_MIN_RATIO = 0.18; // share of tokens that are stop-words of that language
const OTHER_DOMINANCE = 1.3;

/** Below this length the guess is unreliable; callers fall back to defaults. */
export const MIN_DETECT_LEN = 30;

function score(text: string, markers: Marker[]): number {
  let s = 0;
  for (const m of markers) {
    if (m.w === 0) continue;
    m.re.lastIndex = 0;
    const matches = text.match(m.re);
    if (matches) s += matches.length * m.w;
  }
  return s;
}

function countWords(text: string): number {
  const m = text.match(new RegExp(`[${L}]+`, 'gu'));
  return m ? m.length : 0;
}

export type DetectedLang = 'ca' | 'es' | 'en' | 'fr' | 'it' | 'pt' | 'de' | 'unknown';

export interface LanguageGuess {
  lang: DetectedLang;
  /** Catalan sub-variant when lang = 'ca' (otherwise 'ca-ES'). */
  caVariant: Exclude<ResolvedVariant, 'es'>;
  scores: { va: number; ba: number; es: number; ca: number; other: number };
}

/** Strip things that are never prose: URLs, e-mails, @mentions, #tags, code. */
function prose(text: string): string {
  return text
    .replace(/https?:\/\/\S+|www\.\S+/gi, ' ')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, ' ')
    .replace(/[@#][\w.-]+/g, ' ')
    .replace(/`[^`]*`/g, ' ');
}

export function detectLanguage(input: string): LanguageGuess {
  const text = prose(input);
  const empty = { va: 0, ba: 0, es: 0, ca: 0, other: 0 };
  if (text.trim().length < MIN_DETECT_LEN) {
    return { lang: 'unknown', caVariant: 'ca-ES', scores: empty };
  }

  const es = score(text, SPANISH);
  const ca = score(text, CATALAN);

  // Other languages: ratio of distinctive stop-words over all words.
  const words = Math.max(1, countWords(text));
  let bestOther: DetectedLang = 'unknown';
  let bestOtherRatio = 0;
  for (const [lang, markers] of Object.entries(OTHER) as [keyof typeof OTHER, Marker[]][]) {
    const r = score(text, markers) / words;
    if (r > bestOtherRatio) {
      bestOtherRatio = r;
      bestOther = lang;
    }
  }
  const caRatio = ca / words;
  const esRatio = es / words;
  if (
    bestOtherRatio >= OTHER_MIN_RATIO &&
    bestOtherRatio > Math.max(caRatio, esRatio) * OTHER_DOMINANCE
  ) {
    // Real Catalan evidence too (accents, l·l, Catalan-only words): don't
    // decide locally, let the caller ask the server (fastText) instead of
    // checking possibly-Catalan text as another language.
    if (ca >= 4 && caRatio >= bestOtherRatio) {
      return { lang: 'unknown', caVariant: 'ca-ES', scores: { ...empty, es, ca, other: bestOtherRatio } };
    }
    return { lang: bestOther, caVariant: 'ca-ES', scores: { ...empty, es, ca, other: bestOtherRatio } };
  }

  if (es >= ES_FLOOR && es > ca * ES_DOMINANCE) {
    return { lang: 'es', caVariant: 'ca-ES', scores: { ...empty, es, ca, other: bestOtherRatio } };
  }
  if (ca < 2 && es < ES_FLOOR && !(ca > 0 && es === 0 && bestOtherRatio < 0.06)) {
    // No real signal either way (e.g. lists of names, codes, other languages).
    // A weak Catalan hint with no Spanish and no other-language evidence at
    // all still counts as Catalan (short chat messages).
    return { lang: 'unknown', caVariant: 'ca-ES', scores: { ...empty, es, ca, other: bestOtherRatio } };
  }

  const va = score(text, VALENCIAN);
  const ba = score(text, BALEARIC);
  const scores = { va, ba, es, ca, other: bestOtherRatio };
  const subMax = Math.max(va, ba);
  let caVariant: LanguageGuess['caVariant'] = 'ca-ES';
  if (subMax >= NEUTRAL_THRESHOLD) {
    if (va > ba && va >= ba * RATIO_THRESHOLD) caVariant = 'ca-ES-valencia';
    else if (ba > va && ba >= va * RATIO_THRESHOLD) caVariant = 'ca-ES-balear';
  }
  return { lang: 'ca', caVariant, scores };
}

export interface DetectResult {
  variant: ResolvedVariant;
  scores: { va: number; ba: number; es: number; ca: number };
}

/**
 * Back-compat helper: Catalan variant or Spanish. Anything that is not
 * clearly Spanish is treated as Catalan.
 */
export function detectVariant(text: string): DetectResult {
  const g = detectLanguage(text);
  const { va, ba, es, ca } = g.scores;
  return { variant: g.lang === 'es' ? 'es' : g.caVariant, scores: { va, ba, es, ca } };
}
