import { describe, expect, it } from 'vitest';
import {
  fileName,
  parseExport,
  parseLesson,
  planSync,
  readCachlyId,
  renderLesson,
  renderReadme,
} from '../lessons';
import { fetchLessons, normalizeBaseUrl } from '../api';
import { cleanFolder, syncLessons, type VaultIo } from '../sync';

const raw = {
  topic: 'deploy:api / Docker Compose',
  outcome: 'success',
  severity: 'critical',
  what_worked: 'nohup docker compose up -d',
  what_failed: 'compose up haengt am SSH-Timeout',
  file_paths: ['infra/deploy.sh'],
  commands: ['nohup docker compose up -d'],
  tags: ['docker', 'deploy ops', '#ci'],
  ts: '2026-11-20T10:00:00Z',
};

describe('parseLesson', () => {
  it('vergibt eine stabile ID aus dem Thema', () => {
    const a = parseLesson(raw)!;
    const b = parseLesson({ ...raw, what_worked: 'anderer Text' })!;
    expect(a.id).toBe(b.id);
    expect(a.id).toMatch(/^l-[0-9a-f]{14}$/);
  });
  it('nimmt eine vorhandene id', () => {
    expect(parseLesson({ ...raw, id: 'abc-123' })!.id).toBe('abc-123');
  });
  it('behaelt Lektionen ohne Thema', () => {
    expect(parseLesson({ outcome: 'failure' })!.topic).toBe('(no topic)');
  });
  it('verwirft Nicht-Objekte', () => {
    expect(parseLesson('x')).toBeNull();
    expect(parseLesson(null)).toBeNull();
  });
});

describe('parseExport', () => {
  it('liest Lektionen und entfernt Doppel', () => {
    const r = parseExport({ lessons: [raw, raw, { topic: 'b' }], complete: true });
    expect(r.lessons).toHaveLength(2);
    expect(r.complete).toBe(true);
  });
  it('meldet unvollstaendig, wenn der Server es sagt', () => {
    expect(parseExport({ lessons: [raw], complete: false, note: 'zu viel' })).toMatchObject({ complete: false, note: 'zu viel' });
  });
  it('meldet unvollstaendig, wenn der Server mehr zaehlt', () => {
    expect(parseExport({ lessons: [raw], lesson_count: 5 }).complete).toBe(false);
  });
  it('wirft bei Muell', () => {
    expect(() => parseExport(null)).toThrow();
  });
});

describe('fileName', () => {
  it('ist sicher und stabil', () => {
    const l = parseLesson(raw)!;
    const n = fileName(l);
    expect(n).toMatch(/^deploy-api - Docker Compose-[0-9a-f]{8}\.md$/);
    expect(fileName(l)).toBe(n);
    expect(n).not.toMatch(/[/\\:*?"<>|]/);
  });
  it('trennt Themen mit gleichem Anfang', () => {
    expect(fileName(parseLesson({ topic: 'a:b' })!)).not.toBe(fileName(parseLesson({ topic: 'a/b' })!));
  });
  it('hat einen Fallback bei leerem Namen', () => {
    expect(fileName(parseLesson({ topic: '???' })!)).toMatch(/^lesson-/);
  });
});

describe('renderLesson', () => {
  it('schreibt Frontmatter und Text', () => {
    const md = renderLesson(parseLesson(raw)!);
    expect(md).toContain('cachly_id: "l-');
    expect(md).toContain('topic: "deploy:api / Docker Compose"');
    expect(md).toContain('outcome: "success"');
    expect(md).toContain('severity: "critical"');
    expect(md).toContain('  - "deploy-ops"');
    expect(md).toContain('  - "ci"');
    expect(md).toContain('date: 2026-11-20');
    expect(md).toContain('## What worked\n\nnohup docker compose up -d');
    expect(md).toContain('## What failed');
    expect(md).toContain('## Commands\n\n```\nnohup docker compose up -d\n```');
    expect(md).toContain('- `infra/deploy.sh`');
  });
  it('bricht bei Sonderzeichen im Thema nicht', () => {
    const md = renderLesson(parseLesson({ topic: 'x: "quote" --- \n zeile' })!);
    expect(readCachlyId(md)).toMatch(/^l-/);
  });
  it('laesst fehlende Felder weg', () => {
    const md = renderLesson(parseLesson({ topic: 't' })!);
    expect(md).not.toContain('outcome');
    expect(md).toContain('tags: []');
    expect(md).not.toContain('## ');
  });
  it('kann die ID wieder lesen', () => {
    const l = parseLesson(raw)!;
    expect(readCachlyId(renderLesson(l))).toBe(l.id);
    expect(readCachlyId('# nur Text')).toBeUndefined();
    expect(readCachlyId('---\ntitle: x\n---\n')).toBeUndefined();
  });
});

describe('planSync', () => {
  const l1 = parseLesson({ topic: 'a:one', what_worked: '1' })!;
  const l2 = parseLesson({ topic: 'a:two', what_worked: '2' })!;
  const file = (l: typeof l1, content = renderLesson(l)) => ({ path: `cachly/${fileName(l)}`, content });

  it('legt neu an, aktualisiert und laesst Gleiches in Ruhe', () => {
    const plan = planSync({
      folder: 'cachly',
      lessons: [l1, l2],
      existing: [file(l1), file(l2, renderLesson(l2).replace('2', 'alt'))],
      archiveMissing: true,
      today: '2026-11-26',
    });
    expect(plan.unchanged).toEqual([file(l1).path]);
    expect(plan.update.map((u) => u.path)).toEqual([file(l2).path]);
    const fresh = planSync({ folder: 'cachly', lessons: [l1], existing: [], archiveMissing: true, today: 'x' });
    expect(fresh.create).toHaveLength(1);
  });

  it('archiviert, was es in cachly nicht mehr gibt', () => {
    const plan = planSync({
      folder: 'cachly',
      lessons: [l1],
      existing: [file(l1), file(l2)],
      archiveMissing: true,
      today: '2026-11-26',
    });
    expect(plan.archive).toEqual([{ from: file(l2).path, to: `cachly/_archiv/${fileName(l2)}` }]);
  });

  it('ueberschreibt im Archiv nichts', () => {
    const plan = planSync({
      folder: 'cachly',
      lessons: [l1],
      existing: [file(l1), file(l2)],
      archiveNames: [fileName(l2)],
      archiveMissing: true,
      today: '2026-11-26',
    });
    expect(plan.archive[0].to).toBe(`cachly/_archiv/${fileName(l2).replace('.md', '-2026-11-26.md')}`);
  });

  it('archiviert nichts bei unvollstaendigem oder leerem Export', () => {
    const base = { folder: 'cachly', existing: [file(l1), file(l2)], today: 'x' };
    expect(planSync({ ...base, lessons: [l1], archiveMissing: false }).archive).toEqual([]);
    expect(planSync({ ...base, lessons: [], archiveMissing: true }).archive).toEqual([]);
  });

  it('fasst eigene Notizen ohne cachly_id nicht an', () => {
    const plan = planSync({
      folder: 'cachly',
      lessons: [l1],
      existing: [file(l1), { path: 'cachly/meine-notiz.md', content: '# eigene Notiz' }],
      archiveMissing: true,
      today: 'x',
    });
    expect(plan.archive).toEqual([]);
  });
});

describe('renderReadme', () => {
  it('nennt Einbahn, Archiv und gruppiert nach Kategorie', () => {
    const md = renderReadme({
      lessons: [parseLesson({ topic: 'deploy:api' })!, parseLesson({ topic: 'solo' })!],
      syncedAt: new Date('2026-11-26T10:05:00Z'),
      archived: 2,
    });
    expect(md).toContain('2 lessons');
    expect(md).toContain('2026-11-26 10:05 UTC');
    expect(md).toContain('overwrites');
    expect(md).toContain('_archiv/');
    expect(md).toContain('## deploy');
    expect(md).toContain('## Ungrouped');
    expect(md).toContain('[[deploy-api-');
  });
});

describe('api', () => {
  it('normalisiert die Basis-URL', () => {
    expect(normalizeBaseUrl('')).toBe('https://api.cachly.dev');
    expect(normalizeBaseUrl('https://x.test/')).toBe('https://x.test');
    expect(() => normalizeBaseUrl('http://evil.test')).toThrow();
    expect(normalizeBaseUrl('http://localhost:3001')).toBe('http://localhost:3001');
  });
  const s = { baseUrl: '', apiKey: 'SECRET-KEY', instanceId: 'id-1' };
  it('ruft /export mit Bearer auf', async () => {
    let seen: { url: string; headers: Record<string, string> } | undefined;
    const r = await fetchLessons(async (req) => {
      seen = req;
      return { status: 200, json: { lessons: [raw], complete: true } };
    }, s);
    expect(seen!.url).toBe('https://api.cachly.dev/api/v1/instances/id-1/export');
    expect(seen!.headers.Authorization).toBe('Bearer SECRET-KEY');
    expect(r.lessons).toHaveLength(1);
  });
  it('nennt den Schluessel nie in Fehlern', async () => {
    for (const status of [401, 404, 500]) {
      await expect(fetchLessons(async () => ({ status, json: null }), s)).rejects.toThrow(/^(?!.*SECRET-KEY)/);
    }
    await expect(fetchLessons(async () => { throw new Error('boom SECRET-KEY'); }, s)).rejects.toThrow(/^(?!.*SECRET-KEY)/);
    await expect(fetchLessons(async () => ({ status: 200, json: {} }), { ...s, apiKey: '' })).rejects.toThrow(/API key/);
  });
});

function memoryIo(files: Record<string, string>): VaultIo & { files: Record<string, string> } {
  const dirOf = (p: string) => p.slice(0, p.lastIndexOf('/'));
  return {
    files,
    listFiles: async (folder) => Object.keys(files).filter((p) => dirOf(p) === folder),
    read: async (p) => files[p] ?? '',
    write: async (p, c) => { files[p] = c; },
    move: async (a, b) => { files[b] = files[a]; delete files[a]; },
  };
}

describe('syncLessons', () => {
  it('laeuft zweimal ohne Aenderung und archiviert statt zu loeschen', async () => {
    const io = memoryIo({});
    const a = parseLesson({ topic: 'a:one' })!;
    const b = parseLesson({ topic: 'a:two' })!;
    const r1 = await syncLessons(io, { lessons: [a, b], complete: true }, 'cachly/');
    expect(r1).toMatchObject({ total: 2, created: 2, archived: 0 });
    expect(Object.keys(io.files)).toHaveLength(3); // 2 Lektionen + README
    const r2 = await syncLessons(io, { lessons: [a, b], complete: true }, 'cachly');
    expect(r2).toMatchObject({ created: 0, updated: 0, unchanged: 2 });
    const r3 = await syncLessons(io, { lessons: [a], complete: true }, 'cachly');
    expect(r3.archived).toBe(1);
    expect(io.files[`cachly/_archiv/${fileName(b)}`]).toBeDefined();
    expect(io.files[`cachly/${fileName(b)}`]).toBeUndefined();
  });
  it('bricht nicht ab, wenn eine Notiz ausserhalb von Obsidian geloescht wurde', async () => {
    // Obsidians Index kennt die Datei noch, auf der Platte fehlt sie: read wirft ENOENT.
    const a = parseLesson({ topic: 'a:one' })!;
    const b = parseLesson({ topic: 'a:two' })!;
    const geloescht = `cachly/${fileName(a)}`;
    const io = memoryIo({ [geloescht]: 'egal' });
    io.read = async (p) => {
      if (p === geloescht) throw Object.assign(new Error(`ENOENT: no such file or directory, open '${p}'`), { code: 'ENOENT' });
      return io.files[p] ?? '';
    };
    const r = await syncLessons(io, { lessons: [a, b], complete: true }, 'cachly');
    expect(r).toMatchObject({ total: 2, created: 1, updated: 1 });
    expect(io.files[geloescht]).toContain('cachly_id');
  });
  it('schuetzt vor Ordnern ausserhalb', () => {
    expect(cleanFolder('../x')).toBe('cachly');
    expect(cleanFolder('')).toBe('cachly');
    expect(cleanFolder('/Wissen\\cachly/')).toBe('Wissen/cachly');
  });
});
