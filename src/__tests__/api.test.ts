import { describe, expect, it } from 'vitest';
import { CachlyError, cleanKey, fetchBrains, fetchLessons, isValidInstanceId, isValidKey, normalizeBaseUrl, type RequestFn } from '../api';
import { brainHint, sanitizeSettings } from '../config';
import { cachlyUrl } from '../links';
import { cleanFolder, summaryNotice, syncLessons } from '../sync';
import { fileName, planSync, renderReadme, type Lesson } from '../lessons';

const KEY = 'cky_live_SECRETKEY1234';
const ID = '123e4567-e89b-42d3-a456-426614174000';
const s = { baseUrl: '', apiKey: KEY, instanceId: ID };
const fast = { retryDelayMs: 0, timeoutMs: 200 };
const ok = (json: unknown): RequestFn => async () => ({ status: 200, json });
const status = (n: number, headers?: Record<string, string>): RequestFn => async () => ({ status: n, json: null, headers });

async function problem(p: Promise<unknown>): Promise<CachlyError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(CachlyError);
    return e as CachlyError;
  }
  throw new Error('kein Fehler');
}

describe('Schluessel und IDs', () => {
  it('erkennt gueltige Schluessel und bereinigt Einfuegen', () => {
    expect(isValidKey(KEY)).toBe(true);
    expect(isValidKey(`  "${KEY}"\n`)).toBe(true);
    expect(isValidKey(`Bearer ${KEY}`)).toBe(true);
    expect(cleanKey(`Bearer ${KEY}`)).toBe(KEY);
    expect(isValidKey('sk-123456789')).toBe(false);
    expect(isValidKey('cky_ x')).toBe(false);
    expect(isValidKey('')).toBe(false);
  });
  it('erkennt UUIDs', () => {
    expect(isValidInstanceId(ID)).toBe(true);
    expect(isValidInstanceId('id-1')).toBe(false);
  });
  it('normalisiert die Basis-URL', () => {
    expect(normalizeBaseUrl('')).toBe('https://api.cachly.dev');
    expect(normalizeBaseUrl('https://x.test/')).toBe('https://x.test');
    expect(() => normalizeBaseUrl('http://evil.test')).toThrow(/https/);
    expect(normalizeBaseUrl('http://localhost:3001')).toBe('http://localhost:3001');
  });
});

describe('fetchLessons: Leerzustaende und Fehler', () => {
  it('ruft /export mit Bearer auf', async () => {
    let seen: { url: string; headers: Record<string, string> } | undefined;
    const r = await fetchLessons(async (req) => {
      seen = req;
      return { status: 200, json: { lessons: [{ topic: 'a' }], complete: true } };
    }, s);
    expect(seen!.url).toBe(`https://api.cachly.dev/api/v1/instances/${ID}/export`);
    expect(seen!.headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(r.lessons).toHaveLength(1);
  });
  it('kein Schluessel: sagt Schritt 1 mit Link und Herkunft', async () => {
    const e = await problem(fetchLessons(ok({}), { ...s, apiKey: '' }, fast));
    expect(e.kind).toBe('no-key');
    expect(e.link!.url).toContain('utm_source=obsidian&utm_medium=plugin&utm_campaign=notice');
  });
  it('falsche Schluesselform: kein Netzaufruf', async () => {
    let calls = 0;
    const e = await problem(
      fetchLessons(async () => {
        calls++;
        return { status: 200, json: {} };
      }, { ...s, apiKey: 'abc' }, fast),
    );
    expect(e.kind).toBe('bad-key-format');
    expect(calls).toBe(0);
  });
  it('Schluessel ok, kein Brain gewaehlt', async () => {
    const e = await problem(fetchLessons(ok({}), { ...s, instanceId: '' }, fast));
    expect(e.kind).toBe('no-brain');
    expect(e.link!.url).toContain('/brains?utm_source=obsidian');
  });
  it('kaputte Brain-ID: kein Netzaufruf', async () => {
    expect((await problem(fetchLessons(ok({}), { ...s, instanceId: 'id-1' }, fast))).kind).toBe('bad-brain-id');
  });
  it.each([
    [401, 'key-rejected'],
    [403, 'key-rejected'],
    [404, 'brain-not-found'],
    [400, 'bad-brain-id'],
    [429, 'rate-limited'],
    [500, 'server'],
    [503, 'server'],
    [418, 'bad-response'],
  ])('HTTP %i wird zu %s, ohne den Schluessel zu nennen', async (code, kind) => {
    const e = await problem(fetchLessons(status(code, { 'Retry-After': '30' }), s, fast));
    expect(e.kind).toBe(kind);
    expect(e.message).not.toContain('SECRETKEY');
  });
  it('429 nennt die Wartezeit', async () => {
    expect((await problem(fetchLessons(status(429, { 'retry-after': '30' }), s, fast))).message).toContain('30 seconds');
    expect((await problem(fetchLessons(status(429, { 'Retry-After': '300' }), s, fast))).message).toContain('5 minutes');
  });
  it('Netzfehler: ein zweiter Versuch, dann klare Meldung ohne Schluessel', async () => {
    let calls = 0;
    const e = await problem(
      fetchLessons(async () => {
        calls++;
        throw new Error(`boom ${KEY}`);
      }, s, fast),
    );
    expect(calls).toBe(2);
    expect(e.kind).toBe('network');
    expect(e.message).not.toContain('SECRETKEY');
  });
  it('Netzfehler, dann Erfolg', async () => {
    let calls = 0;
    const r = await fetchLessons(async () => {
      if (++calls === 1) throw new Error('weg');
      return { status: 200, json: { lessons: [] } };
    }, s, fast);
    expect(r.lessons).toEqual([]);
  });
  it('503 und dann 200 geht durch', async () => {
    let calls = 0;
    const r = await fetchLessons(async () => ({ status: ++calls === 1 ? 503 : 200, json: { lessons: [{ topic: 'x' }] } }), s, fast);
    expect(r.lessons).toHaveLength(1);
  });
  it('Zeitgrenze', async () => {
    const e = await problem(fetchLessons(() => new Promise(() => undefined), s, { retryDelayMs: 0, timeoutMs: 20 }));
    expect(e.kind).toBe('timeout');
  });
  it('Antwort ohne Objekt: bad-response', async () => {
    expect((await problem(fetchLessons(ok(null), s, fast))).kind).toBe('bad-response');
  });
});

describe('fetchBrains', () => {
  const row = (id: string, name?: string, st = 'running') => ({ id, name, status: st });
  it('liest Namen und ruft /instances', async () => {
    let url = '';
    const r = await fetchBrains(
      async (req) => {
        url = req.url;
        return { status: 200, json: { data: [row(ID, 'Mein Brain'), row('kaputt', 'x'), row('11111111-1111-1111-1111-111111111111', ' ', 'stopped')], count: 3 } };
      },
      s,
      fast,
    );
    expect(url).toBe('https://api.cachly.dev/api/v1/instances');
    expect(r).toEqual([
      { id: ID, name: 'Mein Brain', status: 'running' },
      { id: '11111111-1111-1111-1111-111111111111', name: 'Unnamed Brain', status: 'stopped' },
    ]);
  });
  it('leeres Konto ist eine leere Liste', async () => {
    expect(await fetchBrains(ok({ data: [], count: 0 }), s, fast)).toEqual([]);
    expect(await fetchBrains(ok({}), s, fast)).toEqual([]);
    expect(await fetchBrains(ok(null), s, fast)).toEqual([]);
  });
  it('401 und 500', async () => {
    expect((await problem(fetchBrains(status(401), s, fast))).kind).toBe('key-rejected');
    expect((await problem(fetchBrains(status(500), s, fast))).kind).toBe('server');
  });
  it('Link traegt den Ort', async () => {
    const e = await problem(fetchBrains(ok({}), { ...s, apiKey: '' }, fast, 'settings'));
    expect(e.link!.url).toContain('utm_campaign=settings');
  });
});

describe('Links', () => {
  it('jeder Link traegt die Herkunft', () => {
    expect(cachlyUrl('/setup-ai', 'readme')).toBe('https://cachly.dev/setup-ai?utm_source=obsidian&utm_medium=plugin&utm_campaign=readme');
    expect(cachlyUrl('/', 'manifest')).toBe('https://cachly.dev?utm_source=obsidian&utm_medium=plugin&utm_campaign=manifest');
  });
  it('die Notiz-Uebersicht im Vault verlinkt mit Herkunft', () => {
    const md = renderReadme({ lessons: [], syncedAt: new Date('2026-12-01T10:00:00Z'), archived: 0 });
    expect(md).toContain('utm_source=obsidian&utm_medium=plugin&utm_campaign=vault-readme');
  });
});

describe('Einstellungen', () => {
  it('bereinigt alte und kaputte Daten', () => {
    expect(sanitizeSettings(null).folder).toBe('cachly');
    const r = sanitizeSettings({ apiKey: ` "${KEY}" `, instanceId: 5, autoSyncMinutes: 7, folder: '  ', baseUrl: '' });
    expect(r).toMatchObject({ apiKey: KEY, instanceId: '', autoSyncMinutes: 0, folder: 'cachly', baseUrl: 'https://api.cachly.dev', welcomed: false });
    expect(sanitizeSettings({ autoSyncMinutes: 360 }).autoSyncMinutes).toBe(360);
    expect(sanitizeSettings({ autoSyncMinutes: '60' }).autoSyncMinutes).toBe(60);
  });
});

describe('Ordnernamen', () => {
  it('entfernt Zeichen, die auf Windows oder Handy nicht gehen', () => {
    expect(cleanFolder('Wissen: cachly?')).toBe('Wissen- cachly-');
    expect(cleanFolder('a/<b>/c')).toBe('a/-b-/c');
    expect(cleanFolder('.obsidian/x')).toBe('cachly');
    expect(cleanFolder('a/../b')).toBe('cachly');
    expect(cleanFolder('a//b/')).toBe('a/b');
    expect(cleanFolder('x.')).toBe('x');
  });
});

describe('Namenszusammenstoss', () => {
  const mk = (id: string): Lesson => ({ id, topic: 'gleich', filePaths: [], commands: [], tags: [] });
  it('zwei IDs mit gleichem Anfang und gleichem Thema bekommen verschiedene Dateien', () => {
    const a = mk('instance-abc-1');
    const b = mk('instance-abc-2');
    expect(fileName(a)).toBe(fileName(b));
    const plan = planSync({ folder: 'cachly', lessons: [a, b], existing: [], archiveMissing: true, today: '2026-12-01' });
    expect(new Set(plan.create.map((f) => f.path)).size).toBe(2);
    const again = planSync({ folder: 'cachly', lessons: [a, b], existing: plan.create, archiveMissing: true, today: '2026-12-01' });
    expect(again.unchanged).toHaveLength(2);
    expect(again.archive).toHaveLength(0);
  });
});

describe('Meldung nach dem Sync', () => {
  const base = { total: 0, created: 0, updated: 0, unchanged: 0, archived: 0, hubs: 0, hubsChanged: 0, complete: true };
  it('Brain ohne Lektionen: sagt, was zu tun ist, mit Link', () => {
    const m = summaryNotice(base);
    expect(m.text).toContain('no lessons yet');
    expect(m.link!.url).toContain('/setup-ai?utm_source=obsidian&utm_medium=plugin&utm_campaign=notice');
  });
  it('schlafendes Brain: nennt den Grund des Servers', () => {
    expect(summaryNotice({ ...base, note: 'instance is not running' }).text).toContain('instance is not running');
  });
  it('mit Lektionen: normale Zusammenfassung', () => {
    expect(summaryNotice({ ...base, total: 3, created: 3 }).text).toBe('cachly: 3 lessons, 3 new, 0 updated, 0 archived.');
  });
  it('mit Hubs: nennt ihre Zahl', () => {
    expect(summaryNotice({ ...base, total: 3, created: 3, hubs: 4, hubsChanged: 4 }).text).toBe('cachly: 3 lessons, 3 new, 0 updated, 0 archived, 4 hubs.');
  });
});

describe('Grosses Brain', () => {
  it('schreibt 1200 Notizen und ist beim zweiten Lauf ohne Aenderung', async () => {
    const files: Record<string, string> = {};
    const io = {
      listFiles: async (f: string) => Object.keys(files).filter((p) => p.slice(0, p.lastIndexOf('/')) === f),
      read: async (p: string) => files[p] ?? '',
      write: async (p: string, c: string) => {
        files[p] = c;
      },
      move: async (a: string, b: string) => {
        files[b] = files[a];
        delete files[a];
      },
    };
    const lessons: Lesson[] = Array.from({ length: 1200 }, (_, i) => ({ id: `id-${i}`, topic: `t:${i} Umlaut äöü/Slash`, filePaths: [], commands: [], tags: [] }));
    const r1 = await syncLessons(io, { lessons, complete: true }, 'cachly');
    expect(r1.created).toBe(1200);
    const r2 = await syncLessons(io, { lessons, complete: true }, 'cachly');
    expect(r2).toMatchObject({ created: 0, updated: 0, archived: 0, unchanged: 1200 });
  });
});

describe('Hinweis unter Schritt 2', () => {
  it('ohne Schluessel: einfuegen', () => {
    expect(brainHint('')).toBe('Paste your API key first.');
    expect(brainHint('  ')).toBe('Paste your API key first.');
  });
  it('mit abgelehntem Schluessel: oben beheben', () => {
    expect(brainHint('cky_abc')).toBe('Fix the key above first.');
  });
});
