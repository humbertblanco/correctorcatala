import { check as apiCheck, HttpError, NetworkError, TimeoutError, type CheckParams } from './api';
import { buildBatches, distribute, mergeUnits, splitUnits, type Unit } from './checker';
import { LruCache } from './cache';
import type { CheckErrorReason, CheckLanguage, LtMatch, LtResponse, Stats } from './types';

export class CheckFailure extends Error {
  constructor(
    public reason: CheckErrorReason,
    public retryAfterMs?: number,
    public status?: number,
  ) {
    super(reason);
    this.name = 'CheckFailure';
  }
}

export interface CheckRequest {
  serverUrl: string;
  text: string;
  language: CheckLanguage;
  preferredVariants?: string;
  picky: boolean;
}

export interface CheckOutcome {
  matches: LtMatch[];
  /** Language code LanguageTool used (the detected one when language = auto). */
  language: string;
}

type CheckFn = (p: CheckParams) => Promise<LtResponse>;

const MAX_PARALLEL_BATCHES = 2;
const BASE_BACKOFF_MS = 2_000;
const MAX_BACKOFF_MS = 30_000;
const MIN_RETRY_MS = 500;

/**
 * Talks to LanguageTool for the background worker:
 * - paragraph-level cache (only changed lines hit the network),
 * - in-flight de-duplication (two editors / two keystrokes asking for the
 *   same paragraph share one request),
 * - global cool-down after HTTP 429, honouring Retry-After.
 */
export class CheckService {
  private cache = new LruCache<LtMatch[]>(1500);
  /** Whole-text `auto` results: matches and the detected language together. */
  private autoCache = new LruCache<CheckOutcome>(300);
  private inflight = new Map<string, Promise<LtMatch[]>>();
  private cooldownUntil = 0;
  private consecutive429 = 0;
  readonly stats: Stats = { requests: 0, cacheHits: 0, errors: 0 };

  constructor(
    private readonly doCheck: CheckFn = apiCheck,
    private readonly now: () => number = Date.now,
  ) {}

  async run(req: CheckRequest): Promise<CheckOutcome> {
    if (!req.text.trim()) return { matches: [], language: req.language };
    if (req.language === 'auto') return this.runWhole(req);

    const units = splitUnits(req.text);
    const keys = units.map(u => this.key(req, u.text));
    const perUnit: (LtMatch[] | Promise<LtMatch[]> | null)[] = keys.map(k => {
      const hit = this.cache.get(k);
      if (hit) {
        this.stats.cacheHits++;
        return hit;
      }
      return this.inflight.get(k) ?? null;
    });

    const missing: { unit: Unit; key: string; idx: number }[] = [];
    perUnit.forEach((v, idx) => {
      if (v === null) missing.push({ unit: units[idx]!, key: keys[idx]!, idx });
    });

    if (missing.length > 0) {
      this.assertNotCoolingDown();
      const batches = buildBatches(missing.map(m => m.unit));
      let cursor = 0;
      for (const batch of batches) {
        const slice = missing.slice(cursor, cursor + batch.units.length);
        cursor += batch.units.length;
        const batchPromise = this.limit(() => this.request({ ...req, text: batch.text })).then(resp =>
          distribute(batch, resp.matches ?? []),
        );
        slice.forEach((m, i) => {
          const p = batchPromise.then(per => {
            const ms = per[i] ?? [];
            this.cache.set(m.key, ms);
            return ms;
          });
          // Swallow here; the awaited copy below rethrows.
          p.catch(() => {}).finally(() => this.inflight.delete(m.key));
          this.inflight.set(m.key, p);
          perUnit[m.idx] = p;
        });
      }
    }

    const resolved = await Promise.all(perUnit.map(v => v ?? []));
    return { matches: mergeUnits(units, resolved), language: req.language };
  }

  /** `auto` needs the whole text so the server can detect the language. */
  private async runWhole(req: CheckRequest): Promise<CheckOutcome> {
    const key = this.key(req, req.text);
    const hit = this.autoCache.get(key);
    if (hit) {
      this.stats.cacheHits++;
      return hit;
    }
    this.assertNotCoolingDown();
    const resp = await this.limit(() => this.request(req));
    const outcome: CheckOutcome = { matches: resp.matches ?? [], language: resp.language.code };
    this.autoCache.set(key, outcome);
    return outcome;
  }

  private key(req: CheckRequest, text: string): string {
    const pv = req.language === 'auto' ? `/${req.preferredVariants ?? ''}` : '';
    return `${req.serverUrl}|${req.language}${pv}|${req.picky ? 'p' : 'd'}|${text}`;
  }

  private assertNotCoolingDown(): void {
    const wait = this.cooldownUntil - this.now();
    if (wait > 0) throw new CheckFailure('rate-limit', wait, 429);
  }

  private async request(req: CheckRequest): Promise<LtResponse> {
    this.assertNotCoolingDown();
    this.stats.requests++;
    const t0 = this.now();
    try {
      const params: CheckParams = {
        serverUrl: req.serverUrl,
        text: req.text,
        language: req.language,
        picky: req.picky,
      };
      if (req.preferredVariants) params.preferredVariants = req.preferredVariants;
      const resp = await this.doCheck(params);
      this.consecutive429 = 0;
      this.stats.lastLatencyMs = this.now() - t0;
      delete this.stats.lastError;
      return resp;
    } catch (err) {
      throw this.toFailure(err);
    }
  }

  private toFailure(err: unknown): CheckFailure {
    this.stats.errors++;
    let f: CheckFailure;
    if (err instanceof HttpError) {
      if (err.status === 429) {
        this.consecutive429++;
        const backoff = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** (this.consecutive429 - 1));
        // The server knows best: honour Retry-After when present (with a small
        // floor), and fall back to exponential backoff only without it.
        const wait = err.retryAfterMs !== undefined ? Math.max(MIN_RETRY_MS, err.retryAfterMs) : backoff;
        this.cooldownUntil = this.now() + wait;
        this.stats.rateLimitedUntil = this.cooldownUntil;
        f = new CheckFailure('rate-limit', wait, 429);
      } else if (err.status === 503 && err.retryAfterMs !== undefined) {
        // Overloaded (nginx answers 503 + Retry-After when LT is down or its
        // queue is full): every tab backs off together, like for a 429.
        const wait = Math.max(MIN_RETRY_MS, err.retryAfterMs);
        this.cooldownUntil = this.now() + wait;
        this.stats.rateLimitedUntil = this.cooldownUntil;
        f = new CheckFailure('server', wait, err.status);
      } else if (err.status >= 500) {
        f = new CheckFailure('server', undefined, err.status);
      } else {
        f = new CheckFailure('unknown', undefined, err.status);
      }
    } else if (err instanceof TimeoutError) {
      f = new CheckFailure('timeout');
    } else if (err instanceof NetworkError) {
      f = new CheckFailure('network');
    } else if (err instanceof CheckFailure) {
      f = err;
    } else {
      f = new CheckFailure('unknown');
    }
    this.stats.lastError = f.reason;
    return f;
  }

  // Simple semaphore so a huge paste doesn't fire 10 requests at once.
  private active = 0;
  private queue: (() => void)[] = [];
  private async limit<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= MAX_PARALLEL_BATCHES) {
      await new Promise<void>(resolve => this.queue.push(resolve));
    }
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.queue.shift()?.();
    }
  }

  clearCache(): void {
    this.cache.clear();
    this.autoCache.clear();
  }
}
