import type { DisplayMatch, LtMatch, Severity } from './types';

/** Underline colours per severity. Shared by both adapters and the card. */
export const SEVERITY_COLORS: Record<Severity, string> = {
  spelling: '#d0182f',
  grammar: '#d97706',
  style: '#2f6fdb',
};

/** CSS Custom Highlight names, one per severity (see contenteditable adapter). */
export const HIGHLIGHT_NAMES: Record<Severity, string> = {
  spelling: 'cc-spelling',
  grammar: 'cc-grammar',
  style: 'cc-style',
};

const SPELLING_CATEGORIES = new Set(['TYPOS', 'SPELLING']);
const GRAMMAR_CATEGORIES = new Set([
  'GRAMMAR',
  'CONFUSIONS',
  'CONFUSED_WORDS',
  'DIACRITICS',
  'APOSTROPHATION',
  'VERBS',
  'PREPOSITIONS',
  'CASING',
  'PUNCTUATION',
  'SEMANTICS',
  'COMPOUNDING',
]);

export function severityOf(m: LtMatch): Severity {
  const cat = m.rule.category?.id ?? '';
  const issue = m.rule.issueType ?? '';
  if (SPELLING_CATEGORIES.has(cat) || issue === 'misspelling' || m.rule.id.includes('MORFOLOGIK') || m.rule.id.includes('HUNSPELL')) {
    return 'spelling';
  }
  if (GRAMMAR_CATEGORIES.has(cat) || issue === 'grammar') return 'grammar';
  return 'style';
}

let idSeq = 0;

/** Attach a stable id and a severity to raw LT matches. */
export function toDisplayMatches(matches: LtMatch[]): DisplayMatch[] {
  return matches.map(m => ({ ...m, id: `m${++idSeq}`, severity: severityOf(m) }));
}

const SEVERITY_RANK: Record<Severity, number> = { spelling: 0, grammar: 1, style: 2 };

/**
 * Sort by offset and drop overlapping matches. When two overlap, the one that
 * starts first wins; on a tie, spelling beats grammar beats style, then the
 * shorter span wins (more precise).
 */
export function deoverlap<T extends DisplayMatch>(matches: T[]): T[] {
  const sorted = [...matches]
    .filter(m => m.length > 0 && m.offset >= 0)
    .sort(
      (a, b) =>
        a.offset - b.offset ||
        SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
        a.length - b.length,
    );
  const out: T[] = [];
  let lastEnd = -1;
  for (const m of sorted) {
    if (m.offset >= lastEnd) {
      out.push(m);
      lastEnd = m.offset + m.length;
    }
  }
  return out;
}

/**
 * Re-anchor matches computed for `oldText` onto `newText` without a server
 * round-trip, so underlines follow the words while the user types.
 *
 * Uses the common prefix/suffix of both strings to find the single edited
 * region. Matches fully before it keep their offset, matches fully after it
 * are shifted by the length delta, and matches touching it are dropped (they
 * will come back with the next check if still wrong).
 */
export function shiftMatches<T extends DisplayMatch>(oldText: string, newText: string, matches: T[]): T[] {
  if (oldText === newText || matches.length === 0) return matches;
  const minLen = Math.min(oldText.length, newText.length);
  let prefix = 0;
  while (prefix < minLen && oldText.charCodeAt(prefix) === newText.charCodeAt(prefix)) prefix++;
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    oldText.charCodeAt(oldText.length - 1 - suffix) === newText.charCodeAt(newText.length - 1 - suffix)
  ) {
    suffix++;
  }
  const oldEditEnd = oldText.length - suffix; // exclusive, old coords
  const newEditEnd = newText.length - suffix; // exclusive, new coords
  const delta = newText.length - oldText.length;

  // Did the edit add or remove word characters right at its start / end?
  // If so, a match glued to that side belongs to a word that just changed.
  const touchesStart =
    (prefix < newEditEnd && isWordChar(newText.charCodeAt(prefix))) ||
    (prefix < oldEditEnd && isWordChar(oldText.charCodeAt(prefix)));
  const touchesEnd =
    (newEditEnd > prefix && isWordChar(newText.charCodeAt(newEditEnd - 1))) ||
    (oldEditEnd > prefix && isWordChar(oldText.charCodeAt(oldEditEnd - 1)));

  const out: T[] = [];
  for (const m of matches) {
    const end = m.offset + m.length;
    if (end <= prefix) {
      if (end === prefix && touchesStart) continue;
      out.push(m);
    } else if (m.offset >= oldEditEnd) {
      if (m.offset === oldEditEnd && touchesEnd) continue;
      out.push(delta === 0 ? m : { ...m, offset: m.offset + delta });
    }
    // else: overlaps the edited region → drop.
  }
  return out;
}

function isWordChar(code: number): boolean {
  if (Number.isNaN(code)) return false;
  const ch = String.fromCharCode(code);
  return /[\p{L}\p{N}·'’-]/u.test(ch);
}

/** Key used for "ignore here": survives edits elsewhere in the text. */
export function ignoreKey(m: LtMatch, text: string): string {
  return `${m.rule.id}|${text.slice(m.offset, m.offset + m.length)}`;
}
