import type { LtMatch } from './types';

/**
 * Paragraph-level incremental checking.
 *
 * The editor text is split into lines ("units"). Each unit is checked — and
 * cached — on its own, so typing in one paragraph of a long text only sends
 * that paragraph to the server. Units that still need a check are packed
 * into as few requests as possible, separated by a blank line so
 * LanguageTool treats each one as an independent paragraph; the returned
 * matches are then split back per unit.
 */

export interface Unit {
  /** Offset of the unit inside the full text. */
  start: number;
  text: string;
}

/** Separator between units inside one request: a paragraph break for LT. */
export const UNIT_SEPARATOR = '\n\n';

/** Split on line breaks; whitespace-only lines are not worth checking. */
export function splitUnits(text: string): Unit[] {
  const out: Unit[] = [];
  let start = 0;
  for (let i = 0; i <= text.length; i++) {
    if (i === text.length || text.charCodeAt(i) === 10 /* \n */) {
      const line = text.slice(start, i);
      if (line.trim().length > 0) out.push({ start, text: line });
      start = i + 1;
    }
  }
  return out;
}

export interface Batch {
  text: string;
  /** Offset of each unit inside `text`, same order as `units`. */
  starts: number[];
  units: Unit[];
}

/** Pack units into batches of at most `maxChars` (a single longer unit gets its own batch). */
export function buildBatches(units: Unit[], maxChars = 12_000): Batch[] {
  const batches: Batch[] = [];
  let cur: Batch | null = null;
  for (const u of units) {
    const extra = (cur && cur.units.length > 0 ? UNIT_SEPARATOR.length : 0) + u.text.length;
    if (!cur || (cur.units.length > 0 && cur.text.length + extra > maxChars)) {
      cur = { text: '', starts: [], units: [] };
      batches.push(cur);
    }
    if (cur.units.length > 0) cur.text += UNIT_SEPARATOR;
    cur.starts.push(cur.text.length);
    cur.text += u.text;
    cur.units.push(u);
  }
  return batches;
}

/**
 * Split the matches of one batch back per unit, with offsets relative to
 * the unit. Matches that straddle a separator (should not happen) are dropped.
 */
export function distribute(batch: Batch, matches: LtMatch[]): LtMatch[][] {
  const out: LtMatch[][] = batch.units.map(() => []);
  for (const m of matches) {
    const idx = unitIndexAt(batch.starts, m.offset);
    if (idx < 0) continue;
    const start = batch.starts[idx]!;
    const unit = batch.units[idx]!;
    const rel = m.offset - start;
    if (rel < 0 || rel + m.length > unit.text.length) continue;
    out[idx]!.push({ ...m, offset: rel });
  }
  return out;
}

function unitIndexAt(starts: number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid]! <= offset) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/** Re-base per-unit matches onto the full text. */
export function mergeUnits(units: Unit[], perUnit: LtMatch[][]): LtMatch[] {
  const out: LtMatch[] = [];
  units.forEach((u, i) => {
    for (const m of perUnit[i] ?? []) out.push({ ...m, offset: m.offset + u.start });
  });
  return out;
}

/**
 * Remove matches for words the user added to their dictionary or rules they
 * switched off. Dictionary comparison is case-insensitive on the exact span.
 */
export function filterMatches(
  matches: LtMatch[],
  text: string,
  dict: readonly string[],
  disabledRules: readonly string[],
): LtMatch[] {
  if (dict.length === 0 && disabledRules.length === 0) return matches;
  const words = new Set(dict.map(w => w.toLocaleLowerCase('ca')));
  const rules = new Set(disabledRules);
  return matches.filter(m => {
    if (rules.has(m.rule.id)) return false;
    if (words.size === 0) return true;
    const span = text.slice(m.offset, m.offset + m.length).toLocaleLowerCase('ca');
    return !words.has(span);
  });
}
