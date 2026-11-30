/**
 * Reine Funktionen: aus dem Export des cachly-Brains werden Markdown-Notizen.
 * Kein Netz, kein Dateizugriff, keine Obsidian-API. Dadurch laesst sich alles
 * ohne Obsidian testen und im Probelauf gegen die echte API fahren.
 */

import { cachlyUrl } from './links';

export interface Lesson {
  /** Stabile ID: `id` aus dem Datensatz, sonst ein Hash des Themas (das Thema ist der Schluessel in cachly). */
  id: string;
  topic: string;
  outcome?: string;
  severity?: string;
  whatWorked?: string;
  whatFailed?: string;
  filePaths: string[];
  commands: string[];
  tags: string[];
  /** ISO-Zeitstempel, wie von cachly geliefert. */
  ts?: string;
}

export interface ExistingFile {
  path: string;
  content: string;
}

export interface SyncPlan {
  create: { path: string; content: string }[];
  update: { path: string; content: string }[];
  unchanged: string[];
  archive: { from: string; to: string }[];
}

export const ARCHIVE_DIR = '_archiv';
export const ID_KEY = 'cachly_id';

function text(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v : undefined;
}

function list(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0) : [];
}

/** 53-Bit-Hash (cyrb53), synchron, ohne Abhaengigkeit. Nur zum Unterscheiden von Dateinamen. */
export function hash53(s: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const n = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return n.toString(16).padStart(14, '0');
}

/** Macht aus einem Rohdatensatz der API eine Lektion. Ohne Thema: Platzhalter, nichts wird verworfen. */
export function parseLesson(raw: unknown): Lesson | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const topic = text(r.topic) ?? '(no topic)';
  const id = text(r.id) ?? `l-${hash53(topic)}`;
  return {
    id,
    topic,
    outcome: text(r.outcome),
    severity: text(r.severity),
    whatWorked: text(r.what_worked),
    whatFailed: text(r.what_failed),
    filePaths: list(r.file_paths),
    commands: list(r.commands),
    tags: list(r.tags),
    ts: text(r.ts),
  };
}

/** Liest die Lektionen aus der Antwort von GET /instances/:id/export. */
export function parseExport(body: unknown): { lessons: Lesson[]; complete: boolean; note?: string } {
  if (typeof body !== 'object' || body === null) throw new Error('Unexpected response from cachly.');
  const b = body as Record<string, unknown>;
  const rawLessons = Array.isArray(b.lessons) ? b.lessons : [];
  const seen = new Set<string>();
  const lessons: Lesson[] = [];
  for (const raw of rawLessons) {
    const l = parseLesson(raw);
    if (!l || seen.has(l.id)) continue;
    seen.add(l.id);
    lessons.push(l);
  }
  let complete = b.complete !== false;
  let note = text(b.note);
  // Der Server zaehlt mehr, als wir lesen konnten: nicht als vollstaendig melden.
  if (typeof b.lesson_count === 'number' && rawLessons.length < b.lesson_count) {
    complete = false;
    note = note ?? `The server counts ${b.lesson_count} lessons, but only ${rawLessons.length} were delivered.`;
  }
  return { lessons, complete, note };
}

/** Dateiname ohne Ordner: lesbarer Teil des Themas plus 8 Zeichen der ID. */
export function fileName(lesson: Lesson, longId = false): string {
  const slug = lesson.topic
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9._ -]+/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/-{2,}/g, '-')
    .replace(/^[-. ]+|[-. ]+$/g, '')
    .slice(0, 60)
    .replace(/[-. ]+$/g, '');
  // longId: nur bei einem Namenszusammenstoss (zwei IDs mit gleichem Anfang und gleichem Thema).
  const short = longId
    ? hash53(lesson.id).slice(0, 8)
    : lesson.id.replace(/^l-/, '').replace(/[^A-Za-z0-9]/g, '').slice(0, 8) || hash53(lesson.id).slice(0, 8);
  return `${slug || 'lesson'}-${short}.md`;
}

/** Obsidian-Tags duerfen keine Leerzeichen enthalten. */
export function cleanTag(tag: string): string {
  return tag.trim().replace(/^#/, '').replace(/\s+/g, '-').replace(/[^\p{L}\p{N}_/-]/gu, '');
}

function yamlString(s: string): string {
  return JSON.stringify(s); // JSON-Strings sind gueltiges YAML
}

/** Datum (YYYY-MM-DD) aus einem ISO-Zeitstempel; ungueltig: undefined. */
export function dateOf(ts?: string): string | undefined {
  if (!ts) return undefined;
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString().slice(0, 10);
}

export function renderLesson(lesson: Lesson): string {
  const fm: string[] = ['---'];
  fm.push(`${ID_KEY}: ${yamlString(lesson.id)}`);
  fm.push(`topic: ${yamlString(lesson.topic)}`);
  if (lesson.outcome) fm.push(`outcome: ${yamlString(lesson.outcome)}`);
  if (lesson.severity) fm.push(`severity: ${yamlString(lesson.severity)}`);
  const tags = [...new Set(lesson.tags.map(cleanTag).filter(Boolean))];
  fm.push(tags.length ? `tags:\n${tags.map((t) => `  - ${yamlString(t)}`).join('\n')}` : 'tags: []');
  const date = dateOf(lesson.ts);
  if (date) fm.push(`date: ${date}`);
  fm.push('---', '');

  const body: string[] = [`# ${lesson.topic.replace(/\s+/g, ' ')}`, ''];
  if (lesson.whatWorked) body.push('## What worked', '', lesson.whatWorked.trim(), '');
  if (lesson.whatFailed) body.push('## What failed', '', lesson.whatFailed.trim(), '');
  if (lesson.commands.length) {
    body.push('## Commands', '', '```', ...lesson.commands.map((c) => c.replace(/```/g, "'''")), '```', '');
  }
  if (lesson.filePaths.length) body.push('## Files', '', ...lesson.filePaths.map((f) => `- \`${f.replace(/`/g, "'")}\``), '');
  return [...fm, ...body].join('\n').replace(/\n+$/, '\n');
}

/** Liest cachly_id aus dem Frontmatter einer Notiz. undefined: keine cachly-Notiz. */
export function readCachlyId(content: string): string | undefined {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  if (!m) return undefined;
  const line = new RegExp(`^${ID_KEY}:\\s*(.+?)\\s*$`, 'm').exec(m[1]);
  if (!line) return undefined;
  const v = line[1];
  if (v.startsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(v);
      return typeof parsed === 'string' && parsed ? parsed : undefined;
    } catch {
      return undefined;
    }
  }
  return v.replace(/^'|'$/g, '') || undefined;
}

export function renderReadme(opts: { lessons: Lesson[]; syncedAt: Date; archived: number }): string {
  const { lessons, syncedAt, archived } = opts;
  const brainsUrl = cachlyUrl('/brains', 'vault-readme');
  const stamp = syncedAt.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  const groups = new Map<string, Lesson[]>();
  for (const l of lessons) {
    const i = l.topic.indexOf(':');
    const cat = i > 0 ? l.topic.slice(0, i) : 'Ungrouped';
    groups.set(cat, [...(groups.get(cat) ?? []), l]);
  }
  const lines: string[] = [
    '# cachly lessons',
    '',
    `${lessons.length} lesson${lessons.length === 1 ? '' : 's'} from your cachly Brain. Last sync: ${stamp}.`,
    '',
    '> [!warning] One way only, from cachly into this folder',
    '> Every sync overwrites the notes in this folder with the current state in cachly. Edit a lesson in cachly, not here: changes made here are lost at the next sync.',
    `> Lessons that no longer exist in cachly are moved to \`${ARCHIVE_DIR}/\`. Nothing is deleted.`,
    '',
  ];
  lines.push(`Manage your Brain: <${brainsUrl}>`, '');
  if (archived > 0) lines.push(`Moved to \`${ARCHIVE_DIR}/\` in the last sync: ${archived}.`, '');
  for (const cat of [...groups.keys()].sort((a, b) => a.localeCompare(b))) {
    lines.push(`## ${cat.replace(/\s+/g, ' ')}`, '');
    for (const l of groups.get(cat)!.sort((a, b) => a.topic.localeCompare(b.topic))) {
      lines.push(`- [[${fileName(l).replace(/\.md$/, '')}|${l.topic.replace(/[\][|#^]/g, ' ').replace(/\s+/g, ' ').trim()}]]`);
    }
    lines.push('');
  }
  return lines.join('\n').replace(/\n+$/, '\n');
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/**
 * Vergleicht den Ordner mit dem Export.
 *  - `existing`: alle Dateien direkt im Zielordner (ohne README und ohne Archiv).
 *  - `archiveNames`: Dateinamen, die schon im Archiv liegen (damit nichts ueberschrieben wird).
 *  - `archiveMissing`: false bei unvollstaendigem Export. Dann wird nichts archiviert.
 * Dateien ohne cachly_id (eigene Notizen) bleiben unberuehrt.
 */
export function planSync(opts: {
  folder: string;
  lessons: Lesson[];
  existing: ExistingFile[];
  archiveNames?: string[];
  archiveMissing: boolean;
  today: string;
}): SyncPlan {
  const { folder, lessons, existing, archiveMissing, today } = opts;
  const plan: SyncPlan = { create: [], update: [], unchanged: [], archive: [] };
  const byPath = new Map(existing.map((f) => [f.path, f]));
  const wanted = new Set<string>();

  for (const lesson of lessons) {
    let path = `${folder}/${fileName(lesson)}`;
    // Zwei verschiedene Lektionen mit demselben Dateinamen ueberschrieben sich bei jedem Sync gegenseitig.
    if (wanted.has(path)) path = `${folder}/${fileName(lesson, true)}`;
    wanted.add(path);
    const content = renderLesson(lesson);
    const have = byPath.get(path);
    if (!have) plan.create.push({ path, content });
    else if (have.content === content) plan.unchanged.push(path);
    else plan.update.push({ path, content });
  }

  if (archiveMissing && lessons.length > 0) {
    const taken = new Set(opts.archiveNames ?? []);
    const ids = new Set(lessons.map((l) => l.id));
    for (const f of existing) {
      const id = readCachlyId(f.content);
      if (!id || wanted.has(f.path) || ids.has(id)) continue;
      let name = baseName(f.path);
      if (taken.has(name)) name = name.replace(/\.md$/, `-${today}.md`);
      for (let n = 2; taken.has(name); n++) name = name.replace(/(-\d+)?\.md$/, `-${n}.md`);
      taken.add(name);
      plan.archive.push({ from: f.path, to: `${folder}/${ARCHIVE_DIR}/${name}` });
    }
  }
  return plan;
}
