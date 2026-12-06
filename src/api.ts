import { parseExport, type Lesson } from './lessons';
import { cachlyUrl, type LinkPlace } from './links';

/** Die Form, die `requestUrl` aus der Obsidian-API und der Adapter im Probelauf gemeinsam haben. */
export interface HttpRequest {
  url: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  /** Nur bei POST: JSON-Text. */
  body?: string;
  throw: false;
}
export interface HttpResponse {
  status: number;
  json: unknown;
  headers?: Record<string, string>;
}
export type RequestFn = (req: HttpRequest) => Promise<HttpResponse>;

export const DEFAULT_BASE_URL = 'https://api.cachly.dev';
/** Der Server liest bis zu 60 s; wir warten etwas laenger, dann geben wir auf. */
export const REQUEST_TIMEOUT_MS = 90_000;

export interface ApiSettings {
  baseUrl: string;
  apiKey: string;
  instanceId: string;
}

export interface Brain {
  id: string;
  name: string;
  status: string;
}

export type ProblemKind =
  | 'no-key'
  | 'bad-key-format'
  | 'key-rejected'
  | 'no-brain'
  | 'bad-brain-id'
  | 'brain-not-found'
  | 'no-brains'
  | 'rate-limited'
  | 'server'
  | 'network'
  | 'timeout'
  | 'bad-response'
  | 'refused'
  | 'bad-url';

/** Ein Fehler, der dem Nutzer sagt, was als Naechstes zu tun ist. Nennt nie den Schluessel. */
export class CachlyError extends Error {
  constructor(
    public readonly kind: ProblemKind,
    message: string,
    /** Hoechstens ein Link, mit Herkunft. */
    public readonly link?: { text: string; url: string },
  ) {
    super(message);
    this.name = 'CachlyError';
  }
}

const KEY_RE = /^cky_[A-Za-z0-9_-]{8,}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const QUOTES = /^["'`]+|["'`]+$/g;

/** Entfernt Anfuehrungszeichen, Leerraum und ein vorangestelltes "Bearer ". */
export function cleanKey(raw: string): string {
  return raw.trim().replace(/^bearer\s+/i, '').replace(QUOTES, '').trim();
}

export function isValidKey(raw: string): boolean {
  return KEY_RE.test(cleanKey(raw));
}

export function cleanInstanceId(raw: string): string {
  return raw.trim().replace(QUOTES, '').trim();
}

export function isValidInstanceId(raw: string): boolean {
  return UUID_RE.test(cleanInstanceId(raw));
}

export function normalizeBaseUrl(raw: string): string {
  const v = (raw.trim() || DEFAULT_BASE_URL).replace(/\/+$/, '');
  if (!/^https:\/\//i.test(v) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(v)) {
    throw new CachlyError('bad-url', 'The base URL must start with https://. Reset it to https://api.cachly.dev in the cachly settings.');
  }
  return v;
}

function link(text: string, path: '/setup-ai' | '/brains', place: LinkPlace = 'notice'): { text: string; url: string } {
  return { text, url: cachlyUrl(path, place) };
}

/** Prueft den Schluessel, bevor ein Netzaufruf geschieht. Gibt den bereinigten Schluessel zurueck. */
export function checkKey(raw: string, place: LinkPlace = 'notice'): string {
  const key = cleanKey(raw);
  if (!key) {
    throw new CachlyError('no-key', 'Step 1: get your free cachly API key, then paste it in the cachly settings.', link('Get a free key', '/setup-ai', place));
  }
  if (!KEY_RE.test(key)) {
    throw new CachlyError(
      'bad-key-format',
      'That does not look like a cachly API key. A key starts with cky_ and has no spaces.',
      link('Get your key', '/setup-ai', place),
    );
  }
  return key;
}

function wait(ms: number): Promise<void> {
  return new Promise((r) => window.setTimeout(r, ms));
}

interface CallTiming {
  timeoutMs: number;
  retryDelayMs: number;
}

interface CallInit {
  method?: 'GET' | 'POST';
  body?: string;
}

async function call(request: RequestFn, url: string, key: string, t: CallTiming, init: CallInit = {}): Promise<HttpResponse> {
  const post = init.method === 'POST';
  const once = async (): Promise<HttpResponse> => {
    let timer: number | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => reject(new CachlyError('timeout', 'cachly took too long to answer. Try again in a minute.')), t.timeoutMs);
    });
    try {
      const req: HttpRequest = post
        ? { url, method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: init.body ?? '', throw: false }
        : { url, method: 'GET', headers: { Authorization: `Bearer ${key}` }, throw: false };
      return await Promise.race([request(req), timeout]);
    } catch (e) {
      if (e instanceof CachlyError) throw e;
      throw new CachlyError('network', 'Could not reach cachly. Check your internet connection (and the base URL in the cachly settings).');
    } finally {
      if (timer !== undefined) window.clearTimeout(timer);
    }
  };
  // POST wird nie wiederholt: ohne Idempotenz-Schluessel koennte ein zweiter Versuch doppelt schreiben.
  if (post) return once();
  // Ein Wiederholungsversuch fuer Netzabriss und 502/503/504: die Abfrage liest nur.
  let res: HttpResponse;
  try {
    res = await once();
  } catch (e) {
    if (!(e instanceof CachlyError) || e.kind !== 'network') throw e;
    await wait(t.retryDelayMs);
    res = await once();
  }
  if (res.status === 502 || res.status === 503 || res.status === 504) {
    await wait(t.retryDelayMs);
    res = await once();
  }
  return res;
}

function retryAfter(res: HttpResponse): string {
  const h = res.headers ?? {};
  const k = Object.keys(h).find((x) => x.toLowerCase() === 'retry-after');
  const n = k ? Number(h[k]) : NaN;
  if (!Number.isFinite(n) || n <= 0) return 'a minute';
  return n < 90 ? `${Math.ceil(n)} seconds` : `${Math.ceil(n / 60)} minutes`;
}

/** Macht aus einer Fehlerantwort einen Fehler mit naechstem Schritt. */
function failFor(res: HttpResponse, what: 'list' | 'export' | 'push'): never {
  const s = res.status;
  if (s === 401 || s === 403) {
    throw new CachlyError(
      'key-rejected',
      s === 403
        ? what === 'push'
          ? 'This key is not allowed to add lessons to that Brain. Nothing was uploaded.'
          : 'This key is not allowed to read that Brain. Use a key from the account that owns it.'
        : 'cachly does not accept this key. It may be typed wrong, revoked or expired. Create a new key and paste it again.',
      link('Create a new key', '/setup-ai'),
    );
  }
  if (s === 404) {
    throw new CachlyError(
      'brain-not-found',
      what === 'export' ? 'That Brain does not exist (or was deleted). Pick your Brain again in the cachly settings.' : 'cachly did not find your account data.',
      link('See your Brains', '/brains'),
    );
  }
  if (s === 409 && what === 'push') {
    // Endgueltige Absage der API (Team-Thema, fremdes Ergebnis): ein neuer Versuch aendert nichts.
    const text = (res.json as { error?: unknown } | null)?.error;
    throw new CachlyError('refused', `cachly did not store this note: ${typeof text === 'string' && text.trim() ? text.trim() : 'another writer already stored a lesson under this topic.'}`);
  }
  if (s === 400 && what === 'push') {
    throw new CachlyError('bad-response', 'cachly did not accept this note (HTTP 400). Nothing was uploaded. Check the note format.');
  }
  if (s === 400) {
    throw new CachlyError('bad-brain-id', 'The Brain ID is not valid. Pick your Brain from the list in the cachly settings.');
  }
  if (s === 429) {
    throw new CachlyError('rate-limited', `cachly asks for a pause after too many tries. Wait ${retryAfter(res)}, then sync again.`);
  }
  if (s >= 500) {
    throw new CachlyError('server', `cachly is not available right now (HTTP ${s}). Nothing was changed. Try again in a few minutes.`);
  }
  throw new CachlyError('bad-response', `cachly answered with HTTP ${s}. Nothing was changed.`);
}

export interface CallOptions {
  timeoutMs?: number;
  retryDelayMs?: number;
}

function timing(o?: CallOptions): CallTiming {
  return { timeoutMs: o?.timeoutMs ?? REQUEST_TIMEOUT_MS, retryDelayMs: o?.retryDelayMs ?? 1500 };
}

/** Listet die Brains des Schluessels. Eine leere Liste ist kein Fehler. */
export async function fetchBrains(
  request: RequestFn,
  s: Pick<ApiSettings, 'baseUrl' | 'apiKey'>,
  o?: CallOptions,
  place: LinkPlace = 'notice',
): Promise<Brain[]> {
  const key = checkKey(s.apiKey, place);
  const res = await call(request, `${normalizeBaseUrl(s.baseUrl)}/api/v1/instances`, key, timing(o));
  if (res.status < 200 || res.status >= 300) failFor(res, 'list');
  const body = res.json as { data?: unknown } | null;
  const rows = body && Array.isArray(body.data) ? (body.data as unknown[]) : [];
  const out: Brain[] = [];
  for (const r of rows) {
    if (typeof r !== 'object' || r === null) continue;
    const row = r as Record<string, unknown>;
    if (typeof row.id !== 'string' || !UUID_RE.test(row.id)) continue;
    out.push({
      id: row.id,
      name: typeof row.name === 'string' && row.name.trim() ? row.name.trim() : 'Unnamed Brain',
      status: typeof row.status === 'string' ? row.status : '',
    });
  }
  return out;
}

/** Holt den ganzen Bestand. Fehlertexte nennen nie den Schluessel. */
export async function fetchLessons(
  request: RequestFn,
  s: ApiSettings,
  o?: CallOptions,
): Promise<{ lessons: Lesson[]; complete: boolean; note?: string }> {
  const key = checkKey(s.apiKey);
  const id = cleanInstanceId(s.instanceId);
  if (!id) {
    throw new CachlyError('no-brain', 'Step 2: pick your Brain in the cachly settings. If you have none yet, create one first.', link('Create a Brain', '/brains'));
  }
  if (!UUID_RE.test(id)) {
    throw new CachlyError('bad-brain-id', 'The Brain ID is not valid. Pick your Brain from the list in the cachly settings.');
  }
  const url = `${normalizeBaseUrl(s.baseUrl)}/api/v1/instances/${encodeURIComponent(id)}/export`;
  const res = await call(request, url, key, timing(o));
  if (res.status < 200 || res.status >= 300) failFor(res, 'export');
  try {
    return parseExport(res.json);
  } catch {
    throw new CachlyError('bad-response', 'cachly sent an answer the plugin cannot read. Update the plugin and try again.');
  }
}

/** Der Koerper von POST /instances/:id/learn (Feldnamen wie LearnRequest im Server). */
export interface LearnPayload {
  topic: string;
  outcome: string;
  what_worked: string;
  what_failed?: string;
  severity?: string;
  tags: string[];
  file_paths?: string[];
  visibility: 'team' | 'private';
  source: string;
  author?: string;
}

/** Schickt eine Lektion ins Brain. Ein Versuch, kein Wiederholen. */
export async function pushLesson(
  request: RequestFn,
  s: ApiSettings,
  payload: LearnPayload,
  o?: CallOptions,
): Promise<{ proposed: boolean }> {
  const key = checkKey(s.apiKey);
  const id = cleanInstanceId(s.instanceId);
  if (!id) {
    throw new CachlyError('no-brain', 'Step 2: pick your Brain in the cachly settings. If you have none yet, create one first.', link('Create a Brain', '/brains'));
  }
  if (!UUID_RE.test(id)) {
    throw new CachlyError('bad-brain-id', 'The Brain ID is not valid. Pick your Brain from the list in the cachly settings.');
  }
  const url = `${normalizeBaseUrl(s.baseUrl)}/api/v1/instances/${encodeURIComponent(id)}/learn`;
  const res = await call(request, url, key, timing(o), { method: 'POST', body: JSON.stringify(payload) });
  if (res.status < 200 || res.status >= 300) failFor(res, 'push');
  const body = res.json as { proposed?: unknown } | null;
  return { proposed: !!body && body.proposed === true };
}
