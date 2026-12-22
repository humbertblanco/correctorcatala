import type { CheckLanguage, LtResponse } from './types';

export class HttpError extends Error {
  constructor(
    public status: number,
    public retryAfterMs?: number,
  ) {
    super(`HTTP ${status}`);
    this.name = 'HttpError';
  }
}

export class NetworkError extends Error {
  constructor(message = 'network error') {
    super(message);
    this.name = 'NetworkError';
  }
}

export class TimeoutError extends Error {
  constructor() {
    super('timeout');
    this.name = 'TimeoutError';
  }
}

// Above LanguageTool's own check limit (maxCheckTimeMillis = 20 s): giving
// up earlier would abandon work the server keeps doing, and the retry would
// make it do it twice exactly when it is overloaded.
export const REQUEST_TIMEOUT_MS = 25_000;

export function trimTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

/** Parse a `Retry-After` header (seconds or HTTP date) into milliseconds. */
export function parseRetryAfter(value: string | null, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const secs = Number(value);
  if (Number.isFinite(secs) && secs >= 0) return Math.round(secs * 1000);
  const date = Date.parse(value);
  if (!Number.isNaN(date)) return Math.max(0, date - now);
  return undefined;
}

export interface CheckParams {
  serverUrl: string;
  text: string;
  language: CheckLanguage;
  /** Only used with language = 'auto'. */
  preferredVariants?: string;
  picky?: boolean;
  signal?: AbortSignal;
}

export async function check(p: CheckParams): Promise<LtResponse> {
  const body = new URLSearchParams();
  body.set('text', p.text);
  body.set('language', p.language);
  if (p.language === 'auto' && p.preferredVariants) body.set('preferredVariants', p.preferredVariants);
  if (p.picky) body.set('level', 'picky');

  const url = `${trimTrailingSlash(p.serverUrl)}/v2/check`;
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const signal = p.signal ? AbortSignal.any([p.signal, timeout]) : timeout;

  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      body,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      signal,
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    });
  } catch (err) {
    if (timeout.aborted) throw new TimeoutError();
    if ((err as Error).name === 'AbortError') throw err;
    throw new NetworkError((err as Error).message);
  }

  if (!res.ok) {
    throw new HttpError(res.status, parseRetryAfter(res.headers.get('Retry-After')));
  }
  return (await res.json()) as LtResponse;
}

export async function fetchLanguages(serverUrl: string): Promise<string[]> {
  const url = `${trimTrailingSlash(serverUrl)}/v2/languages`;
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), credentials: 'omit', cache: 'no-store' });
  } catch (err) {
    throw new NetworkError((err as Error).message);
  }
  if (!res.ok) throw new HttpError(res.status);
  const data = (await res.json()) as { longCode: string }[];
  return data.map(l => l.longCode);
}
