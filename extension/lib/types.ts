/** User-facing language choice. `auto` = detect per text. */
export type Variant = 'auto' | 'ca-ES' | 'ca-ES-valencia' | 'ca-ES-balear' | 'es';

/** Catalan + Spanish variants the user can pin explicitly. */
export type ResolvedVariant = Exclude<Variant, 'auto'>;

/**
 * Language actually sent to LanguageTool.
 * - one of the pinned variants above;
 * - another LT language code detected locally (`en-US`, `fr`, `it`, `pt-PT`, `de-DE`);
 * - `auto`: let the server's fastText model decide (unclear texts).
 */
export type CheckLanguage = ResolvedVariant | 'en-US' | 'fr' | 'it' | 'pt-PT' | 'de-DE' | 'auto';

export interface LtReplacement {
  value: string;
  shortDescription?: string;
}

export interface LtMatch {
  message: string;
  shortMessage?: string;
  replacements: LtReplacement[];
  offset: number;
  length: number;
  context: { text: string; offset: number; length: number };
  sentence: string;
  type?: { typeName?: string };
  rule: {
    id: string;
    subId?: string;
    description?: string;
    issueType?: string;
    category: { id: string; name: string };
    urls?: { value: string }[];
    isPremium?: boolean;
  };
}

export interface LtResponse {
  language: {
    name: string;
    code: string;
    detectedLanguage?: { name: string; code: string; confidence?: number };
  };
  matches: LtMatch[];
  software: { name: string; version: string };
}

/** How an error is drawn: red = spelling, amber = grammar, blue = style/typography. */
export type Severity = 'spelling' | 'grammar' | 'style';

/**
 * A match ready to be rendered by an editor adapter.
 * `offset`/`length` are relative to the adapter's own `getText()`.
 * `id` is stable for the lifetime of the match object (survives shifting).
 */
export interface DisplayMatch extends LtMatch {
  id: string;
  severity: Severity;
}

export interface Settings {
  enabled: boolean;
  variant: Variant;
  serverUrl: string;
  customDict: string[];
  disabledDomains: string[];
  perOriginVariant: Partial<Record<string, ResolvedVariant>>;
  /** Hostnames where the "this editor isn't supported" toast has been dismissed. */
  dismissedToasts: string[];
  /** LanguageTool rule ids the user switched off everywhere. */
  disabledRules: string[];
  /** LT `level=picky`: extra style/typography rules. */
  picky: boolean;
  /** Also check languages other than Catalan/Spanish (English, French…). */
  otherLanguages: boolean;
}

export type CheckErrorReason = 'network' | 'rate-limit' | 'timeout' | 'server' | 'unknown';

export type Message =
  | { type: 'check'; text: string; language: CheckLanguage; preferredVariants?: string; origin: string }
  | { type: 'check:result'; matches: LtMatch[]; language: string }
  | { type: 'check:error'; reason: CheckErrorReason; status?: number; retryAfterMs?: number }
  | { type: 'settings:get' }
  | { type: 'settings:get:result'; settings: Settings }
  | { type: 'settings:set'; patch: Partial<Settings> }
  | { type: 'settings:saved' }
  | { type: 'dict:add'; word: string }
  | { type: 'dict:added' }
  | { type: 'rule:disable'; ruleId: string }
  | { type: 'rule:disabled' }
  | { type: 'test:server'; serverUrl: string }
  | { type: 'test:server:result'; ok: boolean; languages?: string[]; error?: string; latencyMs?: number }
  | { type: 'stats:get' }
  | { type: 'stats:result'; stats: Stats };

/** Lightweight in-memory counters for the popup (never persisted, never sent). */
export interface Stats {
  requests: number;
  cacheHits: number;
  errors: number;
  lastError?: CheckErrorReason;
  lastLatencyMs?: number;
  rateLimitedUntil?: number;
}
