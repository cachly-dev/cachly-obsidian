import { parseExport, type Lesson } from './lessons';

/** Die Form, die `requestUrl` aus der Obsidian-API und der Adapter im Probelauf gemeinsam haben. */
export interface HttpRequest {
  url: string;
  method: 'GET';
  headers: Record<string, string>;
  throw: false;
}
export interface HttpResponse {
  status: number;
  json: unknown;
}
export type RequestFn = (req: HttpRequest) => Promise<HttpResponse>;

export const DEFAULT_BASE_URL = 'https://api.cachly.dev';

export interface ApiSettings {
  baseUrl: string;
  apiKey: string;
  instanceId: string;
}

export function normalizeBaseUrl(raw: string): string {
  const v = (raw.trim() || DEFAULT_BASE_URL).replace(/\/+$/, '');
  if (!/^https:\/\//i.test(v) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(v)) {
    throw new Error('The base URL must start with https://.');
  }
  return v;
}

/** Holt den ganzen Bestand. Fehlertexte nennen nie den Schluessel. */
export async function fetchLessons(
  request: RequestFn,
  s: ApiSettings,
): Promise<{ lessons: Lesson[]; complete: boolean; note?: string }> {
  if (!s.apiKey.trim()) throw new Error('Enter your cachly API key in the plugin settings.');
  if (!s.instanceId.trim()) throw new Error('Enter your Brain ID in the plugin settings.');
  const url = `${normalizeBaseUrl(s.baseUrl)}/api/v1/instances/${encodeURIComponent(s.instanceId.trim())}/export`;
  let res: HttpResponse;
  try {
    res = await request({ url, method: 'GET', headers: { Authorization: `Bearer ${s.apiKey.trim()}` }, throw: false });
  } catch {
    throw new Error('Could not reach cachly. Check your connection and the base URL.');
  }
  if (res.status === 401 || res.status === 403) throw new Error('cachly rejected the API key.');
  if (res.status === 404) throw new Error('Brain not found. Check the Brain ID.');
  if (res.status < 200 || res.status >= 300) throw new Error(`cachly answered with HTTP ${res.status}.`);
  return parseExport(res.json);
}
