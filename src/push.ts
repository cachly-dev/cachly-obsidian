/**
 * Obsidian -> Brain, rein und ohne Obsidian-Import. Hier entscheidet sich, was den Rechner
 * verlassen darf: nur Notizen mit ausdruecklicher Freigabe, nie mit Geheimnis, nie unveraendert.
 */

import { CachlyError, pushLesson, type ApiSettings, type LearnPayload, type RequestFn } from './api';
import { ARCHIVE_DIR, HUB_DIRS, HUB_KEY, ID_KEY } from './lessons';

export const MAX_NOTE_BYTES = 32 * 1024;
export const MAX_WORKED_CHARS = 4000;
export const TRUNCATED_NOTE = '\n\n[Shortened by the cachly plugin: the note was longer than 4000 characters.]';
export const SHARED_DEFAULT = 'cachly/shared';
export const AUTO_PUSH_DELAY_MS = 3000;

export type Visibility = 'team' | 'private';

export interface PushConfig {
  pushEnabled: boolean;
  /** Zielordner der Lektionen (Pull), z. B. `cachly`. */
  folder: string;
  /** Freigabeordner, z. B. `cachly/shared`. */
  sharedFolder: string;
  defaultVisibility: Visibility;
  authorName: string;
}

export type SkipReason =
  | 'disabled'
  | 'not-markdown'
  | 'readme'
  | 'archive'
  | 'hub-folder'
  | 'hub-note'
  | 'hidden'
  | 'too-large'
  | 'not-opted-in'
  | 'brain-note'
  | 'empty'
  | 'unchanged';

const SKIP_TEXT: Record<SkipReason, string> = {
  disabled: 'pushing is switched off in the cachly settings',
  'not-markdown': 'not a Markdown note',
  readme: 'README.md is never uploaded',
  archive: 'the archive folder is never uploaded',
  'hub-folder': 'hub folders are never uploaded',
  'hub-note': 'hub notes are managed by cachly',
  hidden: 'hidden folders are never uploaded',
  'too-large': 'larger than 32 KB',
  'not-opted-in': 'not in the shared folder and no cachly_sync: true',
  'brain-note': 'a note from the Brain (use "Push current note to Brain" to write it back)',
  empty: 'nothing to upload',
  unchanged: 'unchanged since the last upload',
};

export function skipText(r: SkipReason): string {
  return SKIP_TEXT[r];
}

// ---------------------------------------------------------------- Pfade

export function cleanDir(raw: string): string {
  return raw
    .trim()
    .replace(/\\/g, '/')
    .split('/')
    .filter((p) => p.trim() !== '')
    .join('/');
}

/** Gueltiger Freigabeordner: kein `..`, nichts Verstecktes, nicht der Zielordner selbst und kein Elternordner davon. */
export function cleanSharedFolder(raw: string, folder: string): string {
  const v = cleanDir(raw);
  const parts = v.split('/');
  if (!v || parts.some((p) => p === '..' || p === '.' || p.startsWith('.'))) return SHARED_DEFAULT;
  if (v === folder || `${folder}/`.startsWith(`${v}/`)) return SHARED_DEFAULT;
  return v;
}

export function isUnder(path: string, dir: string): boolean {
  return path.startsWith(`${dir}/`);
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

// ---------------------------------------------------------------- Frontmatter

export type FmValue = string | boolean | string[];

export interface ParsedNote {
  fm: Record<string, FmValue>;
  body: string;
}

function unquote(v: string): string {
  const t = v.trim();
  if (t.length >= 2 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))) {
    if (t.startsWith('"')) {
      try {
        const p: unknown = JSON.parse(t);
        if (typeof p === 'string') return p;
      } catch {
        // Kein gueltiges JSON-Anfuehrungszeichen: nur abschneiden.
      }
    }
    return t.slice(1, -1);
  }
  return t;
}

export function parseFrontmatter(content: string): ParsedNote {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(content);
  if (!m) return { fm: {}, body: content };
  const fm: Record<string, FmValue> = {};
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const km = /^([A-Za-z_][\w-]*):[ \t]*(.*)$/.exec(lines[i]);
    if (!km) continue;
    const key = km[1];
    const raw = km[2].trim();
    if (raw === '') {
      const items: string[] = [];
      while (i + 1 < lines.length && /^\s+-\s*/.test(lines[i + 1])) {
        items.push(unquote(lines[++i].replace(/^\s+-\s*/, '')));
      }
      fm[key] = items;
    } else if (raw.startsWith('[') && raw.endsWith(']')) {
      fm[key] = raw
        .slice(1, -1)
        .split(',')
        .map(unquote)
        .filter((x) => x !== '');
    } else if (/^(true|false)$/i.test(raw)) {
      fm[key] = raw.toLowerCase() === 'true';
    } else {
      fm[key] = unquote(raw);
    }
  }
  return { fm, body: content.slice(m[0].length) };
}

function fmString(fm: Record<string, FmValue>, key: string): string | undefined {
  const v = fm[key];
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function fmList(fm: Record<string, FmValue>, key: string): string[] {
  const v = fm[key];
  if (Array.isArray(v)) return v;
  return typeof v === 'string' && v.trim() ? [v.trim()] : [];
}

export function hasSyncFlag(content: string): boolean {
  return parseFrontmatter(content).fm.cachly_sync === true;
}

// ---------------------------------------------------------------- Geheimnisse

const SECRET_PATTERNS: RegExp[] = [
  /\bcky_[A-Za-z0-9_-]{6,}/,
  /\bghp_[A-Za-z0-9]{6,}/,
  /\bsk-[A-Za-z0-9_-]{8,}/,
  /\bsk_live_[A-Za-z0-9]{6,}/,
  /\bAKIA[0-9A-Z]{8,}/,
  /BEGIN [A-Z ]*PRIVATE KEY/,
  /postgres(?:ql)?:\/\/[^\s:/@]+:[^\s@]+@/i,
];

/** Grober Vorfilter vor jedem Netzaufruf. Gibt nur ja/nein zurueck, nie den Fund. */
export function containsObviousSecret(text: string): boolean {
  return SECRET_PATTERNS.some((re) => re.test(text));
}

// ---------------------------------------------------------------- Abbildung Notiz -> Lektion

export function slug(s: string): string {
  return s
    .toLowerCase()
    .replace(/\.md$/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** `obsidian:<slug-des-dateinamens>`, nur `[a-z0-9:-]`, hoechstens 80 Zeichen. */
export function deriveTopic(path: string): string {
  const s = slug(baseName(path)) || 'note';
  return `obsidian:${s}`.slice(0, 80).replace(/-+$/, '');
}

function sectionRange(body: string, name: string): { start: number; textStart: number; end: number } | undefined {
  const m = new RegExp(`^##[ \\t]+${name}[ \\t]*$`, 'im').exec(body);
  if (!m) return undefined;
  const textStart = m.index + m[0].length;
  const next = /^##[ \t]+\S/m.exec(body.slice(textStart));
  return { start: m.index, textStart, end: next ? textStart + next.index : body.length };
}

function section(body: string, name: string): string | undefined {
  const r = sectionRange(body, name);
  return r ? body.slice(r.textStart, r.end).trim() : undefined;
}

function withoutSection(body: string, name: string): string {
  const r = sectionRange(body, name);
  return r ? body.slice(0, r.start) + body.slice(r.end) : body;
}

const OUTCOMES = ['success', 'failure', 'partial'];
const SEVERITIES = ['critical', 'major', 'minor'];

export interface NoteMapping {
  payload: LearnPayload;
  truncated: boolean;
}

export function parseMarkdownNote(
  path: string,
  content: string,
  opts: { defaultVisibility: Visibility; authorName?: string },
): NoteMapping {
  const { fm, body } = parseFrontmatter(content);
  const topic = fmString(fm, 'topic') ?? deriveTopic(path);
  const outcomeRaw = fmString(fm, 'outcome')?.toLowerCase();
  const outcome = outcomeRaw && OUTCOMES.includes(outcomeRaw) ? outcomeRaw : 'success';
  const sevRaw = fmString(fm, 'severity')?.toLowerCase();
  const failed = section(body, 'What failed');
  let worked = section(body, 'What worked') ?? withoutSection(body, 'What failed').trim();
  let truncated = false;
  if (worked.length > MAX_WORKED_CHARS) {
    worked = worked.slice(0, MAX_WORKED_CHARS - TRUNCATED_NOTE.length) + TRUNCATED_NOTE;
    truncated = true;
  }
  const visRaw = (fmString(fm, 'cachly_visibility') ?? fmString(fm, 'visibility'))?.toLowerCase();
  const visibility: Visibility = visRaw === 'team' || visRaw === 'private' ? visRaw : opts.defaultVisibility;
  const tags = [...new Set([...fmList(fm, 'tags'), 'obsidian'])];
  const files = fmList(fm, 'file_paths');
  const payload: LearnPayload = { topic, outcome, what_worked: worked, tags, visibility, source: 'obsidian' };
  if (failed) payload.what_failed = failed;
  if (sevRaw && SEVERITIES.includes(sevRaw)) payload.severity = sevRaw;
  if (files.length) payload.file_paths = files;
  const author = opts.authorName?.trim();
  if (author) payload.author = author;
  return { payload, truncated };
}

// ---------------------------------------------------------------- Hash

export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

// ---------------------------------------------------------------- Auswahl

export interface FileInfo {
  path: string;
  size: number;
}

/** Grenzen, die nie ueberschritten werden, auch nicht beim ausdruecklichen Befehl. */
export function hardSkip(path: string, size: number, cfg: Pick<PushConfig, 'folder'>): SkipReason | null {
  if (!path.toLowerCase().endsWith('.md')) return 'not-markdown';
  const parts = path.split('/');
  if (parts.some((p) => p.startsWith('.'))) return 'hidden';
  if (baseName(path).toLowerCase() === 'readme.md') return 'readme';
  if (parts.includes(ARCHIVE_DIR) || parts.includes('_archive')) return 'archive';
  const hubs = [...Object.values(HUB_DIRS), 'authors'];
  if (hubs.some((d) => isUnder(path, `${cfg.folder}/${d}`))) return 'hub-folder';
  if (size > MAX_NOTE_BYTES) return 'too-large';
  return null;
}

export interface PlannedPush {
  path: string;
  hash: string;
  payload: LearnPayload;
  truncated: boolean;
}

export interface PushPlan {
  send: PlannedPush[];
  skipped: { path: string; reason: SkipReason }[];
  /** Pfade, die wegen eines moeglichen Geheimnisses blieben. Nie der Fund selbst. */
  blocked: string[];
}

export interface PushIo {
  /** Kandidaten: Markdown-Dateien im Freigabeordner und Dateien mit cachly_sync im Frontmatter-Cache. */
  list(): Promise<FileInfo[]>;
  read(path: string): Promise<string>;
}

function hashInput(cfg: PushConfig, content: string): string {
  return `${cfg.defaultVisibility}\n${cfg.authorName.trim()}\n${content}`;
}

/** Prueft eine Notiz und bereitet sie vor. Liest die Datei erst, wenn die harten Grenzen frei sind. */
export async function prepareNote(
  file: FileInfo,
  read: (p: string) => Promise<string>,
  cfg: PushConfig,
  opts: { explicit?: boolean; lastHashes?: Record<string, string> } = {},
): Promise<{ plan: PlannedPush } | { skip: SkipReason } | { blocked: true }> {
  const hard = hardSkip(file.path, file.size, cfg);
  if (hard) return { skip: hard };
  const content = await read(file.path);
  const { fm } = parseFrontmatter(content);
  if (fm[HUB_KEY] === true) return { skip: 'hub-note' };
  if (!opts.explicit) {
    if (!isUnder(file.path, cfg.sharedFolder) && fm.cachly_sync !== true) return { skip: 'not-opted-in' };
    if (fm[ID_KEY] !== undefined) return { skip: 'brain-note' };
  }
  // Vor jedem Netzaufruf, ueber die ganze Datei inklusive Frontmatter.
  if (containsObviousSecret(content)) return { blocked: true };
  const hash = await sha256Hex(hashInput(cfg, content));
  if (opts.lastHashes && opts.lastHashes[file.path] === hash) return { skip: 'unchanged' };
  const { payload, truncated } = parseMarkdownNote(file.path, content, cfg);
  if (!payload.what_worked.trim() && payload.outcome !== 'failure') return { skip: 'empty' };
  return { plan: { path: file.path, hash, payload, truncated } };
}

export async function planPush(opts: { io: PushIo; cfg: PushConfig; lastHashes: Record<string, string> }): Promise<PushPlan> {
  const out: PushPlan = { send: [], skipped: [], blocked: [] };
  if (!opts.cfg.pushEnabled) return out;
  for (const f of await opts.io.list()) {
    const r = await prepareNote(f, (p) => opts.io.read(p), opts.cfg, { lastHashes: opts.lastHashes });
    if ('plan' in r) out.send.push(r.plan);
    else if ('blocked' in r) out.blocked.push(f.path);
    else out.skipped.push({ path: f.path, reason: r.skip });
  }
  return out;
}

export interface PushResult {
  sent: string[];
  proposed: number;
  unchanged: number;
  skipped: { path: string; reason: SkipReason }[];
  blocked: string[];
  truncated: string[];
  /** Notizen, die die API endgueltig abgelehnt hat (HTTP 409). Der Abgleich lief weiter. */
  refused: { path: string; message: string }[];
  /** Alte plus neue Hashes; neu nur fuer Notizen, die das Brain angenommen hat. */
  hashes: Record<string, string>;
  /** Erster Fehler; danach wird nichts mehr gesendet. */
  error?: CachlyError;
}

/** Pusht alle freigegebenen, geaenderten Notizen. Bei pushEnabled=false: kein Lesen, kein Netz. */
export async function runPush(opts: {
  io: PushIo;
  request: RequestFn;
  api: ApiSettings;
  cfg: PushConfig;
  lastHashes: Record<string, string>;
}): Promise<PushResult> {
  const res: PushResult = { sent: [], proposed: 0, unchanged: 0, skipped: [], blocked: [], truncated: [], refused: [], hashes: { ...opts.lastHashes } };
  const plan = await planPush(opts);
  res.blocked = plan.blocked;
  res.unchanged = plan.skipped.filter((s) => s.reason === 'unchanged').length;
  res.skipped = plan.skipped.filter((s) => s.reason !== 'unchanged');
  for (const n of plan.send) {
    try {
      const r = await pushLesson(opts.request, opts.api, n.payload);
      res.hashes[n.path] = n.hash;
      res.sent.push(n.path);
      if (r.proposed) res.proposed++;
      if (n.truncated) res.truncated.push(n.path);
    } catch (e) {
      if (!(e instanceof CachlyError)) throw e;
      // 409: nur diese Notiz ist abgelehnt. Der Hash wird gemerkt, damit sie nicht bei jedem Abgleich
      // wieder gemeldet wird; eine Aenderung an der Notiz schickt sie neu.
      if (e.kind === 'refused') {
        res.hashes[n.path] = n.hash;
        res.refused.push({ path: n.path, message: e.message });
        continue;
      }
      res.error = e;
      break;
    }
  }
  return res;
}

// ---------------------------------------------------------------- Konflikt (Brain-Notizen)

/**
 * Darf eine bearbeitete Brain-Notiz ohne Rueckfrage zurueck? Nur wenn das Brain die Lektion seit dem letzten
 * Abruf nicht geaendert hat. Fehlt der Stand des letzten Abrufs oder ist ein Zeitstempel unlesbar, gilt es als Konflikt.
 */
export function hasConflict(remoteTs: string | undefined, baseTs: string | undefined): boolean {
  if (!remoteTs) return false;
  if (!baseTs) return true;
  const r = Date.parse(remoteTs);
  const b = Date.parse(baseTs);
  if (Number.isNaN(r) || Number.isNaN(b)) return true;
  return r > b;
}

export interface Question {
  kind: 'not-opted-in' | 'conflict';
  path: string;
}

export interface PushOneResult {
  status: 'sent' | 'proposed' | 'skipped' | 'blocked' | 'cancelled' | 'unchanged';
  skip?: SkipReason;
  truncated?: boolean;
  hash?: string;
}

/**
 * Der ausdrueckliche Befehl fuer eine Notiz. Fragt nach (confirm), wenn die Notiz nicht freigegeben ist
 * oder das Brain die Lektion inzwischen geaendert hat. Ohne Zustimmung: abbrechen, nie still ueberschreiben.
 */
export async function pushOne(opts: {
  file: FileInfo;
  read: (p: string) => Promise<string>;
  request: RequestFn;
  api: ApiSettings;
  cfg: PushConfig;
  lastHashes: Record<string, string>;
  confirm: (q: Question) => Promise<boolean>;
  /** Zeitstempel der Lektion im Brain, undefined wenn es sie dort nicht gibt. Wirft bei Netzfehler. */
  remoteTs: (lessonId: string) => Promise<string | undefined>;
  /** Zeitstempel je Lektion beim letzten Abruf (Pull). */
  baseTs: Record<string, string>;
}): Promise<PushOneResult> {
  const { cfg, file } = opts;
  if (!cfg.pushEnabled) return { status: 'skipped', skip: 'disabled' };
  const r = await prepareNote(file, opts.read, cfg, { explicit: true, lastHashes: opts.lastHashes });
  if ('blocked' in r) return { status: 'blocked' };
  if ('skip' in r) return { status: r.skip === 'unchanged' ? 'unchanged' : 'skipped', skip: r.skip };
  const { fm } = parseFrontmatter(await opts.read(file.path));
  const id = fmString(fm, ID_KEY);
  if (id) {
    const remote = await opts.remoteTs(id);
    if (hasConflict(remote, opts.baseTs[id]) && !(await opts.confirm({ kind: 'conflict', path: file.path }))) {
      return { status: 'cancelled' };
    }
  } else if (!isUnder(file.path, cfg.sharedFolder) && fm.cachly_sync !== true) {
    if (!(await opts.confirm({ kind: 'not-opted-in', path: file.path }))) return { status: 'cancelled' };
  }
  const out = await pushLesson(opts.request, opts.api, r.plan.payload);
  return { status: out.proposed ? 'proposed' : 'sent', truncated: r.plan.truncated, hash: r.plan.hash };
}

// ---------------------------------------------------------------- Meldungen

/** Kurzer Text fuer die Meldung. Nennt Dateien, nie Inhalte oder Funde. */
export function pushSummary(r: PushResult): string {
  const parts = [`${r.sent.length} uploaded`, `${r.unchanged} unchanged`];
  if (r.proposed > 0) parts.push(`${r.proposed} waiting for approval`);
  if (r.skipped.length > 0) parts.push(`${r.skipped.length} skipped`);
  let text = `cachly: ${parts.join(', ')}.`;
  for (const p of r.blocked) text += ` Blocked upload of ${p}: looks like a secret/token. Remove it before syncing.`;
  for (const p of r.truncated) text += ` ${p} was shortened to 4000 characters.`;
  for (const f of r.refused) text += ` Skipped ${f.path}: ${f.message}`;
  if (r.error) text += ` Stopped: ${r.error.message}`;
  return text;
}
