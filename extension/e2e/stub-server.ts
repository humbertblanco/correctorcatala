/**
 * Tiny LanguageTool look-alike for the end-to-end tests.
 *
 * - Serves `e2e/fixtures/*` at `/fixtures/...`.
 * - Answers `POST /v2/check` with LanguageTool-6.7-shaped JSON computed from
 *   the posted text (see RULES below), and `GET /v2/languages`.
 * - Records every request so tests can assert on what the extension sent.
 * - Can be armed to answer the next N checks with an error (429 +
 *   Retry-After by default), to delay check responses, or to hold them until
 *   released (deterministic "response still in flight" windows).
 *
 * Runs in-process inside the Playwright worker (see harness.ts). It can also
 * be started by hand to point a dev build at it:
 *
 *   node --experimental-strip-types e2e/stub-server.ts --port 8765
 *
 * Plain type-strippable TypeScript on purpose: no enums, no parameter
 * properties, only `node:` imports.
 */
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// ---------------------------------------------------------------------------
// LanguageTool response model (the subset the extension reads, plus the
// fields a real 6.7 server sends so shape-sensitive code is exercised).
// ---------------------------------------------------------------------------

export interface StubMatch {
  message: string;
  shortMessage: string;
  replacements: { value: string }[];
  offset: number;
  length: number;
  context: { text: string; offset: number; length: number };
  sentence: string;
  type: { typeName: string };
  rule: {
    id: string;
    description: string;
    issueType: string;
    category: { id: string; name: string };
    isPremium: boolean;
    confidence: number;
  };
  ignoreForIncompleteSentence: boolean;
  contextForSureMatch: number;
}

export interface StubCheckResponse {
  software: {
    name: string;
    version: string;
    buildDate: string;
    apiVersion: number;
    premium: boolean;
    premiumHint: string;
    status: string;
  };
  warnings: { incompleteResults: boolean };
  language: {
    name: string;
    code: string;
    detectedLanguage: { name: string; code: string; confidence: number; source: string };
  };
  matches: StubMatch[];
  sentenceRanges: [number, number][];
  extendedSentenceRanges: { from: number; to: number; detectedLanguages: { language: string; rate: number }[] }[];
}

const LANGUAGE_NAMES: Record<string, string> = {
  'ca-ES': 'Catalan',
  'ca-ES-valencia': 'Catalan (Valencian)',
  'ca-ES-balear': 'Catalan (Balearic)',
  ca: 'Catalan',
  es: 'Spanish',
  'es-ES': 'Spanish',
  'en-US': 'English (US)',
  'en-GB': 'English (GB)',
  fr: 'French',
  'fr-FR': 'French',
  it: 'Italian',
  'pt-PT': 'Portuguese (Portugal)',
  'de-DE': 'German (Germany)',
};

/** What `GET /v2/languages` returns (a realistic subset). */
export const LANGUAGES = [
  { name: 'Catalan', code: 'ca', longCode: 'ca-ES' },
  { name: 'Catalan (Valencian)', code: 'ca', longCode: 'ca-ES-valencia' },
  { name: 'Catalan (Balearic)', code: 'ca', longCode: 'ca-ES-balear' },
  { name: 'Spanish', code: 'es', longCode: 'es' },
  { name: 'Spanish (voseo)', code: 'es', longCode: 'es-AR' },
  { name: 'English (US)', code: 'en', longCode: 'en-US' },
  { name: 'English (GB)', code: 'en', longCode: 'en-GB' },
  { name: 'French', code: 'fr', longCode: 'fr' },
  { name: 'Italian', code: 'it', longCode: 'it' },
  { name: 'Portuguese (Portugal)', code: 'pt', longCode: 'pt-PT' },
  { name: 'German (Germany)', code: 'de', longCode: 'de-DE' },
];

// ---------------------------------------------------------------------------
// Rules. Word boundaries are Unicode-aware (JS `\b` is ASCII-only and would
// treat "à" as a boundary). Offsets are JS string indices = UTF-16 code
// units, which is also what LanguageTool (Java) reports.
// ---------------------------------------------------------------------------

const B = '(?<![\\p{L}\\p{N}_])'; // left word boundary
const E = '(?![\\p{L}\\p{N}_])'; // right word boundary

interface RuleSpec {
  re: RegExp;
  replacements: (found: string) => string[];
  message: string;
  shortMessage: string;
  ruleId: string;
  description: string;
  issueType: string;
  categoryId: string;
  categoryName: string;
  typeName: string;
}

function keepCase(found: string, lower: string): string {
  const first = found.charAt(0);
  return first !== first.toLowerCase() ? lower.charAt(0).toUpperCase() + lower.slice(1) : lower;
}

export const RULES: RuleSpec[] = [
  {
    re: new RegExp(`${B}aixo${E}`, 'giu'),
    replacements: f => [keepCase(f, 'això'), keepCase(f, 'eixo')],
    message: "S'ha trobat un possible error ortogràfic.",
    shortMessage: 'Error ortogràfic',
    ruleId: 'MORFOLOGIK_RULE_CA_ES',
    description: 'Possible error ortogràfic',
    issueType: 'misspelling',
    categoryId: 'TYPOS',
    categoryName: 'Possibles errors ortogràfics',
    typeName: 'UnknownWord',
  },
  {
    // "es" only when followed by " una": the diacritic "és" (verb).
    re: new RegExp(`${B}es(?= una${E})`, 'giu'),
    replacements: f => [keepCase(f, 'és')],
    message: 'Falta l’accent diacrític: «és» (forma del verb «ésser»).',
    shortMessage: 'Accent diacrític',
    ruleId: 'ES',
    description: 'Accents diacrítics: es/és',
    issueType: 'grammar',
    categoryId: 'DIACRITICS',
    categoryName: 'Diacrítics',
    typeName: 'Other',
  },
  {
    re: new RegExp(`${B}molt molt${E}`, 'giu'),
    replacements: f => [keepCase(f, 'molt')],
    message: 'Possible repetició: «molt molt».',
    shortMessage: 'Repetició',
    ruleId: 'REPETITIONS',
    description: 'Paraules repetides',
    issueType: 'style',
    categoryId: 'STYLE',
    categoryName: 'Estil',
    typeName: 'Hint',
  },
];

/**
 * Text that must never reach the server: two contenteditable lines glued
 * together ("<div>Hola</div><div>com…</div>" → "Holacom"). Counted, not
 * flagged.
 */
export const REGRESSION_NEEDLES = ['Holacom'];

function lineBounds(text: string, offset: number): [number, number] {
  const start = text.lastIndexOf('\n', offset - 1) + 1;
  const nl = text.indexOf('\n', offset);
  return [start, nl === -1 ? text.length : nl];
}

function makeContext(text: string, offset: number, length: number): StubMatch['context'] {
  const SIZE = 40;
  const start = Math.max(0, offset - SIZE);
  const end = Math.min(text.length, offset + length + SIZE);
  const pre = start > 0 ? '...' : '';
  const post = end < text.length ? '...' : '';
  return {
    text: (pre + text.slice(start, end) + post).replace(/\n/g, ' '),
    offset: offset - start + pre.length,
    length,
  };
}

/** Compute the stub's matches for `text`. Exported for unit checks. */
export function computeMatches(text: string): StubMatch[] {
  const out: StubMatch[] = [];
  for (const rule of RULES) {
    rule.re.lastIndex = 0;
    for (const m of text.matchAll(rule.re)) {
      const offset = m.index ?? 0;
      const found = m[0];
      const [ls, le] = lineBounds(text, offset);
      out.push({
        message: rule.message,
        shortMessage: rule.shortMessage,
        replacements: rule.replacements(found).map(value => ({ value })),
        offset,
        length: found.length,
        context: makeContext(text, offset, found.length),
        sentence: text.slice(ls, le).trim(),
        type: { typeName: rule.typeName },
        rule: {
          id: rule.ruleId,
          description: rule.description,
          issueType: rule.issueType,
          category: { id: rule.categoryId, name: rule.categoryName },
          isPremium: false,
          confidence: 0.9,
        },
        ignoreForIncompleteSentence: false,
        contextForSureMatch: 0,
      });
    }
  }
  return out.sort((a, b) => a.offset - b.offset || a.length - b.length);
}

function resolveLanguage(language: string, preferredVariants: string | undefined): string {
  if (language !== 'auto') return language;
  const preferred = (preferredVariants ?? '')
    .split(',')
    .map(s => s.trim())
    .find(s => s.startsWith('ca'));
  return preferred ?? 'ca-ES';
}

export function buildCheckResponse(text: string, language: string, preferredVariants?: string): StubCheckResponse {
  const code = resolveLanguage(language, preferredVariants);
  const name = LANGUAGE_NAMES[code] ?? code;
  const lines: [number, number][] = [];
  let start = 0;
  for (let i = 0; i <= text.length; i++) {
    if (i === text.length || text.charCodeAt(i) === 10) {
      if (i > start) lines.push([start, i]);
      start = i + 1;
    }
  }
  return {
    software: {
      name: 'LanguageTool',
      version: '6.7-stub',
      buildDate: '2025-10-01 00:00:00 +0000',
      apiVersion: 1,
      premium: false,
      premiumHint: 'You might be missing errors only the Premium version can find. Contact us at support<at>languagetoolplus.com.',
      status: '',
    },
    warnings: { incompleteResults: false },
    language: {
      name,
      code,
      detectedLanguage: { name, code, confidence: 0.99, source: 'stub' },
    },
    matches: computeMatches(text),
    sentenceRanges: lines,
    extendedSentenceRanges: lines.map(([from, to]) => ({
      from,
      to,
      detectedLanguages: [{ language: code.split('-')[0] ?? code, rate: 1 }],
    })),
  };
}

/**
 * LanguageTool's `data` parameter (annotated text). Returns the plain text
 * (text parts + interpretAs) and a map from plain index to original index so
 * offsets can be reported in the original (markup-included) coordinates.
 */
export function flattenAnnotated(data: string): { plain: string; toOriginal: number[]; originalLength: number } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  const items = (parsed as { annotation?: unknown }).annotation;
  if (!Array.isArray(items)) return null;
  let plain = '';
  const toOriginal: number[] = [];
  let orig = 0;
  for (const raw of items) {
    const it = raw as { text?: unknown; markup?: unknown; interpretAs?: unknown };
    if (typeof it.text === 'string') {
      for (let i = 0; i < it.text.length; i++) toOriginal.push(orig + i);
      plain += it.text;
      orig += it.text.length;
    } else if (typeof it.markup === 'string') {
      const interp = typeof it.interpretAs === 'string' ? it.interpretAs : '';
      for (let i = 0; i < interp.length; i++) toOriginal.push(orig);
      plain += interp;
      orig += it.markup.length;
    }
  }
  return { plain, toOriginal, originalLength: orig };
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

export interface RecordedRequest {
  /** 1-based, monotonically increasing. Use with `mark()` / `since`. */
  seq: number;
  time: number;
  method: string;
  /** Pathname, without query string. */
  path: string;
  kind: 'check' | 'languages' | 'fixture' | 'preflight' | 'other';
  origin: string | null;
  /** Query + form parameters merged (form wins). */
  params: Record<string, string>;
  /** For checks: the `language` parameter as sent. */
  language?: string;
  /** For checks: the checked text (`text`, or the flattened `data`). */
  text?: string;
  /** HTTP status we answered with (set once the response is written). */
  status?: number;
  respondedAt?: number;
}

export interface FailOptions {
  status?: number;
  /** Value of the Retry-After header; `null` omits it (bare 429, e.g. from LanguageTool itself). */
  retryAfter?: string | null;
}

export interface StartOptions {
  /** Interface to bind. Default 127.0.0.1 (never exposed to the LAN). */
  host?: string;
  /** 0 = random free port. */
  port?: number;
  fixturesDir?: string;
}

interface Waiter {
  pred: (r: RecordedRequest) => boolean;
  since: number;
  resolve: (r: RecordedRequest) => void;
}

const DEFAULT_FIXTURES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

export class StubServer {
  readonly port: number;
  readonly host: string;
  /** Base URL, e.g. http://127.0.0.1:53211 — use as the extension's serverUrl. */
  readonly url: string;
  readonly requests: RecordedRequest[] = [];
  /** Requests whose text contained a REGRESSION_NEEDLES entry (e.g. "Holacom"). */
  readonly regressions: RecordedRequest[] = [];

  private readonly server: http.Server;
  private readonly fixturesDir: string;
  private readonly events = new EventEmitter();
  private waiters: Waiter[] = [];
  private seq = 0;
  private failQueue: Required<FailOptions>[] = [];
  private delayMs = 0;
  private held = false;
  private heldResolvers: (() => void)[] = [];
  private answered = 0;

  private constructor(server: http.Server, port: number, host: string, fixturesDir: string) {
    this.server = server;
    this.port = port;
    this.host = host;
    this.url = `http://${host}:${port}`;
    this.fixturesDir = path.resolve(fixturesDir);
    this.events.setMaxListeners(100);
  }

  static async start(opts: StartOptions = {}): Promise<StubServer> {
    const host = opts.host ?? '127.0.0.1';
    const fixturesDir = opts.fixturesDir ?? DEFAULT_FIXTURES_DIR;
    let self: StubServer | null = null;
    const server = http.createServer((req, res) => {
      if (!self) {
        res.statusCode = 503;
        res.end();
        return;
      }
      self.handle(req, res).catch(err => {
        if (!res.headersSent) {
          res.statusCode = 500;
          res.end(String(err));
        } else {
          res.destroy();
        }
      });
    });
    server.keepAliveTimeout = 1_000;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(opts.port ?? 0, host, () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('stub server: no address');
    self = new StubServer(server, addr.port, host, fixturesDir);
    return self;
  }

  /**
   * URL of a fixture page. `host` lets a test load the same page from another
   * origin served by this same socket, e.g. `sentinel.localhost` (Chromium
   * resolves every *.localhost name to loopback).
   */
  fixtureUrl(file = 'editors.html', host?: string): string {
    return `http://${host ?? this.host}:${this.port}/fixtures/${file}`;
  }

  // ---- switches -----------------------------------------------------------

  /** Answer the next `n` checks with `status` (default 429, Retry-After: 1). */
  failNext(n: number, opts: FailOptions = {}): void {
    const rule = { status: opts.status ?? 429, retryAfter: opts.retryAfter === undefined ? '1' : opts.retryAfter };
    for (let i = 0; i < n; i++) this.failQueue.push({ ...rule });
  }

  /** Delay every subsequent check response by `ms` (0 = off). */
  setDelay(ms: number): void {
    this.delayMs = Math.max(0, ms);
  }

  /** Keep every check response pending until `release()`. */
  hold(): void {
    this.held = true;
  }

  /** Deliver every held response and stop holding. */
  release(): void {
    this.held = false;
    const pending = this.heldResolvers;
    this.heldResolvers = [];
    for (const r of pending) r();
  }

  /** Clear the log and every switch. */
  reset(): void {
    this.requests.length = 0;
    this.regressions.length = 0;
    this.failQueue = [];
    this.delayMs = 0;
    this.release();
    this.answered = 0;
  }

  // ---- inspection ---------------------------------------------------------

  /** Sequence number of the last recorded request; pass as `since`. */
  mark(): number {
    return this.seq;
  }

  checks(since = 0): RecordedRequest[] {
    return this.requests.filter(r => r.kind === 'check' && r.seq > since);
  }

  checkTexts(since = 0): string[] {
    return this.checks(since).map(r => r.text ?? '');
  }

  /** Checks answered with 200 so far. */
  get answeredChecks(): number {
    return this.answered;
  }

  /** Check responses currently waiting for `release()`. */
  get heldCount(): number {
    return this.heldResolvers.length;
  }

  /** Checks answered with the given status. */
  countStatus(status: number): number {
    return this.requests.filter(r => r.kind === 'check' && r.status === status).length;
  }

  /**
   * Resolve with the first check request (already received with seq > since,
   * or arriving later) matching `pred`. Event-driven: no polling.
   */
  waitForCheck(
    pred: (r: RecordedRequest) => boolean,
    opts: { since?: number; timeout?: number } = {},
  ): Promise<RecordedRequest> {
    const since = opts.since ?? 0;
    const timeout = opts.timeout ?? 10_000;
    const existing = this.checks(since).find(pred);
    if (existing) return Promise.resolve(existing);
    return new Promise<RecordedRequest>((resolve, reject) => {
      const waiter: Waiter = {
        pred,
        since,
        resolve: r => {
          clearTimeout(timer);
          resolve(r);
        },
      };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter(w => w !== waiter);
        const seen = this.checks(since)
          .map(r => `  #${r.seq} [${r.language}] ${JSON.stringify(r.text)}`)
          .join('\n');
        reject(new Error(`stub: no matching /v2/check within ${timeout} ms. Checks seen since #${since}:\n${seen || '  (none)'}`));
      }, timeout);
      this.waiters.push(waiter);
    });
  }

  /** Subscribe to every recorded request. Returns an unsubscribe function. */
  onRequest(cb: (r: RecordedRequest) => void): () => void {
    this.events.on('request', cb);
    return () => this.events.off('request', cb);
  }

  /** Human-readable dump of the log, for test attachments. */
  dump(): string {
    return JSON.stringify(this.requests, null, 2);
  }

  async close(): Promise<void> {
    this.release();
    for (const w of this.waiters) w.resolve = () => {};
    this.waiters = [];
    this.server.closeAllConnections();
    await new Promise<void>(resolve => this.server.close(() => resolve()));
  }

  // ---- request handling ---------------------------------------------------

  private record(r: Omit<RecordedRequest, 'seq' | 'time'>): RecordedRequest {
    const rec: RecordedRequest = { ...r, seq: ++this.seq, time: Date.now() };
    this.requests.push(rec);
    if (rec.kind === 'check') {
      const text = rec.text ?? '';
      if (REGRESSION_NEEDLES.some(n => text.includes(n))) this.regressions.push(rec);
      const matched = this.waiters.filter(w => rec.seq > w.since && w.pred(rec));
      this.waiters = this.waiters.filter(w => !matched.includes(w));
      for (const w of matched) w.resolve(rec);
    }
    this.events.emit('request', rec);
    return rec;
  }

  private cors(res: http.ServerResponse): void {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Expose-Headers', 'Retry-After');
    res.setHeader('Vary', 'Origin');
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://stub.invalid');
    const method = (req.method ?? 'GET').toUpperCase();
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : null;
    this.cors(res);

    if (method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', req.headers['access-control-request-headers'] ?? 'Content-Type');
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
      res.setHeader('Access-Control-Max-Age', '600');
      const rec = this.record({ method, path: url.pathname, kind: 'preflight', origin, params: {} });
      this.finish(res, rec, 204);
      return;
    }

    const params: Record<string, string> = {};
    for (const [k, v] of url.searchParams) params[k] = v;

    if (url.pathname === '/v2/check' || url.pathname === '/v2/check/') {
      if (method === 'POST') {
        const body = await readBody(req);
        const ctype = String(req.headers['content-type'] ?? '');
        if (ctype.includes('application/json')) {
          try {
            const obj = JSON.parse(body) as Record<string, unknown>;
            for (const [k, v] of Object.entries(obj)) params[k] = typeof v === 'string' ? v : JSON.stringify(v);
          } catch {
            /* fall through: treated as missing params */
          }
        } else {
          for (const [k, v] of new URLSearchParams(body)) params[k] = v;
        }
      }
      await this.handleCheck(res, method, url.pathname, origin, params);
      return;
    }

    if (url.pathname === '/v2/languages' || url.pathname === '/v2/languages/') {
      const rec = this.record({ method, path: url.pathname, kind: 'languages', origin, params });
      this.json(res, rec, 200, LANGUAGES);
      return;
    }

    if (url.pathname.startsWith('/fixtures/')) {
      const rec = this.record({ method, path: url.pathname, kind: 'fixture', origin, params });
      const rel = decodeURIComponent(url.pathname.slice('/fixtures/'.length));
      const file = path.resolve(this.fixturesDir, rel);
      if (!file.startsWith(this.fixturesDir + path.sep)) {
        this.finish(res, rec, 404, 'not found');
        return;
      }
      try {
        const data = await readFile(file);
        res.setHeader('Content-Type', CONTENT_TYPES[path.extname(file)] ?? 'application/octet-stream');
        res.setHeader('Cache-Control', 'no-store');
        this.finish(res, rec, 200, data);
      } catch {
        this.finish(res, rec, 404, 'not found');
      }
      return;
    }

    const rec = this.record({ method, path: url.pathname, kind: 'other', origin, params });
    if (url.pathname === '/favicon.ico') {
      this.finish(res, rec, 204);
      return;
    }
    this.finish(res, rec, 404, 'not found');
  }

  private async handleCheck(
    res: http.ServerResponse,
    method: string,
    pathname: string,
    origin: string | null,
    params: Record<string, string>,
  ): Promise<void> {
    let text: string | undefined = params.text;
    let annotated: ReturnType<typeof flattenAnnotated> = null;
    if (text === undefined && params.data !== undefined) {
      annotated = flattenAnnotated(params.data);
      text = annotated?.plain;
    }
    const base: Omit<RecordedRequest, 'seq' | 'time'> = { method, path: pathname, kind: 'check', origin, params };
    if (params.language !== undefined) base.language = params.language;
    if (text !== undefined) base.text = text;
    const rec = this.record(base);

    const fail = this.failQueue.shift();
    if (fail) {
      if (fail.retryAfter !== null) res.setHeader('Retry-After', fail.retryAfter);
      await this.gate();
      this.finish(res, rec, fail.status, fail.status === 429 ? 'Error: Too many requests (stub)' : `Error: ${fail.status} (stub)`);
      return;
    }
    if (method !== 'POST' && method !== 'GET') {
      this.finish(res, rec, 405, 'Error: method not allowed');
      return;
    }
    if (text === undefined) {
      this.finish(res, rec, 400, "Error: Missing 'text' or 'data' parameter");
      return;
    }
    if (!params.language) {
      this.finish(res, rec, 400, "Error: Missing 'language' parameter");
      return;
    }

    await this.gate();
    const body = buildCheckResponse(text, params.language, params.preferredVariants);
    if (annotated) {
      const map = annotated.toOriginal;
      for (const m of body.matches) {
        const start = map[m.offset] ?? m.offset;
        const lastPlain = m.offset + m.length - 1;
        const end = (map[lastPlain] ?? lastPlain) + 1;
        m.offset = start;
        m.length = end - start;
      }
    }
    this.answered++;
    this.json(res, rec, 200, body);
  }

  /** Apply the delay and hold switches. */
  private async gate(): Promise<void> {
    if (this.delayMs > 0) await new Promise(r => setTimeout(r, this.delayMs));
    if (this.held) await new Promise<void>(resolve => this.heldResolvers.push(resolve));
  }

  private json(res: http.ServerResponse, rec: RecordedRequest, status: number, body: unknown): void {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    this.finish(res, rec, status, JSON.stringify(body));
  }

  private finish(res: http.ServerResponse, rec: RecordedRequest, status: number, body?: string | Buffer): void {
    rec.status = status;
    rec.respondedAt = Date.now();
    if (res.destroyed) return;
    if (!res.hasHeader('Content-Type') && typeof body === 'string') {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    }
    res.statusCode = status;
    res.end(body);
  }
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// ---- manual mode -----------------------------------------------------------

async function main(): Promise<void> {
  const i = process.argv.indexOf('--port');
  const port = i > 0 ? Number(process.argv[i + 1]) : 8765;
  const stub = await StubServer.start({ port });
  console.log(`LanguageTool stub on ${stub.url} (fixtures at ${stub.url}/fixtures/editors.html)`);
  stub.onRequest(r => {
    if (r.kind === 'check') console.log(`#${r.seq} [${r.language}] ${JSON.stringify(r.text)}`);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
