import { describe, expect, it } from 'vitest';
import type { HttpRequest, RequestFn } from '../api';
import { sanitizeSettings } from '../config';
import { renderLesson, type Lesson } from '../lessons';
import {
  containsObviousSecret,
  deriveTopic,
  hasConflict,
  parseMarkdownNote,
  pushOne,
  pushSummary,
  runPush,
  type PushConfig,
  type PushIo,
} from '../push';
import { syncLessons, type VaultIo } from '../sync';

const KEY = 'cky_live_SECRETKEY1234';
const ID = '123e4567-e89b-42d3-a456-426614174000';
const api = { baseUrl: '', apiKey: KEY, instanceId: ID };
const cfg: PushConfig = { pushEnabled: true, folder: 'cachly', sharedFolder: 'cachly/shared', defaultVisibility: 'team', authorName: '' };

/** Zaehlt jeden Aufruf; antwortet auf POST /learn mit ok. */
function stub(): { request: RequestFn; calls: HttpRequest[]; posts: () => HttpRequest[] } {
  const calls: HttpRequest[] = [];
  const request: RequestFn = (req) => {
    calls.push(req);
    return Promise.resolve({ status: 200, json: { ok: true } });
  };
  return { request, calls, posts: () => calls.filter((c) => c.method === 'POST') };
}

function vault(files: Record<string, string>): PushIo {
  return {
    list: () => Promise.resolve(Object.entries(files).map(([path, c]) => ({ path, size: new TextEncoder().encode(c).length }))),
    read: (p) => Promise.resolve(files[p] ?? ''),
  };
}

const NOTE = '# Pool\n\nCap max_open_conns at 25.';

describe('push: Abnahmefaelle', () => {
  it('1: pushEnabled=false schickt nichts, auch bei Dateien im Freigabeordner', async () => {
    const s = stub();
    const r = await runPush({ io: vault({ 'cachly/shared/a.md': NOTE }), request: s.request, api, cfg: { ...cfg, pushEnabled: false }, lastHashes: {} });
    expect(s.calls).toHaveLength(0);
    expect(r.sent).toHaveLength(0);
  });

  it('1b: der Standard ist AUS, auch bei leeren oder alten Daten', () => {
    expect(sanitizeSettings(undefined).pushEnabled).toBe(false);
    expect(sanitizeSettings({ apiKey: KEY }).autoPushOnSave).toBe(false);
    expect(sanitizeSettings({ pushEnabled: 'true' }).pushEnabled).toBe(false);
  });

  it('2: Notiz ausserhalb des Freigabeordners ohne cachly_sync wird ignoriert', async () => {
    const s = stub();
    const r = await runPush({ io: vault({ 'Tagebuch/heute.md': NOTE }), request: s.request, api, cfg, lastHashes: {} });
    expect(s.calls).toHaveLength(0);
    expect(r.skipped).toEqual([{ path: 'Tagebuch/heute.md', reason: 'not-opted-in' }]);
  });

  it('3: Notiz ausserhalb mit cachly_sync: true geht an POST /learn', async () => {
    const s = stub();
    const content = '---\ncachly_sync: true\ntopic: db:pool\ntags: [postgres]\n---\n\n' + NOTE;
    const r = await runPush({ io: vault({ 'Projekte/pool.md': content }), request: s.request, api, cfg, lastHashes: {} });
    expect(s.posts()).toHaveLength(1);
    const p = s.posts()[0];
    expect(p.url).toBe(`https://api.cachly.dev/api/v1/instances/${ID}/learn`);
    expect(p.headers.Authorization).toBe(`Bearer ${KEY}`);
    const body = JSON.parse(p.body ?? '{}') as Record<string, unknown>;
    expect(body.topic).toBe('db:pool');
    expect(body.tags).toEqual(['postgres', 'obsidian']);
    expect(body.visibility).toBe('team');
    expect(r.sent).toEqual(['Projekte/pool.md']);
  });

  it('4: Notiz ohne Frontmatter bekommt obsidian:<slug>, Body wird what_worked', async () => {
    const s = stub();
    await runPush({ io: vault({ 'cachly/shared/Postgres Pooling.md': NOTE }), request: s.request, api, cfg, lastHashes: {} });
    const body = JSON.parse(s.posts()[0].body ?? '{}') as Record<string, string>;
    expect(body.topic).toBe('obsidian:postgres-pooling');
    expect(body.what_worked).toBe(NOTE);
    expect(body.outcome).toBe('success');
    expect(deriveTopic('a/B_c d!.md')).toBe('obsidian:b-c-d');
  });

  it('5: zweiter Lauf ohne Aenderung schickt nichts; nach Aenderung wieder', async () => {
    const s = stub();
    const files: Record<string, string> = { 'cachly/shared/a.md': NOTE };
    const r1 = await runPush({ io: vault(files), request: s.request, api, cfg, lastHashes: {} });
    expect(s.posts()).toHaveLength(1);
    expect(r1.hashes['cachly/shared/a.md']).toMatch(/^[0-9a-f]{64}$/);
    const r2 = await runPush({ io: vault(files), request: s.request, api, cfg, lastHashes: r1.hashes });
    expect(s.posts()).toHaveLength(1);
    expect(r2.unchanged).toBe(1);
    files['cachly/shared/a.md'] = NOTE + ' Edited.';
    await runPush({ io: vault(files), request: s.request, api, cfg, lastHashes: r1.hashes });
    expect(s.posts()).toHaveLength(2);
  });

  it('6: Geheimnisse bleiben lokal, die Meldung nennt den Fund nicht', async () => {
    const dummies = ['ghp_DUMMYDUMMYDUMMY1234', 'cky_live_DUMMYKEY1234', '-----BEGIN PRIVATE KEY-----', 'sk-DUMMYDUMMY1234', 'sk_live_DUMMY123456', 'AKIADUMMYDUMMY1234', 'postgres://admin:hunter2@db.example.com/x'];
    for (const secret of dummies) {
      const s = stub();
      const r = await runPush({ io: vault({ 'cachly/shared/s.md': `Token: ${secret}\nmore` }), request: s.request, api, cfg, lastHashes: {} });
      expect(s.calls, secret).toHaveLength(0);
      expect(r.blocked).toEqual(['cachly/shared/s.md']);
      const msg = pushSummary(r);
      expect(msg).toContain('Blocked upload of cachly/shared/s.md');
      expect(msg).not.toContain(secret);
      expect(msg).not.toContain('hunter2');
    }
    expect(containsObviousSecret('a normal sentence about risk-averse tasks')).toBe(false);
  });

  it('6b: ein Geheimnis im Frontmatter wird auch gefunden', async () => {
    const s = stub();
    const r = await runPush({ io: vault({ 'cachly/shared/f.md': '---\ncachly_sync: true\nnote: ghp_DUMMYDUMMYDUMMY1234\n---\nbody' }), request: s.request, api, cfg, lastHashes: {} });
    expect(s.calls).toHaveLength(0);
    expect(r.blocked).toHaveLength(1);
  });

  it('7: Pull archiviert, ueberschreibt und legt im Freigabeordner nichts an', async () => {
    // Freigabeordner liegt dort, wo der Pull seine Knoten-Notizen fuehrt: ohne Schutz wuerde er hier eingreifen.
    const shared = 'cachly/topics';
    const mine = renderLesson({ id: 'gone-1', topic: 'my own', filePaths: [], commands: [], tags: [] });
    const store: Record<string, string> = { 'cachly/topics/mine.md': mine };
    const moved: string[] = [];
    const written: string[] = [];
    const io: VaultIo = {
      listFiles: (f) => Promise.resolve(Object.keys(store).filter((p) => p.slice(0, p.lastIndexOf('/')) === f)),
      read: (p) => Promise.resolve(store[p] ?? ''),
      write: (p, c) => {
        written.push(p);
        store[p] = c;
        return Promise.resolve();
      },
      move: (from) => {
        moved.push(from);
        return Promise.resolve();
      },
    };
    const lessons: Lesson[] = [{ id: 'l-1', topic: 'db:pool', tags: ['x'], filePaths: [], commands: [], whatWorked: 'w' }];
    await syncLessons(io, { lessons, complete: true }, 'cachly', new Date(), [shared]);
    expect(moved).toEqual([]);
    expect(written.filter((p) => p.startsWith('cachly/topics/'))).toEqual([]);
    expect(store['cachly/topics/mine.md']).toBe(mine);
    // Gegenprobe: ohne Schutz fasst der Pull die Notiz an.
    const moved2: string[] = [];
    await syncLessons({ ...io, move: (f) => { moved2.push(f); return Promise.resolve(); } }, { lessons, complete: true }, 'cachly', new Date(), []);
    expect(moved2).toEqual(['cachly/topics/mine.md']);
  });

  it('8: Konflikt beim Zurueckschreiben einer Brain-Notiz bricht ab, nichts geht raus', async () => {
    const s = stub();
    const content = renderLesson({ id: 'l-1', topic: 'db:pool', whatWorked: 'old', filePaths: [], commands: [], tags: [] });
    const run = (confirm: boolean, remote: string | undefined, base: string | undefined) =>
      pushOne({
        file: { path: 'cachly/db-pool.md', size: content.length },
        read: () => Promise.resolve(content),
        request: s.request,
        api,
        cfg,
        lastHashes: {},
        confirm: () => Promise.resolve(confirm),
        remoteTs: () => Promise.resolve(remote),
        baseTs: base ? { 'l-1': base } : {},
      });
    const a = await run(false, '2026-12-02T10:00:00Z', '2026-12-01T10:00:00Z');
    expect(a.status).toBe('cancelled');
    expect(s.posts()).toHaveLength(0);
    // Ohne gemerkten Stand ist es auch ein Konflikt.
    expect((await run(false, '2026-12-02T10:00:00Z', undefined)).status).toBe('cancelled');
    expect(s.posts()).toHaveLength(0);
    // Nach ausdruecklichem Ja geht es raus.
    expect((await run(true, '2026-12-02T10:00:00Z', '2026-12-01T10:00:00Z')).status).toBe('sent');
    expect(s.posts()).toHaveLength(1);
    // Kein Konflikt: Brain unveraendert, keine Rueckfrage.
    expect((await run(false, '2026-12-01T10:00:00Z', '2026-12-01T10:00:00Z')).status).toBe('sent');
    expect(s.posts()).toHaveLength(2);
    expect(hasConflict('2026-12-02T10:00:00Z', '2026-12-01T10:00:00Z')).toBe(true);
    expect(hasConflict('nonsense', '2026-12-01T10:00:00Z')).toBe(true);
  });

  it('8b: Brain-Notizen gehen nie im Sammel-Push mit', async () => {
    const s = stub();
    const content = renderLesson({ id: 'l-1', topic: 'db:pool', whatWorked: 'w', filePaths: [], commands: [], tags: [] });
    const r = await runPush({ io: vault({ 'cachly/shared/copy.md': content }), request: s.request, api, cfg, lastHashes: {} });
    expect(s.calls).toHaveLength(0);
    expect(r.skipped[0].reason).toBe('brain-note');
  });

  it('9: README, Archiv, Hub-Ordner, versteckte Ordner und grosse Dateien bleiben', async () => {
    const s = stub();
    const big = '---\ncachly_sync: true\n---\n' + 'x'.repeat(33 * 1024);
    const sync = '---\ncachly_sync: true\n---\nbody';
    const files = {
      'cachly/shared/README.md': NOTE,
      'cachly/_archiv/old.md': sync,
      'cachly/shared/_archive/old.md': sync,
      'cachly/topics/t.md': sync,
      'cachly/people/p.md': sync,
      'cachly/files/f.md': sync,
      '.obsidian/x.md': sync,
      'cachly/shared/.hidden/y.md': sync,
      'cachly/shared/big.md': big,
      'cachly/shared/pic.png': NOTE,
    };
    const r = await runPush({ io: vault(files), request: s.request, api, cfg, lastHashes: {} });
    expect(s.calls).toHaveLength(0);
    expect(r.skipped.map((x) => x.reason).sort()).toEqual(
      ['archive', 'archive', 'hidden', 'hidden', 'hub-folder', 'hub-folder', 'hub-folder', 'not-markdown', 'readme', 'too-large'].sort(),
    );
  });
});

describe('push: Abbildung und Rand', () => {
  it('What worked / What failed werden getrennt, Zusatzfelder uebernommen', () => {
    const c = '---\noutcome: partial\nseverity: major\nvisibility: private\nfile_paths:\n  - a/b.go\n---\n\n# T\n\n## What worked\nA\n\n## What failed\nB\n';
    const { payload } = parseMarkdownNote('x/n.md', c, { defaultVisibility: 'team', authorName: ' Ann ' });
    expect(payload).toMatchObject({ what_worked: 'A', what_failed: 'B', outcome: 'partial', severity: 'major', visibility: 'private', file_paths: ['a/b.go'], author: 'Ann', source: 'obsidian' });
  });

  it('kuerzt lange Notizen auf 4000 Zeichen mit Hinweis', () => {
    const { payload, truncated } = parseMarkdownNote('x/n.md', 'y'.repeat(9000), { defaultVisibility: 'team' });
    expect(truncated).toBe(true);
    expect(payload.what_worked.length).toBeLessThanOrEqual(4000);
    expect(payload.what_worked).toContain('Shortened');
  });

  it('ein Fehler des Servers stoppt den Lauf und speichert keinen Hash', async () => {
    let n = 0;
    const request: RequestFn = () => {
      n++;
      return Promise.resolve({ status: 403, json: null });
    };
    const r = await runPush({ io: vault({ 'cachly/shared/a.md': NOTE, 'cachly/shared/b.md': NOTE + '2' }), request, api, cfg, lastHashes: {} });
    expect(n).toBe(1);
    expect(r.error?.kind).toBe('key-rejected');
    expect(r.hashes).toEqual({});
  });

  it('POST wird bei Netzfehler nicht wiederholt', async () => {
    let n = 0;
    const request: RequestFn = () => {
      n++;
      return Promise.reject(new Error('down'));
    };
    const r = await runPush({ io: vault({ 'cachly/shared/a.md': NOTE }), request, api, cfg, lastHashes: {} });
    expect(n).toBe(1);
    expect(r.error?.kind).toBe('network');
  });
});

describe('push: HTTP 409 der API (endgueltige Absage)', () => {
  const SATZ = "Another writer does not change a lesson's outcome: pool is stored as success by @heinrich. Nothing was written.";
  /** Die erste Notiz (nach Pfad) wird mit 409 abgelehnt, alle anderen angenommen. */
  function stub409(): { request: RequestFn; posts: () => HttpRequest[] } {
    const calls: HttpRequest[] = [];
    const request: RequestFn = (req) => {
      calls.push(req);
      const topic = String((JSON.parse(String(req.body)) as { topic?: unknown }).topic ?? '');
      return Promise.resolve(topic.includes('abgelehnt')
        ? { status: 409, json: { error: SATZ, code: 'outcome_change_foreign' } }
        : { status: 200, json: { ok: true } });
    };
    return { request, posts: () => calls.filter((c) => c.method === 'POST') };
  }
  const files = {
    'cachly/shared/a-abgelehnt.md': '# abgelehnt\n\nCap max_open_conns at 25.',
    'cachly/shared/b.md': '# B\n\nUse a pool of 10.',
    'cachly/shared/c.md': '# C\n\nSet timeout to 30 s.',
  };

  it('eine abgelehnte Notiz wird uebersprungen und genannt, die uebrigen gehen hinaus, kein Abbruch', async () => {
    const s = stub409();
    const r = await runPush({ io: vault(files), request: s.request, api, cfg, lastHashes: {} });
    expect(r.error).toBeUndefined();
    expect(s.posts()).toHaveLength(3);
    expect(r.sent).toHaveLength(2);
    expect(r.refused).toHaveLength(1);
    expect(r.refused[0].path).toBe('cachly/shared/a-abgelehnt.md');
    expect(r.refused[0].message).toContain(SATZ);
    const text = pushSummary(r);
    expect(text).toContain('2 uploaded');
    expect(text).toContain('Skipped cachly/shared/a-abgelehnt.md');
    expect(text).toContain(SATZ);
    expect(text).not.toContain('Stopped');
  });

  it('beim naechsten Abgleich wird die unveraenderte Notiz nicht erneut gesendet', async () => {
    const s = stub409();
    const r1 = await runPush({ io: vault(files), request: s.request, api, cfg, lastHashes: {} });
    const s2 = stub409();
    const r2 = await runPush({ io: vault(files), request: s2.request, api, cfg, lastHashes: r1.hashes });
    expect(s2.posts()).toHaveLength(0);
    expect(r2.refused).toHaveLength(0);
  });
});

