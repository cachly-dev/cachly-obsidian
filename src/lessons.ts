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
  /** Anzeigename des Autors, falls der Export `author` liefert (im Brain optional). */
  author?: string;
  /** ISO-Zeitstempel, wie von cachly geliefert. */
  ts?: string;
}

export interface ExistingFile {
  path: string;
  content: string;
}

export interface SyncPlan {
  /** `hub: true` bei Knoten-Notizen (Thema, Autor, Datei), sonst Lektion. */
  create: { path: string; content: string; hub?: boolean }[];
  update: { path: string; content: string; hub?: boolean }[];
  unchanged: string[];
  archive: { from: string; to: string; hub?: boolean }[];
  /** Wie viele Knoten-Notizen der Bestand braucht. */
  hubCount: number;
}

export const ARCHIVE_DIR = '_archiv';
export const ID_KEY = 'cachly_id';
export const HUB_KEY = 'cachly_hub';

export type HubType = 'topic' | 'person' | 'file';
/** Unterordner der Hub-Notizen im Zielordner. */
export const HUB_DIRS: Record<HubType, string> = { topic: 'topics', person: 'people', file: 'files' };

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

/** Die Marke, die der Tuersteher beim Speichern an eine verdaechtige Lektion haengt. */
export const VERDACHT_TAG = 'tuersteher:verdacht';
export const WITHHELD_NOTICE =
  '1 lesson withheld: flagged at write time as a possible instruction. The owner can review it in the dashboard.';

/** Macht aus einem Rohdatensatz der API eine Lektion. Ohne Thema: Platzhalter, nichts wird verworfen. */
export function parseLesson(raw: unknown): Lesson | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const topic = text(r.topic) ?? '(no topic)';
  const id = text(r.id) ?? `l-${hash53(topic)}`;
  // Beim Speichern als verdaechtig markiert (Tag tuersteher:verdacht): der Vault wird von KI-Werkzeugen
  // gelesen, also landet nur ein Platzhalter ohne Thema, Text, Befehle und Pfade dort (Beschluss 01.12.2026).
  // Die Lektion bleibt im Brain; das Dashboard zeigt sie markiert.
  if (list(r.tags).includes(VERDACHT_TAG)) {
    return {
      id,
      topic: '(withheld lesson)',
      whatWorked: WITHHELD_NOTICE,
      filePaths: [],
      commands: [],
      tags: ['withheld'],
    };
  }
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
    author: text(r.author)?.replace(/\s+/g, ' ').trim(),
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

/** Ordner und Namen, die schon mit fremden Notizen belegt sind (Hubs weichen dann auf `-cachly` aus). */
export interface RenderOpts {
  /** Zielordner im Vault; Standard `cachly`. */
  folder?: string;
  /** Pfade fremder Notizen (ohne cachly_id/cachly_hub): dort wird nie ein Hub geschrieben. */
  taken?: ReadonlySet<string>;
  /** Lektions-ID -> Dateiname (ohne Ordner), mit Namenszusammenstoessen aufgeloest. Fehlt: `fileName(lesson)`. */
  names?: ReadonlyMap<string, string>;
  /** `typ + NUL + schluessel` -> Slug; trennt Schluessel, die denselben Slug ergeben wuerden. Fehlt: einfacher Slug. */
  hubSlugs?: ReadonlyMap<string, string>;
}

/** Dateiname der Lektion im Zielordner, wie ihn `planSync` vergibt. */
export function lessonFile(lesson: Lesson, opts: RenderOpts = {}): string {
  return opts.names?.get(lesson.id) ?? fileName(lesson);
}

/** Schluessel, unter dem ein Hub gefuehrt wird (vor dem Slug). */
function hubKey(type: HubType, name: string): string {
  return type === 'file' ? name.trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '') : name;
}

function plainSlug(type: HubType, key: string): string {
  return type === 'file' ? fileSlug(key) : slugify(key);
}

/**
 * Vergibt Slugs ueber den ganzen Bestand. Ergeben zwei verschiedene Schluessel denselben Slug
 * (`a/b.ts` und `a-b.ts`), behaelt der nach Sortierung erste den schlichten Slug, die anderen
 * bekommen einen Hash als Endung. Unabhaengig von der Reihenfolge des Exports.
 */
export function assignHubSlugs(lessons: Lesson[]): Map<string, string> {
  const bySlug = new Map<string, Set<string>>();
  const note = (type: HubType, name: string): void => {
    const key = hubKey(type, name);
    const slug = plainSlug(type, key);
    const id = `${type}\0${slug}`;
    bySlug.set(id, (bySlug.get(id) ?? new Set()).add(key));
  };
  for (const l of lessons) {
    const g = topicGroup(l.topic);
    if (g) note('topic', g);
    if (l.author) note('person', l.author);
    for (const f of l.filePaths) if (f.trim()) note('file', f);
  }
  const out = new Map<string, string>();
  for (const [id, keys] of bySlug) {
    const type = id.slice(0, id.indexOf('\0')) as HubType;
    [...keys].sort().forEach((key, i) => {
      const slug = plainSlug(type, key);
      out.set(`${type}\0${key}`, i === 0 ? slug : `${slug.slice(0, 70)}-${hash53(key).slice(0, 6)}`);
    });
  }
  return out;
}

/** Alles, was Lektionen, Hubs und Uebersicht gemeinsam brauchen, damit ihre Links zusammenpassen. */
export function renderContext(lessons: Lesson[], folder: string, taken?: ReadonlySet<string>): RenderOpts {
  const names = new Map<string, string>();
  const used = new Set<string>();
  for (const l of lessons) {
    let n = fileName(l);
    // Zwei verschiedene Lektionen mit demselben Dateinamen ueberschrieben sich bei jedem Sync gegenseitig.
    if (used.has(n)) n = fileName(l, true);
    used.add(n);
    names.set(l.id, n);
  }
  return { folder, taken, names, hubSlugs: assignHubSlugs(lessons) };
}

/** Wikilink-Anzeigetext: ohne Zeichen, die einen Link zerlegen. */
export function linkText(s: string): string {
  return s.replace(/[\][|#^]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** ASCII-Slug fuer Dateinamen von Hubs. Bleibt nichts uebrig (z. B. nur Sonderzeichen): stabiler Hash. */
export function slugify(s: string): string {
  const v = s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '');
  return v || `x-${hash53(s).slice(0, 8)}`;
}

/** `src/pay/client.ts` und `src\pay\client.ts` ergeben beide `src-pay-client-ts`. */
export function fileSlug(path: string): string {
  return slugify(path.trim().replace(/\\/g, '/').replace(/^(\.\/)+/, ''));
}

/** Thema-Gruppe: Praefix vor dem ersten ":"; ohne Praefix keine Gruppe. */
export function topicGroup(topic: string): string | undefined {
  const i = topic.indexOf(':');
  if (i <= 0) return undefined;
  return topic.slice(0, i).replace(/\s+/g, ' ').trim() || undefined;
}

export interface HubRef {
  type: HubType;
  /** Anzeigename: Gruppe, Autor oder Originalpfad. */
  name: string;
  slug: string;
  /** Vault-Pfad der Hub-Notiz, mit `.md`. */
  path: string;
}

function hubRef(type: HubType, name: string, opts: RenderOpts): HubRef {
  const key = hubKey(type, name);
  const slug = opts.hubSlugs?.get(`${type}\0${key}`) ?? plainSlug(type, key);
  const base = `${opts.folder ?? 'cachly'}/${HUB_DIRS[type]}/${slug}`;
  // Liegt dort eine fremde Notiz, wird sie nie ueberschrieben: der Hub zieht um.
  const path = opts.taken?.has(`${base}.md`) ? `${base}-cachly.md` : `${base}.md`;
  return { type, name, slug, path };
}

/** Die Knoten, auf die eine Lektion verweist: Thema, Autor, Dateien (ohne Doppel). */
export function lessonHubs(lesson: Lesson, opts: RenderOpts = {}): HubRef[] {
  const refs: HubRef[] = [];
  const group = topicGroup(lesson.topic);
  if (group) refs.push(hubRef('topic', group, opts));
  if (lesson.author) refs.push(hubRef('person', lesson.author, opts));
  for (const f of lesson.filePaths) {
    const name = f.trim();
    if (name) refs.push(hubRef('file', name, opts));
  }
  const seen = new Set<string>();
  return refs.filter((r) => !seen.has(r.path) && !!seen.add(r.path));
}

/** `[[ordner/files/src-pay-client-ts|src/pay/client.ts]]` */
export function hubLink(ref: HubRef, alias: string = ref.name): string {
  return `[[${ref.path.replace(/\.md$/, '')}|${linkText(alias) || ref.slug}]]`;
}

export function renderLesson(lesson: Lesson, opts: RenderOpts = {}): string {
  const fm: string[] = ['---'];
  fm.push(`${ID_KEY}: ${yamlString(lesson.id)}`);
  fm.push(`topic: ${yamlString(lesson.topic)}`);
  if (lesson.outcome) fm.push(`outcome: ${yamlString(lesson.outcome)}`);
  if (lesson.severity) fm.push(`severity: ${yamlString(lesson.severity)}`);
  if (lesson.author) fm.push(`author: ${yamlString(lesson.author)}`);
  const tags = [...new Set(lesson.tags.map(cleanTag).filter(Boolean))];
  fm.push(tags.length ? `tags:\n${tags.map((t) => `  - ${yamlString(t)}`).join('\n')}` : 'tags: []');
  const date = dateOf(lesson.ts);
  if (date) fm.push(`date: ${date}`);
  fm.push('---', '');

  const body: string[] = [`# ${lesson.topic.replace(/\s+/g, ' ')}`, ''];
  const refs = lessonHubs(lesson, opts);
  const topic = refs.find((r) => r.type === 'topic');
  const person = refs.find((r) => r.type === 'person');
  const head = [topic && `Topic: ${hubLink(topic)}`, person && `Author: ${hubLink(person)}`].filter(Boolean);
  if (head.length) body.push(head.join(' · '), '');
  if (lesson.whatWorked) body.push('## What worked', '', lesson.whatWorked.trim(), '');
  if (lesson.whatFailed) body.push('## What failed', '', lesson.whatFailed.trim(), '');
  if (lesson.commands.length) {
    body.push('## Commands', '', '```', ...lesson.commands.map((c) => c.replace(/```/g, "'''")), '```', '');
  }
  const files = refs.filter((r) => r.type === 'file');
  if (files.length) {
    // Alias = Originalpfad dieser Lektion; zwei Schreibweisen desselben Pfads teilen sich einen Hub.
    body.push('## Files', '', ...files.map((r) => `- ${hubLink(r, r.name)}`), '');
  }
  return [...fm, ...body].join('\n').replace(/\n+$/, '\n');
}

export interface Hub {
  ref: HubRef;
  lessons: Lesson[];
}

/** Alle Hub-Notizen, die der Bestand braucht, nach Pfad sortiert. */
export function buildHubs(lessons: Lesson[], opts: RenderOpts = {}): Hub[] {
  const hubs = new Map<string, Hub>();
  for (const l of lessons) {
    for (const ref of lessonHubs(l, opts)) {
      const h = hubs.get(ref.path);
      if (!h) hubs.set(ref.path, { ref, lessons: [l] });
      else {
        h.lessons.push(l);
        if (ref.name < h.ref.name) h.ref = ref; // gleicher Slug, andere Schreibweise: kleinster Name gewinnt
      }
    }
  }
  return [...hubs.values()].sort((a, b) => (a.ref.path < b.ref.path ? -1 : 1));
}

const HUB_INTRO: Record<HubType, string> = {
  topic: 'Topic group',
  person: 'Author',
  file: 'File',
};

export function renderHub(hub: Hub, opts: RenderOpts = {}): string {
  const folder = opts.folder ?? 'cachly';
  const name = hub.ref.name.replace(/\s+/g, ' ');
  const lessons = [...hub.lessons].sort((a, b) => a.topic.localeCompare(b.topic) || a.id.localeCompare(b.id));
  const n = lessons.length;
  return [
    '---',
    `${HUB_KEY}: true`,
    `cachly_hub_type: ${yamlString(hub.ref.type)}`,
    `name: ${yamlString(name)}`,
    '---',
    '',
    `# ${name}`,
    '',
    `${HUB_INTRO[hub.ref.type]} in your cachly Brain, linked from ${n} lesson${n === 1 ? '' : 's'}. Created by the cachly plugin; changes here are lost at the next sync.`,
    '',
    ...lessons.map((l) => `- [[${folder}/${lessonFile(l, opts).replace(/\.md$/, '')}|${linkText(l.topic) || 'lesson'}]]`),
    '',
  ].join('\n');
}

/** true, wenn das Frontmatter `cachly_hub: true` traegt: vom Plugin verwaltete Knoten-Notiz. */
export function isHub(content: string): boolean {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  return !!m && new RegExp(`^${HUB_KEY}:\\s*true\\s*$`, 'm').test(m[1]);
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

export function renderReadme(opts: { lessons: Lesson[]; syncedAt: Date; archived: number } & RenderOpts): string {
  const { lessons, syncedAt, archived } = opts;
  const brainsUrl = cachlyUrl('/brains', 'vault-readme');
  const stamp = syncedAt.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  const groups = new Map<string, Lesson[]>();
  for (const l of lessons) {
    const cat = topicGroup(l.topic) ?? 'Ungrouped';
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
    const group = groups.get(cat)!;
    const hub = cat === 'Ungrouped' ? undefined : lessonHubs(group[0], opts).find((r) => r.type === 'topic');
    if (hub) lines.push(`Topic hub: ${hubLink(hub, cat)}`, '');
    for (const l of group.sort((a, b) => a.topic.localeCompare(b.topic))) {
      lines.push(`- [[${lessonFile(l, opts).replace(/\.md$/, '')}|${l.topic.replace(/[\][|#^]/g, ' ').replace(/\s+/g, ' ').trim()}]]`);
    }
    lines.push('');
  }
  return lines.join('\n').replace(/\n+$/, '\n');
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/** Pfade fremder Notizen: nicht leer, weder Lektion noch Hub. Dort schreibt das Plugin nie. */
export function foreignPaths(existing: ExistingFile[]): Set<string> {
  return new Set(
    existing.filter((f) => f.content.trim() && !readCachlyId(f.content) && !isHub(f.content)).map((f) => f.path),
  );
}

/**
 * Vergleicht den Ordner mit dem Export.
 *  - `existing`: alle Dateien im Zielordner und in den Hub-Ordnern (ohne README und ohne Archiv).
 *  - `archiveNames`: Dateinamen, die schon im Archiv liegen (damit nichts ueberschrieben wird).
 *  - `archiveMissing`: false bei unvollstaendigem Export. Dann wird nichts archiviert.
 * Verwaltet werden nur Dateien mit cachly_id (Lektion) oder cachly_hub: true (Hub).
 * Alles andere (eigene Notizen) bleibt unberuehrt; ein Hub weicht ihm aus.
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
  const plan: SyncPlan = { create: [], update: [], unchanged: [], archive: [], hubCount: 0 };
  const byPath = new Map(existing.map((f) => [f.path, f]));
  const wanted = new Set<string>();
  const render = renderContext(lessons, folder, foreignPaths(existing));

  const put = (path: string, content: string, hub?: boolean): void => {
    wanted.add(path);
    const have = byPath.get(path);
    const entry = hub ? { path, content, hub } : { path, content };
    if (!have) plan.create.push(entry);
    else if (have.content === content) plan.unchanged.push(path);
    else plan.update.push(entry);
  };

  for (const lesson of lessons) put(`${folder}/${lessonFile(lesson, render)}`, renderLesson(lesson, render));
  const hubs = buildHubs(lessons, render);
  plan.hubCount = hubs.length;
  for (const hub of hubs) put(hub.ref.path, renderHub(hub, render), true);

  if (archiveMissing && lessons.length > 0) {
    const taken = new Set(opts.archiveNames ?? []);
    const ids = new Set(lessons.map((l) => l.id));
    for (const f of existing) {
      if (wanted.has(f.path)) continue;
      const hub = isHub(f.content);
      const id = readCachlyId(f.content);
      if (hub ? false : !id || ids.has(id)) continue;
      let name = baseName(f.path);
      // Hubs aus verschiedenen Ordnern koennen gleich heissen: Typ davorsetzen.
      if (hub) name = `${f.path.split('/').slice(-2, -1)[0] ?? 'hub'}-${name}`;
      if (taken.has(name)) name = name.replace(/\.md$/, `-${today}.md`);
      for (let n = 2; taken.has(name); n++) name = name.replace(/(-\d+)?\.md$/, `-${n}.md`);
      taken.add(name);
      plan.archive.push({ from: f.path, to: `${folder}/${ARCHIVE_DIR}/${name}`, ...(hub ? { hub: true } : {}) });
    }
  }
  return plan;
}
